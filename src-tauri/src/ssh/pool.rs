use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use russh::client::{self, AuthResult, Handle};
use russh::keys::{decode_secret_key, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::{ChannelMsg, Disconnect};
use tokio::sync::Mutex;

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::{ConnectionTestResult, ExecCommandOutput, StoredServerSecrets};
use crate::vault::decrypt_string;

#[derive(Debug, Clone)]
pub enum HostKeyCheckOutcome {
    Trusted(String),
    Unknown(String),
    Mismatch {
        presented: String,
        previous: String,
    },
}

pub struct NodePilotClientHandler {
    expected_fp: Option<String>,
    trust_host_key: bool,
    outcome: Arc<StdMutex<Option<HostKeyCheckOutcome>>>,
}

impl client::Handler for NodePilotClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let presented = server_public_key
            .public_key()
            .fingerprint(HashAlg::Sha256)
            .to_string();

        let (allow, outcome) = match self.expected_fp.as_deref().filter(|s| !s.is_empty()) {
            Some(prev) if prev == presented => (true, HostKeyCheckOutcome::Trusted(presented)),
            Some(prev) => {
                if self.trust_host_key {
                    (true, HostKeyCheckOutcome::Trusted(presented))
                } else {
                    (
                        false,
                        HostKeyCheckOutcome::Mismatch {
                            presented,
                            previous: prev.to_string(),
                        },
                    )
                }
            }
            None => {
                if self.trust_host_key {
                    (true, HostKeyCheckOutcome::Trusted(presented))
                } else {
                    (false, HostKeyCheckOutcome::Unknown(presented))
                }
            }
        };

        if let Ok(mut slot) = self.outcome.lock() {
            *slot = Some(outcome);
        }
        Ok(allow)
    }
}

pub struct ActiveConnection {
    pub handle: Arc<Mutex<Handle<NodePilotClientHandler>>>,
    pub latency_ms: u64,
    pub fingerprint: String,
}

#[derive(Default)]
pub struct SshPool {
    conns: Mutex<HashMap<String, ActiveConnection>>,
}

impl SshPool {
    pub async fn connected_summary(&self) -> HashMap<String, Option<u64>> {
        let guard = self.conns.lock().await;
        guard
            .iter()
            .map(|(k, v)| (k.clone(), Some(v.latency_ms)))
            .collect()
    }

    pub async fn get_handle(
        &self,
        server_id: &str,
    ) -> AppResult<Arc<Mutex<Handle<NodePilotClientHandler>>>> {
        let guard = self.conns.lock().await;
        guard
            .get(server_id)
            .map(|c| Arc::clone(&c.handle))
            .ok_or_else(|| {
                AppError::Ssh("Server is not connected. Click Connect first.".into())
            })
    }

    pub async fn disconnect(&self, server_id: &str) {
        let removed = {
            let mut guard = self.conns.lock().await;
            guard.remove(server_id)
        };
        if let Some(conn) = removed {
            let handle = conn.handle.lock().await;
            let _ = handle
                .disconnect(Disconnect::ByApplication, "User disconnected", "en")
                .await;
        }
    }

    pub async fn disconnect_all(&self) {
        let all: Vec<ActiveConnection> = {
            let mut guard = self.conns.lock().await;
            guard.drain().map(|(_, v)| v).collect()
        };
        for conn in all {
            let handle = conn.handle.lock().await;
            let _ = handle
                .disconnect(Disconnect::ByApplication, "Vault locked", "en")
                .await;
        }
    }

    /// Connect to a VPS (optionally through a Jump/Bastion server) and authenticate.
    /// If `keep_in_pool` is true, stores the live session in the connection pool.
    pub async fn connect_or_test(
        &self,
        db: &Database,
        master_key: &[u8; 32],
        server_id: &str,
        trust_host_key: bool,
        keep_in_pool: bool,
    ) -> AppResult<ConnectionTestResult> {
        let secrets = db.get_server_secrets(server_id)?;
        let start = Instant::now();

        let (mut handle, presented_fp) = match self
            .establish_session(db, master_key, &secrets, trust_host_key, 0)
            .await
        {
            Ok(ok) => ok,
            Err(EstablishError::HostKeyUnknown(fp)) => {
                return Ok(ConnectionTestResult {
                    ok: false,
                    latency_ms: start.elapsed().as_millis() as u64,
                    os_info: String::new(),
                    fingerprint: fp,
                    host_key_status: "unknown".into(),
                    previous_fingerprint: None,
                    message: "Host key fingerprint not yet trusted.".into(),
                });
            }
            Err(EstablishError::HostKeyMismatch {
                presented,
                previous,
            }) => {
                return Ok(ConnectionTestResult {
                    ok: false,
                    latency_ms: start.elapsed().as_millis() as u64,
                    os_info: String::new(),
                    fingerprint: presented,
                    host_key_status: "mismatch".into(),
                    previous_fingerprint: Some(previous),
                    message: "SSH host key fingerprint has changed!".into(),
                });
            }
            Err(EstablishError::Other(e)) => return Err(e),
        };

        let latency_ms = start.elapsed().as_millis() as u64;

        // Probe OS info quickly
        let os_probe = exec_on_handle(
            &mut handle,
            r#"grep -E '^PRETTY_NAME=' /etc/os-release 2>/dev/null | head -n1 | cut -d= -f2- | tr -d '"' || uname -sr"#,
            10,
        )
        .await
        .map(|o| o.stdout.trim().to_string())
        .unwrap_or_default();

        // Persist trusted fingerprint + OS info
        let _ = db.update_server_host_meta(
            server_id,
            Some(&presented_fp),
            if os_probe.is_empty() {
                None
            } else {
                Some(&os_probe)
            },
        );

        if keep_in_pool {
            // Close any previous handle for this server
            self.disconnect(server_id).await;
            let mut guard = self.conns.lock().await;
            guard.insert(
                server_id.to_string(),
                ActiveConnection {
                    handle: Arc::new(Mutex::new(handle)),
                    latency_ms,
                    fingerprint: presented_fp.clone(),
                },
            );
        } else {
            let _ = handle
                .disconnect(Disconnect::ByApplication, "Test complete", "en")
                .await;
        }

        Ok(ConnectionTestResult {
            ok: true,
            latency_ms,
            os_info: os_probe,
            fingerprint: presented_fp,
            host_key_status: "trusted".into(),
            previous_fingerprint: None,
            message: "Connection verified successfully.".into(),
        })
    }

    fn establish_session<'a>(
        &'a self,
        db: &'a Database,
        master_key: &'a [u8; 32],
        secrets: &'a StoredServerSecrets,
        trust_host_key: bool,
        depth: u8,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<
                    Output = Result<(Handle<NodePilotClientHandler>, String), EstablishError>,
                > + Send
                + 'a,
        >,
    > {
        Box::pin(async move {
            if depth > 3 {
                return Err(EstablishError::Other(AppError::Ssh(
                    "Jump host chain too deep (max 3 hops)".into(),
                )));
            }

            let config = Arc::new(client::Config {
                inactivity_timeout: Some(Duration::from_secs(300)),
                keepalive_interval: Some(Duration::from_secs(20)),
                keepalive_max: 3,
                nodelay: true,
                ..Default::default()
            });

            let outcome_slot = Arc::new(StdMutex::new(None));
            let handler = NodePilotClientHandler {
                expected_fp: secrets.host_key_fingerprint.clone(),
                trust_host_key,
                outcome: Arc::clone(&outcome_slot),
            };

            let connect_res = if let Some(ref jump_id) = secrets.jump_server_id {
                if !jump_id.is_empty() && jump_id != &secrets.id {
                    let jump_secrets = db
                        .get_server_secrets(jump_id)
                        .map_err(EstablishError::Other)?;
                    let (jump_handle, _) = self
                        .establish_session(db, master_key, &jump_secrets, true, depth + 1)
                        .await?;
                    let channel = jump_handle
                        .channel_open_direct_tcpip(
                            secrets.host.clone(),
                            secrets.port as u32,
                            "127.0.0.1",
                            0,
                        )
                        .await
                        .map_err(|e| {
                            EstablishError::Other(AppError::Ssh(format!(
                                "Jump host tunnel failed: {e}"
                            )))
                        })?;
                    let stream = channel.into_stream();
                    tokio::time::timeout(
                        Duration::from_secs(15),
                        client::connect_stream(config, stream, handler),
                    )
                    .await
                    .map_err(|_| {
                        EstablishError::Other(AppError::Ssh(
                            "SSH handshake timed out via jump host".into(),
                        ))
                    })?
                } else {
                    let addr = (secrets.host.as_str(), secrets.port);
                    tokio::time::timeout(
                        Duration::from_secs(15),
                        client::connect(config, addr, handler),
                    )
                    .await
                    .map_err(|_| {
                        EstablishError::Other(AppError::Ssh("SSH connection timed out".into()))
                    })?
                }
            } else {
                let addr = (secrets.host.as_str(), secrets.port);
                tokio::time::timeout(
                    Duration::from_secs(15),
                    client::connect(config, addr, handler),
                )
                .await
                .map_err(|_| {
                    EstablishError::Other(AppError::Ssh("SSH connection timed out".into()))
                })?
            };

            let mut handle = match connect_res {
                Ok(h) => h,
                Err(err) => {
                    if let Ok(slot) = outcome_slot.lock() {
                        if let Some(ref outcome) = *slot {
                            match outcome {
                                HostKeyCheckOutcome::Unknown(fp) => {
                                    return Err(EstablishError::HostKeyUnknown(fp.clone()));
                                }
                                HostKeyCheckOutcome::Mismatch {
                                    presented,
                                    previous,
                                } => {
                                    return Err(EstablishError::HostKeyMismatch {
                                        presented: presented.clone(),
                                        previous: previous.clone(),
                                    });
                                }
                                HostKeyCheckOutcome::Trusted(_) => {}
                            }
                        }
                    }
                    return Err(EstablishError::Other(AppError::Ssh(format!(
                        "Failed to connect to {}:{}: {err}",
                        secrets.host, secrets.port
                    ))));
                }
            };

            let presented_fp = outcome_slot
                .lock()
                .ok()
                .and_then(|s| match s.as_ref() {
                    Some(HostKeyCheckOutcome::Trusted(fp)) => Some(fp.clone()),
                    _ => None,
                })
                .unwrap_or_default();

            // Authenticate
            let auth_res = match secrets.auth_type.as_str() {
                "password" => {
                    let (ct, nonce) = match (&secrets.secret_ct, &secrets.secret_nonce) {
                        (Some(c), Some(n)) => (c, n),
                        _ => {
                            return Err(EstablishError::Other(AppError::Ssh(
                                "No password stored for this server.".into(),
                            )))
                        }
                    };
                    let pw = decrypt_string(master_key, ct, nonce).map_err(EstablishError::Other)?;
                    handle
                        .authenticate_password(secrets.username.clone(), pw)
                        .await
                        .map_err(|e| {
                            EstablishError::Other(AppError::Ssh(format!(
                                "Password authentication error: {e}"
                            )))
                        })?
                }
                "key" => {
                    let (ct, nonce) = match (&secrets.secret_ct, &secrets.secret_nonce) {
                        (Some(c), Some(n)) => (c, n),
                        _ => {
                            return Err(EstablishError::Other(AppError::Ssh(
                                "No private key stored for this server.".into(),
                            )))
                        }
                    };
                    let pem =
                        decrypt_string(master_key, ct, nonce).map_err(EstablishError::Other)?;
                    let passphrase = match (&secrets.passphrase_ct, &secrets.passphrase_nonce) {
                        (Some(c), Some(n)) => {
                            Some(decrypt_string(master_key, c, n).map_err(EstablishError::Other)?)
                        }
                        _ => None,
                    };
                    authenticate_with_pem(&mut handle, &secrets.username, &pem, passphrase.as_deref())
                        .await
                        .map_err(EstablishError::Other)?
                }
                "saved_key" => {
                    let key_id = secrets.ssh_key_id.as_deref().ok_or_else(|| {
                        EstablishError::Other(AppError::Ssh(
                            "No vault SSH key selected for this server.".into(),
                        ))
                    })?;
                    let (pem, passphrase) = db
                        .get_ssh_key_decrypted(key_id, master_key)
                        .map_err(EstablishError::Other)?;
                    authenticate_with_pem(&mut handle, &secrets.username, &pem, passphrase.as_deref())
                        .await
                        .map_err(EstablishError::Other)?
                }
                other => {
                    return Err(EstablishError::Other(AppError::InvalidInput(format!(
                        "Unknown auth type: {other}"
                    ))))
                }
            };

            if !auth_res.success() {
                return Err(EstablishError::Other(AppError::Ssh(format!(
                    "Authentication failed for {}@{}:{} (check credentials or authorized_keys)",
                    secrets.username, secrets.host, secrets.port
                ))));
            }

            Ok((handle, presented_fp))
        })
    }

    pub async fn exec_command(
        &self,
        server_id: &str,
        command: &str,
        timeout_secs: u64,
    ) -> AppResult<ExecCommandOutput> {
        let handle_arc = self.get_handle(server_id).await?;
        let mut handle = handle_arc.lock().await;
        exec_on_handle(&mut handle, command, timeout_secs).await
    }
}

enum EstablishError {
    HostKeyUnknown(String),
    HostKeyMismatch { presented: String, previous: String },
    Other(AppError),
}

async fn authenticate_with_pem(
    handle: &mut Handle<NodePilotClientHandler>,
    username: &str,
    pem: &str,
    passphrase: Option<&str>,
) -> AppResult<AuthResult> {
    let private_key = decode_secret_key(pem, passphrase)
        .map_err(|e| AppError::Ssh(format!("Invalid private key or passphrase: {e}")))?;
    let hash_alg = if private_key.algorithm().is_rsa() {
        handle
            .best_supported_rsa_hash()
            .await
            .ok()
            .flatten()
            .flatten()
    } else {
        None
    };
    let key_with_hash = PrivateKeyWithHashAlg::new(Arc::new(private_key), hash_alg);
    handle
        .authenticate_publickey(username.to_string(), key_with_hash)
        .await
        .map_err(|e| AppError::Ssh(format!("Public key authentication error: {e}")))
}

pub async fn exec_on_handle(
    handle: &mut Handle<NodePilotClientHandler>,
    command: &str,
    timeout_secs: u64,
) -> AppResult<ExecCommandOutput> {
    let mut channel = handle
        .channel_open_session()
        .await
        .map_err(|e| AppError::Ssh(format!("Failed to open exec channel: {e}")))?;

    channel
        .exec(true, command)
        .await
        .map_err(|e| AppError::Ssh(format!("Exec request failed: {e}")))?;

    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut exit_code: u32 = 0;

    let read_future = async {
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => stdout.extend_from_slice(&data),
                ChannelMsg::ExtendedData { data, ext } => {
                    if ext == 1 {
                        stderr.extend_from_slice(&data);
                    }
                }
                ChannelMsg::ExitStatus { exit_status } => {
                    exit_code = exit_status;
                }
                ChannelMsg::Eof | ChannelMsg::Close => break,
                _ => {}
            }
        }
    };

    tokio::time::timeout(Duration::from_secs(timeout_secs), read_future)
        .await
        .map_err(|_| AppError::Ssh(format!("Command timed out after {timeout_secs}s")))?;

    Ok(ExecCommandOutput {
        stdout: String::from_utf8_lossy(&stdout).to_string(),
        stderr: String::from_utf8_lossy(&stderr).to_string(),
        exit_code,
    })
}
