use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::ssh::pool::SshPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshTunnelInfo {
    pub id: String,
    pub server_id: String,
    pub label: String,
    pub local_port: u16,
    pub remote_host: String,
    pub remote_port: u16,
    pub active_connections: u64,
    pub total_connections: u64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTunnelInput {
    pub server_id: String,
    pub label: String,
    pub local_port: u16,
    pub remote_host: String,
    pub remote_port: u16,
}

struct RunningTunnel {
    id: String,
    server_id: String,
    label: String,
    local_port: u16,
    remote_host: String,
    remote_port: u16,
    active_conns: Arc<AtomicU64>,
    total_conns: Arc<AtomicU64>,
    created_at: i64,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

#[derive(Default)]
pub struct TunnelManager {
    tunnels: Mutex<HashMap<String, RunningTunnel>>,
}

impl TunnelManager {
    pub fn list(&self, server_id: Option<&str>) -> Vec<SshTunnelInfo> {
        let g = self.tunnels.lock().unwrap();
        let mut out: Vec<SshTunnelInfo> = g
            .values()
            .filter(|t| server_id.map(|sid| t.server_id == sid).unwrap_or(true))
            .map(|t| SshTunnelInfo {
                id: t.id.clone(),
                server_id: t.server_id.clone(),
                label: t.label.clone(),
                local_port: t.local_port,
                remote_host: t.remote_host.clone(),
                remote_port: t.remote_port,
                active_connections: t.active_conns.load(Ordering::Relaxed),
                total_connections: t.total_conns.load(Ordering::Relaxed),
                created_at: t.created_at,
            })
            .collect();
        out.sort_by_key(|t| t.created_at);
        out
    }

    pub async fn start_local_forward(
        &self,
        ssh_pool: Arc<SshPool>,
        input: CreateTunnelInput,
    ) -> AppResult<SshTunnelInfo> {
        let remote_host = if input.remote_host.trim().is_empty() {
            "127.0.0.1".to_string()
        } else {
            input.remote_host.trim().to_string()
        };
        if input.remote_port == 0 {
            return Err(AppError::InvalidInput("Remote port must be 1..65535.".into()));
        }

        // Verify SSH session is active before binding local TCP port
        let _ = ssh_pool.get_handle(&input.server_id).await?;

        let listener = TcpListener::bind(("127.0.0.1", input.local_port))
            .await
            .map_err(|e| {
                AppError::Io(format!(
                    "Cannot bind local port 127.0.0.1:{}: {e}",
                    input.local_port
                ))
            })?;
        let bound_port = listener.local_addr()?.port();

        let id = Uuid::new_v4().to_string();
        let label = if input.label.trim().is_empty() {
            format!("127.0.0.1:{bound_port} -> {remote_host}:{}", input.remote_port)
        } else {
            input.label.trim().to_string()
        };
        let created_at = Utc::now().timestamp();
        let active_conns = Arc::new(AtomicU64::new(0));
        let total_conns = Arc::new(AtomicU64::new(0));
        let (tx, mut rx) = oneshot::channel::<()>();

        let sid_clone = input.server_id.clone();
        let rhost_clone = remote_host.clone();
        let rport = input.remote_port;
        let act_c = Arc::clone(&active_conns);
        let tot_c = Arc::clone(&total_conns);

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut rx => break,
                    accept_res = listener.accept() => {
                        let Ok((mut local_stream, peer_addr)) = accept_res else { continue };
                        let pool_c = Arc::clone(&ssh_pool);
                        let sid = sid_clone.clone();
                        let rhost = rhost_clone.clone();
                        let active = Arc::clone(&act_c);
                        let total = Arc::clone(&tot_c);
                        tokio::spawn(async move {
                            let Ok(handle_arc) = pool_c.get_handle(&sid).await else { return };
                            let channel = {
                                let handle = handle_arc.lock().await;
                                handle
                                    .channel_open_direct_tcpip(
                                        rhost,
                                        rport as u32,
                                        peer_addr.ip().to_string(),
                                        peer_addr.port() as u32,
                                    )
                                    .await
                            };
                            let Ok(ch) = channel else { return };
                            active.fetch_add(1, Ordering::Relaxed);
                            total.fetch_add(1, Ordering::Relaxed);
                            let mut ssh_stream = ch.into_stream();
                            let _ = tokio::io::copy_bidirectional(&mut local_stream, &mut ssh_stream).await;
                            active.fetch_sub(1, Ordering::Relaxed);
                        });
                    }
                }
            }
        });

        let info = SshTunnelInfo {
            id: id.clone(),
            server_id: input.server_id.clone(),
            label: label.clone(),
            local_port: bound_port,
            remote_host: remote_host.clone(),
            remote_port: input.remote_port,
            active_connections: 0,
            total_connections: 0,
            created_at,
        };

        self.tunnels.lock().unwrap().insert(
            id.clone(),
            RunningTunnel {
                id,
                server_id: input.server_id,
                label,
                local_port: bound_port,
                remote_host,
                remote_port: input.remote_port,
                active_conns,
                total_conns,
                created_at,
                shutdown_tx: Some(tx),
            },
        );

        Ok(info)
    }

    pub fn stop(&self, tunnel_id: &str) -> bool {
        if let Some(mut t) = self.tunnels.lock().unwrap().remove(tunnel_id) {
            if let Some(tx) = t.shutdown_tx.take() {
                let _ = tx.send(());
            }
            return true;
        }
        false
    }

    pub fn stop_for_server(&self, server_id: &str) {
        let mut g = self.tunnels.lock().unwrap();
        let keys: Vec<String> = g
            .values()
            .filter(|t| t.server_id == server_id)
            .map(|t| t.id.clone())
            .collect();
        for k in keys {
            if let Some(mut t) = g.remove(&k) {
                if let Some(tx) = t.shutdown_tx.take() {
                    let _ = tx.send(());
                }
            }
        }
    }

    pub fn stop_all(&self) {
        let mut g = self.tunnels.lock().unwrap();
        for (_, mut t) in g.drain() {
            if let Some(tx) = t.shutdown_tx.take() {
                let _ = tx.send(());
            }
        }
    }
}
