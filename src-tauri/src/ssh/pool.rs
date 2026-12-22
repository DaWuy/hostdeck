use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant};

use russh::client::{self, AuthResult, Handle};
use russh::keys::{decode_secret_key, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::{ChannelMsg, Disconnect};
use tokio::sync::{watch, Mutex};

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::{ConnectionTestResult, ExecCommandOutput, StoredServerSecrets};
use crate::vault::decrypt_string;

use super::reconnect::{Health, Reconnector};

#[derive(Debug, Clone)]
pub enum HostKeyCheckOutcome {
    Trusted(String),
    Unknown(String),
    Mismatch { presented: String, previous: String },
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
    pub(super) health: Arc<Health>, // my-edition: see reconnect.rs
}

struct PendingConnection {
    server_id: String,
    cancel: watch::Sender<bool>,
}

pub(super) struct PoolState {
    accepting: bool,
    pub(super) conns: HashMap<String, ActiveConnection>,
    pending: HashMap<String, PendingConnection>,
}

pub struct SshPool {
    pub(super) state: Arc<StdMutex<PoolState>>,
    pub(super) reconnector: OnceLock<Reconnector>, // my-edition
}

struct PendingGuard {
    state: Arc<StdMutex<PoolState>>,
    id: String,
}

impl Drop for PendingGuard {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.lock() {
            state.pending.remove(&self.id);
        }
    }
}

impl Default for SshPool {
    fn default() -> Self {
        Self {
            state: Arc::new(StdMutex::new(PoolState {
                accepting: true,
                conns: HashMap::new(),
                pending: HashMap::new(),
            })),
            reconnector: OnceLock::new(),
        }
    }
}

impl SshPool {
    pub fn new_locked() -> Self {
        let pool = Self::default();
        pool.pause();
        pool
    }

    pub fn resume(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.accepting = true;
        }
    }

    pub fn pause(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.accepting = false;
            for attempt in state.pending.values() {
                attempt.cancel.send_replace(true);
            }
        }
    }

    pub async fn connected_summary(&self) -> HashMap<String, Option<u64>> {
        let state = self.state.lock().expect("SSH pool lock poisoned");
        state
            .conns
            .iter()
            // my-edition: no latency while a lost connection is being restored
            .map(|(k, v)| (k.clone(), (!v.is_lost()).then_some(v.latency_ms)))
            .collect()
    }

    pub async fn get_handle(
        &self,
        server_id: &str,
    ) -> AppResult<Arc<Mutex<Handle<NodePilotClientHandler>>>> {
        self.ensure_live(server_id).await?; // my-edition: reconnect if the session died
        let state = self
            .state
            .lock()
            .map_err(|_| AppError::Ssh("SSH pool lock poisoned".into()))?;
        if !state.accepting {
            return Err(AppError::VaultLocked);
        }
        state
            .conns
            .get(server_id)
            .map(|c| Arc::clone(&c.handle))
            .ok_or_else(|| AppError::Ssh("Server is not connected. Click Connect first.".into()))
    }

    pub async fn disconnect(&self, server_id: &str) {
        let removed = {
            let mut state = self.state.lock().expect("SSH pool lock poisoned");
            for attempt in state.pending.values().filter(|p| p.server_id == server_id) {
                attempt.cancel.send_replace(true);
            }
            state.conns.remove(server_id)
        };
        if let Some(conn) = removed {
            let handle = conn.handle.lock().await;
            let _ = handle
                .disconnect(Disconnect::ByApplication, "User disconnected", "en")
                .await;
        }
    }

    pub async fn disconnect_all(&self) {
        self.pause();
        let all: Vec<ActiveConnection> = {
            let mut state = self.state.lock().expect("SSH pool lock poisoned");
            state.conns.drain().map(|(_, v)| v).collect()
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
        let (cancel, mut cancelled) = watch::channel(false);
        let id = uuid::Uuid::new_v4().to_string();
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| AppError::Ssh("SSH pool lock poisoned".into()))?;
            if !state.accepting {
                return Err(AppError::VaultLocked);
            }
            state.pending.insert(
                id.clone(),
                PendingConnection {
                    server_id: server_id.into(),
                    cancel,
                },
            );
        }
        let _pending = PendingGuard {
            state: self.state.clone(),
            id: id.clone(),
        };
        tokio::select! {
            biased;
            _ = cancelled.changed() => Err(AppError::Ssh("SSH connection cancelled (vault locked or server disconnected).".into())),
            result = self.connect_attempt(db, master_key, server_id, trust_host_key, keep_in_pool, &id) => result,
        }
    }

    async fn connect_attempt(
        &self,
        db: &Database,
        master_key: &[u8; 32],
        server_id: &str,
        trust_host_key: bool,
        keep_in_pool: bool,
        attempt_id: &str,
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

        // Validate and publish under the same lock used by pause/disconnect.
        // A cancelled connection must never appear in the pool after vault lock.
        let previous = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| AppError::Ssh("SSH pool lock poisoned".into()))?;
            if !state.accepting
                || state
                    .pending
                    .get(attempt_id)
                    .is_none_or(|p| *p.cancel.borrow())
            {
                return Err(AppError::Ssh("SSH connection cancelled.".into()));
            }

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
                state.conns.insert(
                    server_id.to_string(),
                    ActiveConnection {
                        handle: Arc::new(Mutex::new(handle)),
                        latency_ms,
                        fingerprint: presented_fp.clone(),
                        health: Health::new(),
                    },
                )
            } else {
                Some(ActiveConnection {
                    handle: Arc::new(Mutex::new(handle)),
                    latency_ms,
                    fingerprint: presented_fp.clone(),
                    health: Health::new(),
                })
            }
        };
        // my-edition: a lost session is only dropped. Waiting on it could hang, and if it was
        // merely slow, terminals still open on it keep working.
        if let Some(previous) = previous.filter(|p| !p.is_lost()) {
            let _ = previous
                .handle
                .lock()
                .await
                .disconnect(
                    Disconnect::ByApplication,
                    "Connection replaced or test complete",
                    "en",
                )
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
            super::cloudflare::validate_config(
                secrets.cloudflare_tunnel,
                &secrets.host,
                secrets.jump_server_id.as_deref(),
            )
            .map_err(EstablishError::Other)?;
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

            let mut cloudflare_attempt = None;
            let connect_res = if secrets.cloudflare_tunnel {
                let (stream, attempt) = super::cloudflare::CloudflareStream::spawn(
                    &secrets.host,
                    secrets.cloudflared_path.as_deref(),
                )
                .map_err(EstablishError::Other)?;
                cloudflare_attempt = Some(attempt);
                tokio::time::timeout(
                    Duration::from_secs(180),
                    client::connect_stream(config, stream, handler),
                ).await.map_err(|_| EstablishError::Other(AppError::Ssh(
                    "Cloudflare connection timed out after 180 seconds. Complete the Access login in your browser and check the tunnel's SSH route and Access policy.".into(),
                )))?
            } else if let Some(ref jump_id) = secrets.jump_server_id {
                if !jump_id.is_empty() && jump_id != &secrets.id {
                    let jump_secrets = db
                        .get_server_secrets(jump_id)
                        .map_err(EstablishError::Other)?;
                    let (jump_handle, _) = self
                        .establish_session(db, master_key, &jump_secrets, false, depth + 1)
                        .await
                        .map_err(|e| match e {
                            // Reported as text: the trust prompt would show and save this
                            // fingerprint as if it belonged to the target server.
                            EstablishError::HostKeyUnknown(fp)
                            | EstablishError::HostKeyMismatch { presented: fp, .. } => {
                                EstablishError::Other(AppError::HostKeyUntrusted(format!(
                                    "Jump host \"{}\" presented an unverified key ({fp}). Connect to it directly once to check and save its key.",
                                    jump_secrets.name
                                )))
                            }
                            other => other,
                        })?;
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
                    let detail = cloudflare_attempt.as_ref().map(|attempt| format!(
                        " via Cloudflare Access. Complete the browser login and check the SSH route/policy. {}",
                        attempt.diagnostics(),
                    )).unwrap_or_default();
                    return Err(EstablishError::Other(AppError::Ssh(format!(
                        "Failed to connect to {}:{}: {err}{detail}",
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
                    let pw =
                        decrypt_string(master_key, ct, nonce).map_err(EstablishError::Other)?;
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
                    authenticate_with_pem(
                        &mut handle,
                        &secrets.username,
                        &pem,
                        passphrase.as_deref(),
                    )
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
                    authenticate_with_pem(
                        &mut handle,
                        &secrets.username,
                        &pem,
                        passphrase.as_deref(),
                    )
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

            if let Some(attempt) = cloudflare_attempt.as_mut() {
                attempt.release();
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

/// Reported for a command ended by a signal, which has no exit status of its own.
const SIGNAL_EXIT_CODE: u32 = 255;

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
    let mut exit_code: Option<u32> = None;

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
                    exit_code = Some(exit_status);
                }
                ChannelMsg::ExitSignal { signal_name, .. } => {
                    stderr.extend_from_slice(format!("Killed by signal {signal_name:?}\n").as_bytes());
                    exit_code = Some(SIGNAL_EXIT_CODE);
                }
                // Not on Eof: the exit status may legally arrive after it.
                ChannelMsg::Close => break,
                _ => {}
            }
        }
    };

    tokio::time::timeout(Duration::from_secs(timeout_secs), read_future)
        .await
        .map_err(|_| AppError::Ssh(format!("Command timed out after {timeout_secs}s")))?;
    let exit_code = exit_code.ok_or_else(|| {
        AppError::Ssh("Connection closed before the command reported its exit status.".into())
    })?;

    Ok(ExecCommandOutput {
        stdout: String::from_utf8_lossy(&stdout).to_string(),
        stderr: String::from_utf8_lossy(&stderr).to_string(),
        exit_code,
    })
}

#[cfg(test)]
mod cancellation_tests {
    use super::*;
    use crate::models::UpsertServerInput;
    use tokio::io::AsyncReadExt;
    use tokio::net::TcpListener;

    async fn stalled_connection() -> (
        Arc<SshPool>,
        String,
        tokio::task::JoinHandle<AppResult<ConnectionTestResult>>,
        tokio::net::TcpStream,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let db = Arc::new(Database::open(std::path::Path::new(":memory:")).unwrap());
        let input: UpsertServerInput = serde_json::from_value(serde_json::json!({
            "name": "Stalled SSH", "groupName": "Test", "tags": [], "host": "127.0.0.1",
            "port": listener.local_addr().unwrap().port(), "username": "root", "authType": "password",
            "password": "test", "notes": ""
        })).unwrap();
        let id = db.upsert_server(&input, &[42; 32]).unwrap();
        let pool = Arc::new(SshPool::default());
        let (task_pool, task_id) = (pool.clone(), id.clone());
        let task = tokio::spawn(async move {
            task_pool
                .connect_or_test(&db, &[42; 32], &task_id, true, true)
                .await
        });
        let (socket, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept())
            .await
            .unwrap()
            .unwrap();
        (pool, id, task, socket)
    }

    async fn assert_cancelled(
        pool: &SshPool,
        task: tokio::task::JoinHandle<AppResult<ConnectionTestResult>>,
        mut socket: tokio::net::TcpStream,
    ) {
        assert!(tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap()
            .is_err());
        assert!(pool.connected_summary().await.is_empty());
        assert!(pool.state.lock().unwrap().pending.is_empty());
        let mut bytes = Vec::new();
        tokio::time::timeout(Duration::from_secs(5), socket.read_to_end(&mut bytes))
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn vault_lock_cancels_pending_handshake_and_blocks_new_connections() {
        let (pool, _, task, socket) = stalled_connection().await;
        pool.disconnect_all().await;
        // Unlocking immediately must not revive the cancelled attempt.
        pool.resume();
        assert_cancelled(&pool, task, socket).await;
        pool.pause();
        assert!(!pool.state.lock().unwrap().accepting);
        assert!(matches!(
            pool.get_handle("missing").await,
            Err(AppError::VaultLocked)
        ));
        let db = Database::open(std::path::Path::new(":memory:")).unwrap();
        assert!(matches!(
            pool.connect_or_test(&db, &[42; 32], "missing", false, true)
                .await,
            Err(AppError::VaultLocked)
        ));
        pool.resume();
        assert!(pool.state.lock().unwrap().accepting);
    }

    #[tokio::test]
    async fn disconnect_cancels_only_that_servers_pending_connection() {
        let (pool, id, task, socket) = stalled_connection().await;
        pool.disconnect("another-server").await;
        assert!(!task.is_finished());
        pool.disconnect(&id).await;
        assert_cancelled(&pool, task, socket).await;
        assert!(pool.state.lock().unwrap().accepting);
    }

    #[tokio::test]
    async fn dropped_request_removes_pending_registration() {
        let (pool, _, task, socket) = stalled_connection().await;
        task.abort();
        let _ = task.await;
        assert!(pool.state.lock().unwrap().pending.is_empty());
        drop(socket);
    }
}
