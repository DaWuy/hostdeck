//! my-edition: reconnects by itself after the PC slept, the network dropped or the VPS
//! rebooted.
//!
//! A dead SSH session used to stay in the pool, so everything kept failing until the user
//! pressed Disconnect and then Connect. Every caller gets its session from
//! `SshPool::get_handle`, which now runs `ensure_live` first: it pings a session that has
//! been quiet for a while and replaces it when it is dead. `supervise` does the same in
//! the background. A command that was already sent is never repeated.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use russh::client::Handle;
use serde::Serialize;
use tokio::sync::Mutex;
use tokio::task::JoinSet;

use super::pool::{ActiveConnection, NodePilotClientHandler, SshPool};
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::vault::VaultState;

const SUPERVISE_EVERY: Duration = Duration::from_secs(5);
/// Failed attempts before the server is shown as disconnected (about ten minutes).
const MAX_FAILURES: u32 = 100;

type SharedHandle = Arc<Mutex<Handle<NodePilotClientHandler>>>;

/// Sent to the UI. `status`: `retrying` (first failure), `restored` or `failed` (gave up).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconnectEvent {
    pub server_id: String,
    pub name: String,
    pub status: &'static str,
}

pub(super) struct Reconnector {
    db: Arc<Database>,
    vault: Arc<VaultState>,
    notify: Box<dyn Fn(ReconnectEvent) + Send + Sync>,
    /// A session quiet for longer than this is pinged before it is used.
    probe_after: Duration,
    probe_timeout: Duration,
    /// Callers queued behind a failed attempt fail with it instead of each trying again.
    retry_spacing: Duration,
}

/// Belongs to one pooled session; a replacement session gets a fresh one.
pub(super) struct Health {
    lost: AtomicBool,
    /// Held while probing and reconnecting, so callers share one attempt.
    gate: Mutex<Gate>,
}

struct Gate {
    verified: Instant,
    failures: u32,
    last_attempt: Option<Instant>,
}

impl Health {
    pub(super) fn new() -> Arc<Self> {
        Arc::new(Self {
            lost: AtomicBool::new(false),
            gate: Mutex::new(Gate {
                verified: Instant::now(),
                failures: 0,
                last_attempt: None,
            }),
        })
    }
}

impl ActiveConnection {
    pub(super) fn is_lost(&self) -> bool {
        self.health.lost.load(Ordering::Relaxed)
            || self.handle.try_lock().is_ok_and(|h| h.is_closed())
    }
}

/// Only these are worth retrying. Anything else (wrong password, changed host key…) stops
/// at once: repeated failed logins could get this PC banned by the server's Fail2ban.
fn is_network_error(err: &AppError) -> bool {
    let AppError::Ssh(msg) = err else {
        return false;
    };
    [
        "Failed to connect to ",
        "SSH connection timed out",
        "SSH handshake timed out",
        "Jump host tunnel failed",
    ]
    .iter()
    .any(|prefix| msg.starts_with(prefix))
}

/// Cloudflare Access may open a browser login, which must stay the user's own action.
fn uses_cloudflare(db: &Database, server_id: &str) -> bool {
    let mut next = Some(server_id.to_string());
    for _ in 0..5 {
        let Some(id) = next.filter(|id| !id.is_empty()) else {
            return false;
        };
        let Ok(server) = db.get_server_secrets(&id) else {
            return false;
        };
        if server.cloudflare_tunnel {
            return true;
        }
        next = server.jump_server_id;
    }
    false
}

impl Reconnector {
    async fn is_alive(&self, handle: &SharedHandle, health: &Health, gate: &mut Gate) -> bool {
        if health.lost.load(Ordering::Relaxed) {
            return false;
        }
        // Busy means a command is running on it; that command reports its own failure.
        let Ok(handle) = handle.try_lock() else {
            return true;
        };
        if handle.is_closed() {
            return false;
        }
        if gate.verified.elapsed() < self.probe_after {
            return true;
        }
        let answered = matches!(
            tokio::time::timeout(self.probe_timeout, handle.send_ping()).await,
            Ok(Ok(()))
        );
        // The ping also returns when the session ends while waiting for the answer.
        if answered && !handle.is_closed() {
            gate.verified = Instant::now();
            return true;
        }
        false
    }

    fn report(&self, server_id: &str, status: &'static str) {
        let name = self
            .db
            .get_server_secrets(server_id)
            .map(|s| s.name)
            .unwrap_or_default();
        if status != "retrying" {
            self.db.log_audit(
                Some(server_id),
                "ssh.reconnect",
                server_id,
                if status == "restored" { "ok" } else { "error" },
                &format!("Automatic reconnect: {status}"),
            );
        }
        (self.notify)(ReconnectEvent {
            server_id: server_id.to_string(),
            name,
            status,
        });
    }
}

impl SshPool {
    pub fn enable_auto_reconnect(
        &self,
        db: Arc<Database>,
        vault: Arc<VaultState>,
        notify: impl Fn(ReconnectEvent) + Send + Sync + 'static,
    ) {
        let _ = self.reconnector.set(Reconnector {
            db,
            vault,
            notify: Box::new(notify),
            probe_after: Duration::from_secs(15),
            probe_timeout: Duration::from_secs(6),
            retry_spacing: Duration::from_secs(3),
        });
    }

    fn pooled(&self, server_id: &str) -> Option<(SharedHandle, Arc<Health>)> {
        let state = self.state.lock().ok()?;
        state
            .conns
            .get(server_id)
            .map(|c| (Arc::clone(&c.handle), Arc::clone(&c.health)))
    }

    fn pooled_ids(&self) -> Vec<String> {
        self.state
            .lock()
            .map(|state| state.conns.keys().cloned().collect())
            .unwrap_or_default()
    }

    /// Removes this exact session; false if it was already replaced or removed.
    fn forget(&self, server_id: &str, health: &Arc<Health>) -> bool {
        let Ok(mut state) = self.state.lock() else {
            return false;
        };
        let same = state
            .conns
            .get(server_id)
            .is_some_and(|c| Arc::ptr_eq(&c.health, health));
        if same {
            state.conns.remove(server_id);
        }
        same
    }

    /// Ok when the pooled session is usable (reconnecting if needed) or when the server is
    /// not in the pool at all, which the caller reports as "not connected".
    pub(super) async fn ensure_live(&self, server_id: &str) -> AppResult<()> {
        let Some(reconnector) = self.reconnector.get() else {
            return Ok(());
        };
        let Some((handle, health)) = self.pooled(server_id) else {
            return Ok(());
        };
        let mut gate = health.gate.lock().await;
        // Another caller may have replaced it, or the user disconnected, while we waited.
        if !self
            .pooled(server_id)
            .is_some_and(|(_, current)| Arc::ptr_eq(&current, &health))
        {
            return Ok(());
        }
        if reconnector.is_alive(&handle, &health, &mut gate).await {
            return Ok(());
        }
        health.lost.store(true, Ordering::Relaxed);

        let still_down = || {
            AppError::Ssh(
                "Connection lost. Hostdeck keeps reconnecting, try again in a few seconds.".into(),
            )
        };
        if gate
            .last_attempt
            .is_some_and(|at| at.elapsed() < reconnector.retry_spacing)
        {
            return Err(still_down());
        }
        let result = self.reconnect_once(reconnector, server_id).await;
        gate.last_attempt = Some(Instant::now());
        match result {
            Ok(()) => {
                reconnector.report(server_id, "restored");
                Ok(())
            }
            Err(err) if is_network_error(&err) && gate.failures < MAX_FAILURES => {
                gate.failures += 1;
                if gate.failures == 1 {
                    reconnector.report(server_id, "retrying");
                }
                Err(still_down())
            }
            // The vault was locked or the user disconnected meanwhile: not a failure.
            Err(err) if !reconnector.vault.is_unlocked() => Err(err),
            Err(err) => {
                if self.forget(server_id, &health) {
                    reconnector.report(server_id, "failed");
                }
                Err(err)
            }
        }
    }

    async fn reconnect_once(&self, reconnector: &Reconnector, server_id: &str) -> AppResult<()> {
        if uses_cloudflare(&reconnector.db, server_id) {
            return Err(AppError::Ssh(
                "Connection lost. Click Connect to sign in through Cloudflare again.".into(),
            ));
        }
        let key = reconnector.vault.get_key()?;
        let result = self
            .connect_or_test(&reconnector.db, &key, server_id, false, true)
            .await?;
        if result.ok {
            Ok(())
        } else {
            Err(AppError::HostKeyUntrusted(result.message))
        }
    }
}

/// Keeps every pooled session alive in the background, for as long as the app runs.
pub async fn supervise(pool: Arc<SshPool>) {
    loop {
        tokio::time::sleep(SUPERVISE_EVERY).await;
        let mut checks = JoinSet::new();
        for id in pool.pooled_ids() {
            let pool = Arc::clone(&pool);
            checks.spawn(async move {
                let _ = pool.ensure_live(&id).await;
            });
        }
        while checks.join_next().await.is_some() {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mock_vps::DemoVpsManager;
    use crate::models::UpsertServerInput;
    use crate::monitor::METRICS_BATCH_COMMAND;
    use std::sync::atomic::AtomicU16;
    use std::sync::Mutex as StdMutex;
    use tokio::net::{TcpListener, TcpStream};
    use tokio::sync::watch;
    use zeroize::Zeroizing;

    const KEY: [u8; 32] = [42; 32];

    struct Fixture {
        pool: SshPool,
        db: Arc<Database>,
        vault: Arc<VaultState>,
        id: String,
        /// Bumping it freezes every open connection, like a PC that slept: the sockets
        /// stay open but nothing gets through any more. New connections still work.
        freeze: watch::Sender<u32>,
        /// Where new connections go; port 0 means the network is down.
        target: Arc<AtomicU16>,
        events: Arc<StdMutex<Vec<&'static str>>>,
        proxy_port: u16,
        _demo: DemoVpsManager,
    }

    async fn proxy(target: Arc<AtomicU16>) -> (u16, watch::Sender<u32>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (freeze, frozen) = watch::channel(0u32);
        tokio::spawn(async move {
            while let Ok((mut client, _)) = listener.accept().await {
                let mut frozen = frozen.clone();
                frozen.borrow_and_update();
                let to = target.load(Ordering::SeqCst);
                tokio::spawn(async move {
                    if to == 0 {
                        return;
                    }
                    let mut server = TcpStream::connect(("127.0.0.1", to)).await.unwrap();
                    tokio::select! {
                        _ = tokio::io::copy_bidirectional(&mut client, &mut server) => {}
                        _ = frozen.changed() => std::future::pending::<()>().await,
                    }
                });
            }
        });
        (port, freeze)
    }

    fn server(id: Option<String>, port: u16, password: &str) -> UpsertServerInput {
        serde_json::from_value(serde_json::json!({
            "id": id, "name": "Sleepy VPS", "groupName": "Test", "tags": [],
            "host": "127.0.0.1", "port": port, "username": "root",
            "authType": "password", "password": password, "notes": ""
        }))
        .unwrap()
    }

    async fn connected() -> Fixture {
        let db = Arc::new(Database::open(std::path::Path::new(":memory:")).unwrap());
        let target = Arc::new(AtomicU16::new(0));
        let (proxy_port, freeze) = proxy(Arc::clone(&target)).await;
        let demo = DemoVpsManager::default();
        let status = demo
            .start(|port, password| {
                target.store(port, Ordering::SeqCst);
                db.upsert_server(&server(None, proxy_port, password), &KEY)
            })
            .await
            .unwrap();
        let id = status.server_id.unwrap();
        let vault = Arc::new(VaultState::default());
        vault.set_key(Zeroizing::new(KEY)).unwrap();

        let events = Arc::new(StdMutex::new(Vec::new()));
        let seen = Arc::clone(&events);
        let pool = SshPool::default();
        let _ = pool.reconnector.set(Reconnector {
            db: Arc::clone(&db),
            vault: Arc::clone(&vault),
            notify: Box::new(move |ev| seen.lock().unwrap().push(ev.status)),
            probe_after: Duration::ZERO,
            probe_timeout: Duration::from_millis(1500),
            retry_spacing: Duration::ZERO,
        });
        let first = pool.connect_or_test(&db, &KEY, &id, true, true).await.unwrap();
        assert!(first.ok);
        Fixture {
            pool,
            db,
            vault,
            id,
            freeze,
            target,
            events,
            proxy_port,
            _demo: demo,
        }
    }

    impl Fixture {
        async fn run(&self) -> AppResult<String> {
            tokio::time::timeout(
                Duration::from_secs(20),
                self.pool.exec_command(&self.id, METRICS_BATCH_COMMAND, 10),
            )
            .await
            .expect("must not hang")
            .map(|out| out.stdout)
        }

        fn sleep_pc(&self) {
            self.freeze.send_modify(|n| *n += 1);
        }

        fn events(&self) -> Vec<&'static str> {
            self.events.lock().unwrap().clone()
        }
    }

    #[tokio::test]
    async fn healthy_session_is_kept() {
        let f = connected().await;
        let (before, _) = f.pool.pooled(&f.id).unwrap();
        for _ in 0..3 {
            assert!(!f.run().await.unwrap().is_empty());
        }
        let (after, _) = f.pool.pooled(&f.id).unwrap();
        assert!(Arc::ptr_eq(&before, &after));
        assert!(f.events().is_empty());
    }

    #[tokio::test]
    async fn frozen_session_after_sleep_is_replaced() {
        let f = connected().await;
        f.sleep_pc();
        assert!(!f.run().await.unwrap().is_empty());
        assert_eq!(f.events(), ["restored"]);
        // Works for callers that open their own channel, too (terminal, SFTP, tunnels).
        let handle = f.pool.get_handle(&f.id).await.unwrap();
        handle.lock().await.channel_open_session().await.unwrap();
    }

    #[tokio::test]
    async fn concurrent_callers_share_one_reconnect() {
        let f = connected().await;
        f.sleep_pc();
        let (a, b, c) = tokio::join!(f.run(), f.run(), f.run());
        assert!(a.is_ok() && b.is_ok() && c.is_ok());
        assert_eq!(f.events(), ["restored"]);
    }

    #[tokio::test]
    async fn closed_session_is_replaced() {
        let f = connected().await;
        let (handle, _) = f.pool.pooled(&f.id).unwrap();
        handle
            .lock()
            .await
            .disconnect(russh::Disconnect::ByApplication, "gone", "en")
            .await
            .unwrap();
        assert!(!f.run().await.unwrap().is_empty());
        assert_eq!(f.events(), ["restored"]);
    }

    #[tokio::test]
    async fn keeps_trying_while_the_network_is_down() {
        let f = connected().await;
        let port = f.target.swap(0, Ordering::SeqCst);
        f.sleep_pc();
        assert!(f.run().await.is_err());
        assert!(f.run().await.is_err());
        // Still listed, without a latency, and reported once.
        assert_eq!(f.pool.connected_summary().await.get(&f.id), Some(&None));
        assert_eq!(f.events(), ["retrying"]);

        f.target.store(port, Ordering::SeqCst);
        assert!(!f.run().await.unwrap().is_empty());
        assert_eq!(f.events(), ["retrying", "restored"]);
        assert!(f.pool.connected_summary().await[&f.id].is_some());
    }

    #[tokio::test]
    async fn rejected_login_stops_after_one_attempt() {
        let f = connected().await;
        f.db.upsert_server(&server(Some(f.id.clone()), f.proxy_port, "wrong"), &KEY)
            .unwrap();
        f.sleep_pc();
        assert!(f.run().await.is_err());
        assert!(f.pool.connected_summary().await.is_empty());
        assert!(f.run().await.unwrap_err().to_string().contains("not connected"));
        assert_eq!(f.events(), ["failed"]);
    }

    #[tokio::test]
    async fn disconnected_or_locked_stays_that_way() {
        let f = connected().await;
        f.pool.disconnect(&f.id).await;
        assert!(f.run().await.unwrap_err().to_string().contains("not connected"));

        let f = connected().await;
        f.sleep_pc();
        f.vault.lock();
        assert!(matches!(f.run().await, Err(AppError::VaultLocked)));
        assert!(f.events().is_empty());
    }

    #[tokio::test]
    async fn open_terminal_survives_a_wrong_lost_verdict() {
        let f = connected().await;
        let (handle, health) = f.pool.pooled(&f.id).unwrap();
        let mut terminal = handle.lock().await.channel_open_session().await.unwrap();
        drop(handle);
        health.lost.store(true, Ordering::Relaxed);
        f.run().await.unwrap();
        assert_eq!(f.events(), ["restored"]);

        terminal.exec(true, METRICS_BATCH_COMMAND).await.unwrap();
        let mut got_output = false;
        while let Some(msg) = tokio::time::timeout(Duration::from_secs(10), terminal.wait())
            .await
            .unwrap()
        {
            got_output |= matches!(msg, russh::ChannelMsg::Data { .. });
        }
        assert!(got_output);
    }

    #[test]
    fn only_network_errors_are_retried() {
        for msg in [
            "Failed to connect to 1.2.3.4:22: timed out",
            "SSH connection timed out",
            "Jump host tunnel failed: x",
        ] {
            assert!(is_network_error(&AppError::Ssh(msg.into())), "{msg}");
        }
        for msg in [
            "Authentication failed for root@1.2.3.4:22 (check credentials or authorized_keys)",
            "Password authentication error: x",
            "Invalid private key or passphrase: x",
        ] {
            assert!(!is_network_error(&AppError::Ssh(msg.into())), "{msg}");
        }
        assert!(!is_network_error(&AppError::HostKeyUntrusted("changed".into())));
    }
}
