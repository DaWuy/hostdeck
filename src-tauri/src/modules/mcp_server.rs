use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use chrono::Utc;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use uuid::Uuid;

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::modules::{cloudflare, database, docker, network, ops, pm2, systemd};
use crate::monitor::{MonitorCache, METRICS_BATCH_COMMAND};
use crate::ssh::pool::SshPool;
use crate::ssh::sftp;
use crate::vault::VaultState;

#[derive(Debug, Clone)]
pub struct McpLocalConfig {
    pub port: u16,
    /// "read_only" | "ask" | "full"
    pub permission_mode: String,
    pub auto_start: bool,
    pub token: String,
}

impl McpLocalConfig {
    pub fn normalize_mode(raw: &str) -> String {
        match raw {
            "ask" => "ask".to_string(),
            "full" => "full".to_string(),
            _ => "read_only".to_string(),
        }
    }

    pub fn mode_to_db_int(mode: &str) -> i64 {
        match mode {
            "full" => 1,
            "ask" => 2,
            _ => 0,
        }
    }

    pub fn mode_from_db_int(v: i64) -> String {
        match v {
            1 => "full".to_string(),
            2 => "ask".to_string(),
            _ => "read_only".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerCallLog {
    pub id: String,
    pub ts: i64,
    pub tool: String,
    pub server_id: Option<String>,
    pub server_name: Option<String>,
    pub ok: bool,
    pub summary: String,
    pub args_preview: String,
    pub output_preview: String,
    pub backup_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpApprovalRequest {
    pub id: String,
    pub tool: String,
    pub server_id: String,
    pub server_name: String,
    pub summary: String,
    pub command: Option<String>,
    pub path: Option<String>,
    pub content_preview: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpExposedTool {
    pub name: String,
    pub description: String,
    pub write: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpLocalServerStatus {
    pub running: bool,
    pub port: u16,
    pub endpoint: String,
    pub token: String,
    pub allow_exec: bool,
    pub permission_mode: String,
    pub auto_start: bool,
    pub request_count: u64,
    pub exposed_tools: Vec<String>,
    pub exposed_tool_details: Vec<McpExposedTool>,
    pub recent_calls: Vec<McpServerCallLog>,
    pub pending_approvals: Vec<McpApprovalRequest>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpLocalSelfTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub tool_count: usize,
    pub message: String,
}

struct InnerState {
    hydrated: bool,
    running: bool,
    port: u16,
    token: String,
    permission_mode: String, // "read_only" | "ask" | "full"
    auto_start: bool,
    request_count: u64,
    recent_calls: Vec<McpServerCallLog>,
    pending_approvals: HashMap<String, (McpApprovalRequest, oneshot::Sender<bool>)>,
    app_handle: Option<AppHandle>,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

pub struct McpLocalServer {
    inner: Arc<Mutex<InnerState>>,
}

impl Default for McpLocalServer {
    fn default() -> Self {
        Self {
            inner: Arc::new(Mutex::new(InnerState {
                hydrated: false,
                running: false,
                port: 39281,
                token: generate_mcp_token(),
                permission_mode: "read_only".into(),
                auto_start: true,
                request_count: 0,
                recent_calls: Vec::new(),
                pending_approvals: HashMap::new(),
                app_handle: None,
                shutdown_tx: None,
            })),
        }
    }
}

pub fn generate_mcp_token() -> String {
    let mut bytes = [0u8; 20];
    rand::thread_rng().fill_bytes(&mut bytes);
    format!("hd_mcp_{}", hex::encode(bytes))
}

/// Hard safety guard blocking catastrophic commands even when Full Exec is enabled.
pub fn check_command_guard(command: &str) -> Result<(), String> {
    let normalized = command
        .to_ascii_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");

    // Fork bomb
    if normalized.contains(":(){ :|:& };:") || normalized.contains(":(){:|:&};:") {
        return Err("Blocked by Command Guard: fork bomb pattern detected.".into());
    }

    // Disk wipe / formatting
    if normalized.contains("mkfs.") || normalized.contains(" mkfs ") || normalized.starts_with("mkfs ") {
        return Err("Blocked by Command Guard: filesystem format (mkfs) is forbidden via MCP.".into());
    }
    if normalized.contains("dd ") && normalized.contains("of=/dev/") {
        return Err("Blocked by Command Guard: raw block device write (dd of=/dev/...) is forbidden.".into());
    }
    if normalized.contains("> /dev/sd")
        || normalized.contains(">/dev/sd")
        || normalized.contains("> /dev/nvme")
        || normalized.contains(">/dev/nvme")
        || normalized.contains("> /dev/vd")
        || normalized.contains(">/dev/vd")
    {
        return Err("Blocked by Command Guard: redirecting output to raw disk device is forbidden.".into());
    }

    // Root filesystem wipe (`rm -rf /`, `rm -fr /*`, `rm -rf --no-preserve-root /`)
    if normalized.contains("rm ") && (normalized.contains(" -rf ") || normalized.contains(" -fr ") || normalized.contains("--no-preserve-root")) {
        for tok in normalized.split_whitespace() {
            let clean = tok.trim_matches(|c| c == '"' || c == '\'' || c == ';');
            if clean == "/" || clean == "/*" {
                return Err("Blocked by Command Guard: deleting root filesystem ('/' or '/*') is forbidden.".into());
            }
        }
    }

    // Destructive recursive chmod on root
    if normalized.contains("chmod ") && normalized.contains("-r") && normalized.contains("777") {
        for tok in normalized.split_whitespace() {
            if tok.trim_matches(|c| c == '"' || c == '\'' || c == ';') == "/" {
                return Err("Blocked by Command Guard: recursive chmod 777 on '/' is forbidden.".into());
            }
        }
    }

    // Hard host poweroff / shutdown
    let segments = normalized.split(|c| c == ';' || c == '&' || c == '|');
    for seg in segments {
        let s = seg.trim().trim_start_matches("sudo ").trim();
        if s == "poweroff"
            || s == "halt"
            || s.starts_with("poweroff ")
            || s.starts_with("halt ")
            || s.starts_with("shutdown ")
            || s == "shutdown"
            || s == "init 0"
        {
            return Err("Blocked by Command Guard: host shutdown/poweroff is disabled via MCP.".into());
        }
    }

    Ok(())
}

pub fn exposed_tool_details(permission_mode: &str) -> Vec<McpExposedTool> {
    let write_enabled = permission_mode != "read_only";
    let mut list = vec![
        McpExposedTool {
            name: "list_servers".into(),
            description: "List all Linux VPSes saved in Hostdeck with connection status and OS".into(),
            write: false,
        },
        McpExposedTool {
            name: "connect_server".into(),
            description: "Connect an offline VPS using Hostdeck Vault and verified TOFU host key".into(),
            write: false,
        },
        McpExposedTool {
            name: "get_metrics".into(),
            description: "Read live CPU, RAM, disk, network, load average, and top processes".into(),
            write: false,
        },
        McpExposedTool {
            name: "read_logs".into(),
            description: "Read failed systemd units and recent journalctl error logs".into(),
            write: false,
        },
        McpExposedTool {
            name: "list_services".into(),
            description: "List systemd services and their active/enabled state".into(),
            write: false,
        },
        McpExposedTool {
            name: "pm2_list".into(),
            description: "List PM2 Node.js processes with CPU, RAM, uptime, and restart count".into(),
            write: false,
        },
        McpExposedTool {
            name: "pm2_logs".into(),
            description: "Read recent stdout/stderr logs for a PM2 process".into(),
            write: false,
        },
        McpExposedTool {
            name: "docker_overview".into(),
            description: "List Docker containers, images, volumes, networks, and Compose stacks".into(),
            write: false,
        },
        McpExposedTool {
            name: "docker_logs".into(),
            description: "Tail logs from a specific Docker container".into(),
            write: false,
        },
        McpExposedTool {
            name: "cf_tunnel_status".into(),
            description: "Inspect Cloudflare Tunnel (cloudflared) status, edge POPs, ingress routes, and logs".into(),
            write: false,
        },
        McpExposedTool {
            name: "list_ports".into(),
            description: "List listening TCP/UDP ports and owning processes (ss -tulpn)".into(),
            write: false,
        },
        McpExposedTool {
            name: "sftp_list_dir".into(),
            description: "List files and directories at an absolute path via SFTP".into(),
            write: false,
        },
        McpExposedTool {
            name: "sftp_read_file".into(),
            description: "Read a text or config file via SFTP (max 5 MB)".into(),
            write: false,
        },
        McpExposedTool {
            name: "db_query_readonly".into(),
            description: "Run read-only SQL (SELECT/SHOW/EXPLAIN) or Redis read commands over SSH".into(),
            write: false,
        },
    ];
    if write_enabled {
        list.push(McpExposedTool {
            name: "pm2_action".into(),
            description: "Reload, restart, stop, start, or flush logs for a PM2 process".into(),
            write: true,
        });
        list.push(McpExposedTool {
            name: "sftp_write_file".into(),
            description: "Write a remote text/config file via SFTP with automatic Time Machine backup".into(),
            write: true,
        });
        list.push(McpExposedTool {
            name: "exec_command".into(),
            description: "Run a Linux shell command over SSH (protected by Command Guard & audited)".into(),
            write: true,
        });
    }
    list
}

pub fn exposed_tool_names(permission_mode: &str) -> Vec<String> {
    exposed_tool_details(permission_mode)
        .into_iter()
        .map(|t| t.name)
        .collect()
}

fn is_write_tool(name: &str) -> bool {
    matches!(
        name,
        "exec_command" | "vps_exec_command" | "sftp_write_file" | "pm2_action"
    )
}

fn tool_definitions(permission_mode: &str) -> Vec<Value> {
    let write_enabled = permission_mode != "read_only";
    let mut defs = vec![
        json!({
            "name": "list_servers",
            "description": "List all Linux VPS servers configured in Hostdeck with id, name, connection status, group, and OS (passwords and SSH keys are never exposed).",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "connect_server",
            "description": "Open an SSH connection to an offline VPS saved in Hostdeck using its encrypted Vault credentials (only succeeds if the SSH host key is already trusted in Hostdeck).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name from list_servers" }
                },
                "required": ["serverId"]
            }
        }),
        json!({
            "name": "get_metrics",
            "description": "Collect live CPU, RAM, disk, network, load average, and top processes from a connected Linux VPS.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name from list_servers" }
                },
                "required": ["serverId"]
            }
        }),
        json!({
            "name": "read_logs",
            "description": "Read failed systemd services and recent journalctl error logs (or logs for a specific systemd unit).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" },
                    "unit": { "type": "string", "description": "Optional systemd unit name e.g. cloudflared.service or nginx.service" },
                    "lines": { "type": "integer", "description": "Number of lines (10-200, default 60)" }
                },
                "required": ["serverId"]
            }
        }),
        json!({
            "name": "list_services",
            "description": "List systemd services on a connected VPS, optionally filtered by substring.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" },
                    "filter": { "type": "string", "description": "Optional case-insensitive substring filter e.g. nginx, docker, cloudflared" }
                },
                "required": ["serverId"]
            }
        }),
        json!({
            "name": "pm2_list",
            "description": "List PM2 Node.js applications on a connected VPS with CPU, RAM, status, uptime, and restart count.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" }
                },
                "required": ["serverId"]
            }
        }),
        json!({
            "name": "pm2_logs",
            "description": "Read recent logs from a PM2 application on a connected VPS.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" },
                    "target": { "type": "string", "description": "PM2 app name, ID, or 'all'" },
                    "lines": { "type": "integer", "description": "Lines to fetch (10-500, default 80)" }
                },
                "required": ["serverId", "target"]
            }
        }),
        json!({
            "name": "docker_overview",
            "description": "List Docker containers, images, volumes, networks, and Compose stacks on a connected VPS.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" }
                },
                "required": ["serverId"]
            }
        }),
        json!({
            "name": "docker_logs",
            "description": "Read recent logs from a specific Docker container on a connected VPS.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" },
                    "container": { "type": "string", "description": "Container name or ID from docker_overview" },
                    "tail": { "type": "integer", "description": "Lines to fetch (10-500, default 100)" }
                },
                "required": ["serverId", "container"]
            }
        }),
        json!({
            "name": "cf_tunnel_status",
            "description": "Inspect Cloudflare Tunnel (cloudflared) status, edge POP connections, config.yml ingress routes, and recent logs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" }
                },
                "required": ["serverId"]
            }
        }),
        json!({
            "name": "list_ports",
            "description": "List listening TCP/UDP ports and owning processes (ss -tulpn) on a connected VPS.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" }
                },
                "required": ["serverId"]
            }
        }),
        json!({
            "name": "sftp_list_dir",
            "description": "List files and directories at an absolute path on a connected VPS.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" },
                    "path": { "type": "string", "description": "Absolute directory path e.g. /etc/cloudflared or /var/www" }
                },
                "required": ["serverId", "path"]
            }
        }),
        json!({
            "name": "sftp_read_file",
            "description": "Read a text/config file on a connected VPS via SFTP (max 5 MB).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" },
                    "path": { "type": "string", "description": "Absolute file path" }
                },
                "required": ["serverId", "path"]
            }
        }),
        json!({
            "name": "db_query_readonly",
            "description": "Run a strictly read-only query (SELECT/SHOW/DESCRIBE/EXPLAIN on MySQL/PostgreSQL, or GET/KEYS/INFO on Redis) over SSH on a connected VPS.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" },
                    "engine": { "type": "string", "enum": ["mysql", "postgres", "redis"] },
                    "database": { "type": "string", "description": "Database name (or Redis DB index like '0')" },
                    "query": { "type": "string", "description": "Read-only SQL or Redis command" },
                    "username": { "type": "string", "description": "DB user (optional, default root/postgres)" },
                    "password": { "type": "string", "description": "DB password (optional)" },
                    "dockerContainer": { "type": "string", "description": "Optional Docker container name running the DB" }
                },
                "required": ["serverId", "engine", "query"]
            }
        }),
    ];

    if write_enabled {
        defs.push(json!({
            "name": "pm2_action",
            "description": "Control a PM2 process (reload, restart, stop, start, flush). May prompt the user for approval in Hostdeck.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" },
                    "target": { "type": "string", "description": "PM2 app name, ID, or 'all'" },
                    "action": { "type": "string", "enum": ["reload", "restart", "stop", "start", "flush"] }
                },
                "required": ["serverId", "target", "action"]
            }
        }));
        defs.push(json!({
            "name": "sftp_write_file",
            "description": "Write or update a text/config file on a connected VPS via SFTP. Hostdeck automatically saves a Time Machine backup before overwriting (may prompt for user approval).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" },
                    "path": { "type": "string", "description": "Absolute remote file path" },
                    "content": { "type": "string", "description": "Full UTF-8 file content to write" },
                    "note": { "type": "string", "description": "Optional backup note" }
                },
                "required": ["serverId", "path", "content"]
            }
        }));
        defs.push(json!({
            "name": "exec_command",
            "description": "Execute a shell command on a connected Linux VPS (protected by Command Guard, audited, and may prompt for user approval in Hostdeck).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "serverId": { "type": "string", "description": "Server ID or exact server name" },
                    "command": { "type": "string", "description": "Linux shell command to execute" }
                },
                "required": ["serverId", "command"]
            }
        }));
    }
    defs
}

impl McpLocalServer {
    pub fn set_app_handle(&self, handle: AppHandle) {
        self.inner.lock().unwrap().app_handle = Some(handle);
    }

    pub fn is_hydrated(&self) -> bool {
        self.inner.lock().unwrap().hydrated
    }

    pub fn configure(&self, cfg: &McpLocalConfig) {
        let mut g = self.inner.lock().unwrap();
        g.hydrated = true;
        if !g.running {
            g.port = cfg.port;
        }
        g.permission_mode = McpLocalConfig::normalize_mode(&cfg.permission_mode);
        g.auto_start = cfg.auto_start;
        g.token = cfg.token.clone();
    }

    pub fn current_config(&self) -> McpLocalConfig {
        let g = self.inner.lock().unwrap();
        McpLocalConfig {
            port: g.port,
            permission_mode: g.permission_mode.clone(),
            auto_start: g.auto_start,
            token: g.token.clone(),
        }
    }

    pub fn status(&self) -> McpLocalServerStatus {
        let g = self.inner.lock().unwrap();
        let mut pending: Vec<McpApprovalRequest> = g
            .pending_approvals
            .values()
            .map(|(req, _)| req.clone())
            .collect();
        pending.sort_by_key(|r| r.created_at);

        McpLocalServerStatus {
            running: g.running,
            port: g.port,
            endpoint: format!("http://127.0.0.1:{}/mcp", g.port),
            token: g.token.clone(),
            allow_exec: g.permission_mode != "read_only",
            permission_mode: g.permission_mode.clone(),
            auto_start: g.auto_start,
            request_count: g.request_count,
            exposed_tools: exposed_tool_names(&g.permission_mode),
            exposed_tool_details: exposed_tool_details(&g.permission_mode),
            recent_calls: g.recent_calls.clone(),
            pending_approvals: pending,
        }
    }

    pub fn regenerate_token(&self) -> McpLocalServerStatus {
        {
            let mut g = self.inner.lock().unwrap();
            g.token = generate_mcp_token();
        }
        self.status()
    }

    pub fn set_permission_mode(&self, mode: &str) -> McpLocalServerStatus {
        {
            let mut g = self.inner.lock().unwrap();
            g.permission_mode = McpLocalConfig::normalize_mode(mode);
        }
        self.status()
    }

    pub fn set_allow_exec(&self, allow_exec: bool) -> McpLocalServerStatus {
        self.set_permission_mode(if allow_exec { "full" } else { "read_only" })
    }

    pub fn set_auto_start(&self, auto_start: bool) -> McpLocalServerStatus {
        {
            let mut g = self.inner.lock().unwrap();
            g.auto_start = auto_start;
        }
        self.status()
    }

    pub fn clear_recent_calls(&self) -> McpLocalServerStatus {
        {
            let mut g = self.inner.lock().unwrap();
            g.recent_calls.clear();
        }
        self.status()
    }

    pub fn resolve_approval(&self, approval_id: &str, approved: bool) -> bool {
        let entry = {
            let mut g = self.inner.lock().unwrap();
            let removed = g.pending_approvals.remove(approval_id);
            if let Some(ref handle) = g.app_handle {
                let _ = handle.emit("mcp:updated", ());
            }
            removed
        };
        if let Some((_, tx)) = entry {
            let _ = tx.send(approved);
            return true;
        }
        false
    }

    pub fn stop(&self) -> McpLocalServerStatus {
        {
            let mut g = self.inner.lock().unwrap();
            if let Some(tx) = g.shutdown_tx.take() {
                let _ = tx.send(());
            }
            for (_, (_, tx)) in g.pending_approvals.drain() {
                let _ = tx.send(false);
            }
            g.running = false;
        }
        self.status()
    }

    pub async fn start(
        &self,
        port: u16,
        permission_mode: &str,
        db: Arc<Database>,
        vault: Arc<VaultState>,
        ssh_pool: Arc<SshPool>,
        monitor: Arc<MonitorCache>,
    ) -> AppResult<McpLocalServerStatus> {
        self.stop();

        let listener = TcpListener::bind(("127.0.0.1", port))
            .await
            .map_err(|e| AppError::Io(format!("Cannot bind 127.0.0.1:{port}: {e}")))?;
        let bound_port = listener.local_addr()?.port();
        let mode = McpLocalConfig::normalize_mode(permission_mode);

        let (tx, mut rx) = oneshot::channel::<()>();
        {
            let mut g = self.inner.lock().unwrap();
            g.running = true;
            g.port = bound_port;
            g.permission_mode = mode;
            g.shutdown_tx = Some(tx);
        }

        let inner = Arc::clone(&self.inner);
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut rx => {
                        break;
                    }
                    accept_res = listener.accept() => {
                        let Ok((stream, _)) = accept_res else { continue };
                        let inner_c = Arc::clone(&inner);
                        let db_c = Arc::clone(&db);
                        let vault_c = Arc::clone(&vault);
                        let pool_c = Arc::clone(&ssh_pool);
                        let mon_c = Arc::clone(&monitor);
                        tokio::spawn(async move {
                            let _ = handle_connection(stream, inner_c, db_c, vault_c, pool_c, mon_c).await;
                        });
                    }
                }
            }
            if let Ok(mut g) = inner.lock() {
                g.running = false;
            }
        });

        Ok(self.status())
    }

    pub async fn self_test(&self) -> McpLocalSelfTestResult {
        let st = self.status();
        if !st.running {
            return McpLocalSelfTestResult {
                ok: false,
                latency_ms: 0,
                tool_count: 0,
                message: "MCP Server đang tắt.".into(),
            };
        }

        let started = Instant::now();
        let client = match reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                return McpLocalSelfTestResult {
                    ok: false,
                    latency_ms: 0,
                    tool_count: 0,
                    message: format!("HTTP client error: {e}"),
                }
            }
        };

        let resp = match client
            .post(&st.endpoint)
            .bearer_auth(&st.token)
            .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }))
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                return McpLocalSelfTestResult {
                    ok: false,
                    latency_ms: started.elapsed().as_millis() as u64,
                    tool_count: 0,
                    message: format!("Không kết nối được {}: {e}", st.endpoint),
                }
            }
        };

        let ms = started.elapsed().as_millis() as u64;
        if !resp.status().is_success() {
            return McpLocalSelfTestResult {
                ok: false,
                latency_ms: ms,
                tool_count: 0,
                message: format!("HTTP {}", resp.status()),
            };
        }

        let v: Value = match resp.json().await {
            Ok(j) => j,
            Err(e) => {
                return McpLocalSelfTestResult {
                    ok: false,
                    latency_ms: ms,
                    tool_count: 0,
                    message: format!("JSON không hợp lệ: {e}"),
                }
            }
        };

        let count = v["result"]["tools"]
            .as_array()
            .map(|a| a.len())
            .unwrap_or(0);
        McpLocalSelfTestResult {
            ok: count > 0,
            latency_ms: ms,
            tool_count: count,
            message: format!("OK · {count} tools · {ms}ms"),
        }
    }
}

async fn request_user_approval(
    inner: &Arc<Mutex<InnerState>>,
    req: McpApprovalRequest,
) -> Result<(), AppError> {
    let (tx, rx) = oneshot::channel::<bool>();
    let approval_id = req.id.clone();

    let handle_opt = {
        let mut g = inner.lock().unwrap();
        g.pending_approvals.insert(approval_id.clone(), (req.clone(), tx));
        g.app_handle.clone()
    };

    if let Some(handle) = handle_opt {
        let _ = handle.emit("mcp:approval_request", &req);
        let _ = handle.emit("mcp:updated", ());
        if let Some(win) = handle.get_webview_window("main") {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
    }

    match tokio::time::timeout(std::time::Duration::from_secs(90), rx).await {
        Ok(Ok(true)) => Ok(()),
        Ok(Ok(false)) => Err(AppError::InvalidInput(
            "User rejected this MCP action in Hostdeck.".into(),
        )),
        Ok(Err(_)) => Err(AppError::InvalidInput(
            "MCP approval cancelled because Hostdeck stopped the server.".into(),
        )),
        Err(_) => {
            let mut g = inner.lock().unwrap();
            g.pending_approvals.remove(&approval_id);
            if let Some(ref handle) = g.app_handle {
                let _ = handle.emit("mcp:updated", ());
            }
            Err(AppError::InvalidInput(
                "Timed out waiting for user approval in Hostdeck (90s).".into(),
            ))
        }
    }
}

async fn handle_connection(
    mut stream: TcpStream,
    inner: Arc<Mutex<InnerState>>,
    db: Arc<Database>,
    vault: Arc<VaultState>,
    ssh_pool: Arc<SshPool>,
    monitor: Arc<MonitorCache>,
) -> AppResult<()> {
    let mut raw = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let mut header_end: Option<usize> = None;
    let mut content_length: usize = 0;

    loop {
        let n = tokio::time::timeout(std::time::Duration::from_secs(10), stream.read(&mut chunk))
            .await
            .map_err(|_| AppError::Io("HTTP read timeout".into()))??;
        if n == 0 {
            break;
        }
        raw.extend_from_slice(&chunk[..n]);
        if raw.len() > 2 * 1024 * 1024 {
            write_http(&mut stream, "413 Payload Too Large", "application/json", r#"{"error":"too large"}"#).await?;
            return Ok(());
        }
        if header_end.is_none() {
            if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                header_end = Some(pos + 4);
                let hdr_str = String::from_utf8_lossy(&raw[..pos]);
                for line in hdr_str.lines().skip(1) {
                    if let Some((k, v)) = line.split_once(':') {
                        if k.trim().eq_ignore_ascii_case("content-length") {
                            content_length = v.trim().parse::<usize>().unwrap_or(0);
                        }
                    }
                }
            }
        }
        if let Some(hend) = header_end {
            if raw.len() >= hend + content_length {
                break;
            }
        }
    }

    let Some(hend) = header_end else {
        return Ok(());
    };
    let hdr_str = String::from_utf8_lossy(&raw[..hend - 4]).to_string();
    let body_bytes = &raw[hend..raw.len().min(hend + content_length)];
    let first_line = hdr_str.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("/");

    if method == "OPTIONS" {
        write_http(&mut stream, "204 No Content", "text/plain", "").await?;
        return Ok(());
    }

    if method == "GET" && path == "/health" {
        write_http(&mut stream, "200 OK", "application/json", r#"{"ok":true,"server":"Hostdeck MCP"}"#).await?;
        return Ok(());
    }

    if path != "/mcp" {
        write_http(&mut stream, "404 Not Found", "application/json", r#"{"error":"Use POST /mcp"}"#).await?;
        return Ok(());
    }

    if method == "DELETE" {
        write_http(&mut stream, "204 No Content", "text/plain", "").await?;
        return Ok(());
    }

    if method != "POST" {
        write_http(&mut stream, "405 Method Not Allowed", "application/json", r#"{"error":"POST required"}"#).await?;
        return Ok(());
    }

    let mut auth_header = String::new();
    for line in hdr_str.lines().skip(1) {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("authorization") {
                auth_header = v.trim().to_string();
            }
        }
    }

    let (expected_token, permission_mode) = {
        let g = inner.lock().unwrap();
        (g.token.clone(), g.permission_mode.clone())
    };
    let provided = auth_header.strip_prefix("Bearer ").unwrap_or("");
    if provided != expected_token {
        write_http(
            &mut stream,
            "401 Unauthorized",
            "application/json",
            r#"{"jsonrpc":"2.0","error":{"code":-32001,"message":"Invalid or missing Bearer token"}}"#,
        )
        .await?;
        return Ok(());
    }

    let req: Value = match serde_json::from_slice(body_bytes) {
        Ok(v) => v,
        Err(e) => {
            let err_json = json!({
                "jsonrpc": "2.0",
                "id": Value::Null,
                "error": { "code": -32700, "message": format!("Invalid JSON: {e}") }
            });
            write_http(&mut stream, "400 Bad Request", "application/json", &err_json.to_string()).await?;
            return Ok(());
        }
    };

    let id = req.get("id").cloned();
    let rpc_method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    if let Ok(mut g) = inner.lock() {
        g.request_count += 1;
    }

    if rpc_method == "notifications/initialized" || id.is_none() {
        write_http(&mut stream, "202 Accepted", "application/json", "").await?;
        return Ok(());
    }
    let req_id = id.unwrap_or(Value::Null);

    let response = match rpc_method {
        "initialize" => {
            let requested = params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or("2025-03-26");
            let negotiated = match requested {
                "2025-06-18" | "2025-03-26" | "2024-11-05" => requested,
                _ => "2025-03-26",
            };
            json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": negotiated,
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "Hostdeck", "version": env!("CARGO_PKG_VERSION") }
                }
            })
        }
        "ping" => json!({ "jsonrpc": "2.0", "id": req_id, "result": {} }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": { "tools": tool_definitions(&permission_mode) }
        }),
        "tools/call" => {
            let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let raw_srv = args
                .get("serverId")
                .or_else(|| args.get("serverName"))
                .or_else(|| args.get("server"))
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let args_preview = serde_json::to_string(&args)
                .unwrap_or_else(|_| "{}".into())
                .chars()
                .take(400)
                .collect::<String>();

            match vault.get_key() {
                Err(_) => json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "isError": true,
                        "content": [{ "type": "text", "text": "Hostdeck Vault is locked. Unlock Hostdeck first." }]
                    }
                }),
                Ok(master_key) => {
                    let resolved_srv = resolve_server_meta(&args, &db, &ssh_pool).await.ok();
                    let srv_id_opt = resolved_srv.as_ref().map(|(id, _)| id.clone()).or(raw_srv.clone());
                    let srv_name_opt = resolved_srv.as_ref().map(|(_, name)| name.clone()).or(raw_srv);

                    let allow_exec = permission_mode != "read_only";
                    let mut gate_error: Option<AppError> = None;

                    // Pre-check Command Guard & Human Approval when calling a write tool
                    if is_write_tool(tool_name) {
                        if !allow_exec {
                            gate_error = Some(AppError::InvalidInput(format!(
                                "{tool_name} is disabled while Hostdeck MCP Server is in Read-Only mode."
                            )));
                        } else {
                            if matches!(tool_name, "exec_command" | "vps_exec_command") {
                                if let Some(cmd) = args.get("command").and_then(|v| v.as_str()) {
                                    if let Err(msg) = check_command_guard(cmd) {
                                        gate_error = Some(AppError::InvalidInput(msg));
                                    }
                                }
                            }
                            if gate_error.is_none() && permission_mode == "ask" {
                                // Check user-defined Auto-Approve Rules (Command Guard already passed above!)
                                let subject = match tool_name {
                                    "exec_command" | "vps_exec_command" => args
                                        .get("command")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string(),
                                    "sftp_write_file" => args
                                        .get("path")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string(),
                                    "pm2_action" => format!(
                                        "{} {}",
                                        args.get("action").and_then(|v| v.as_str()).unwrap_or(""),
                                        args.get("target").and_then(|v| v.as_str()).unwrap_or("")
                                    ),
                                    _ => String::new(),
                                };
                                let auto_rules = db.list_mcp_auto_approve_rules().unwrap_or_default();
                                let auto_allowed =
                                    ops::matches_any_auto_approve_rule(&auto_rules, tool_name, &subject);

                                if !auto_allowed {
                                    let req_obj = build_approval_request(
                                        tool_name,
                                        &args,
                                        srv_id_opt.as_deref().unwrap_or(""),
                                        srv_name_opt.as_deref().unwrap_or("VPS"),
                                    );
                                    if let Err(e) = request_user_approval(&inner, req_obj).await {
                                        gate_error = Some(e);
                                    }
                                }
                            }
                        }
                    }

                    let exec_res = match gate_error {
                        Some(err) => Err(err),
                        None => {
                            execute_hostdeck_tool_with_vault(
                                tool_name,
                                &args,
                                allow_exec,
                                Some(&master_key),
                                &db,
                                &ssh_pool,
                                &monitor,
                            )
                            .await
                        }
                    };

                    match exec_res {
                        Ok(text) => {
                            let (summary, backup_id) = summarize_tool_result(tool_name, &args, &text);
                            record_call(
                                &inner,
                                &db,
                                tool_name,
                                srv_id_opt.as_deref(),
                                srv_name_opt.as_deref(),
                                true,
                                &summary,
                                &args_preview,
                                &text,
                                backup_id,
                            );
                            if tool_name == "connect_server" {
                                if let Some(handle) = inner.lock().unwrap().app_handle.clone() {
                                    let _ = handle.emit("servers:changed", ());
                                }
                            }
                            json!({
                                "jsonrpc": "2.0",
                                "id": req_id,
                                "result": {
                                    "content": [{ "type": "text", "text": text }]
                                }
                            })
                        }
                        Err(e) => {
                            let msg = e.to_string();
                            record_call(
                                &inner,
                                &db,
                                tool_name,
                                srv_id_opt.as_deref(),
                                srv_name_opt.as_deref(),
                                false,
                                &msg,
                                &args_preview,
                                &msg,
                                None,
                            );
                            json!({
                                "jsonrpc": "2.0",
                                "id": req_id,
                                "result": {
                                    "isError": true,
                                    "content": [{ "type": "text", "text": format!("Error: {msg}") }]
                                }
                            })
                        }
                    }
                }
            }
        }
        other => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": { "code": -32601, "message": format!("Method not found: {other}") }
        }),
    };

    write_http(&mut stream, "200 OK", "application/json", &response.to_string()).await?;
    Ok(())
}

fn build_approval_request(
    tool: &str,
    args: &Value,
    server_id: &str,
    server_name: &str,
) -> McpApprovalRequest {
    let command = args.get("command").and_then(|v| v.as_str()).map(str::to_string);
    let path = args.get("path").and_then(|v| v.as_str()).map(str::to_string);
    let content_preview = args
        .get("content")
        .and_then(|v| v.as_str())
        .map(|s| s.chars().take(1200).collect());

    let summary = match tool {
        "exec_command" | "vps_exec_command" => {
            format!("Chạy lệnh SSH trên {server_name}")
        }
        "sftp_write_file" => {
            format!(
                "Ghi tệp {} trên {server_name}",
                path.as_deref().unwrap_or("")
            )
        }
        "pm2_action" => {
            let act = args.get("action").and_then(|v| v.as_str()).unwrap_or("reload");
            let tgt = args.get("target").and_then(|v| v.as_str()).unwrap_or("all");
            format!("pm2 {act} {tgt} trên {server_name}")
        }
        _ => format!("{tool} trên {server_name}"),
    };

    McpApprovalRequest {
        id: Uuid::new_v4().to_string(),
        tool: tool.to_string(),
        server_id: server_id.to_string(),
        server_name: server_name.to_string(),
        summary,
        command,
        path,
        content_preview,
        created_at: Utc::now().timestamp(),
    }
}

fn summarize_tool_result(tool: &str, args: &Value, text: &str) -> (String, Option<String>) {
    let parsed: Option<Value> = serde_json::from_str(text).ok();
    let mut backup_id: Option<String> = None;

    let summary = match tool {
        "list_servers" => {
            let count = parsed.as_ref().and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
            format!("{count} VPS")
        }
        "connect_server" => {
            let ms = parsed.as_ref().and_then(|v| v["latencyMs"].as_u64()).unwrap_or(0);
            let os = parsed.as_ref().and_then(|v| v["osInfo"].as_str()).unwrap_or("");
            if os.is_empty() {
                format!("Connected ({ms}ms)")
            } else {
                format!("{os} · {ms}ms")
            }
        }
        "get_metrics" | "vps_get_metrics" => {
            if let Some(ref v) = parsed {
                let cpu = v["cpuPct"].as_f64().unwrap_or(0.0);
                let mem_u = v["memUsedMb"].as_f64().unwrap_or(0.0);
                let mem_t = v["memTotalMb"].as_f64().unwrap_or(1.0).max(1.0);
                let mem_pct = (mem_u / mem_t) * 100.0;
                format!("CPU {cpu:.1}% · RAM {mem_pct:.0}%")
            } else {
                "Metrics OK".into()
            }
        }
        "docker_overview" | "vps_docker_overview" => {
            if let Some(ref v) = parsed {
                if !v["installed"].as_bool().unwrap_or(false) {
                    "Docker chưa cài".into()
                } else {
                    let n = v["containers"].as_array().map(|a| a.len()).unwrap_or(0);
                    format!("{n} containers")
                }
            } else {
                "Docker OK".into()
            }
        }
        "pm2_list" => {
            if let Some(ref v) = parsed {
                if !v["installed"].as_bool().unwrap_or(false) {
                    "PM2 chưa cài".into()
                } else {
                    let n = v["processes"].as_array().map(|a| a.len()).unwrap_or(0);
                    format!("{n} PM2 process")
                }
            } else {
                "PM2 OK".into()
            }
        }
        "cf_tunnel_status" | "vps_cf_tunnel_status" => {
            if let Some(ref v) = parsed {
                if !v["installed"].as_bool().unwrap_or(false) {
                    "cloudflared chưa cài".into()
                } else {
                    let st = v["serviceState"].as_str().unwrap_or("unknown");
                    let mode = v["mode"].as_str().unwrap_or("");
                    format!("cloudflared {st} ({mode})")
                }
            } else {
                "Cloudflare OK".into()
            }
        }
        "list_ports" | "vps_list_ports" => {
            let n = parsed.as_ref().and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
            format!("{n} cổng đang mở")
        }
        "list_services" => {
            let n = parsed.as_ref().and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
            format!("{n} dịch vụ")
        }
        "sftp_list_dir" | "vps_list_dir" => {
            let p = args.get("path").and_then(|v| v.as_str()).unwrap_or("/");
            let n = parsed.as_ref().and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
            format!("{p} ({n} mục)")
        }
        "sftp_read_file" | "vps_read_file" => {
            let p = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            format!("{p} ({} B)", text.len())
        }
        "sftp_write_file" => {
            backup_id = parsed
                .as_ref()
                .and_then(|v| v["backupId"].as_str())
                .map(str::to_string);
            let p = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            if backup_id.is_some() {
                format!("Ghi {p} (có bản sao lưu)")
            } else {
                format!("Ghi {p}")
            }
        }
        "exec_command" | "vps_exec_command" => {
            let cmd = args.get("command").and_then(|v| v.as_str()).unwrap_or("");
            cmd.chars().take(80).collect()
        }
        _ => {
            let lines = text.lines().count();
            format!("OK ({lines} dòng)")
        }
    };

    (summary, backup_id)
}

#[allow(clippy::too_many_arguments)]
fn record_call(
    inner: &Arc<Mutex<InnerState>>,
    db: &Database,
    tool: &str,
    server_id: Option<&str>,
    server_name: Option<&str>,
    ok: bool,
    summary: &str,
    args_preview: &str,
    output_raw: &str,
    backup_id: Option<String>,
) {
    let handle_opt = if let Ok(mut g) = inner.lock() {
        g.recent_calls.insert(
            0,
            McpServerCallLog {
                id: Uuid::new_v4().to_string(),
                ts: Utc::now().timestamp(),
                tool: tool.to_string(),
                server_id: server_id.map(str::to_string),
                server_name: server_name.map(str::to_string),
                ok,
                summary: summary.chars().take(120).collect(),
                args_preview: args_preview.chars().take(400).collect(),
                output_preview: output_raw.chars().take(4000).collect(),
                backup_id,
            },
        );
        g.recent_calls.truncate(40);
        g.app_handle.clone()
    } else {
        None
    };

    if let Some(handle) = handle_opt {
        let _ = handle.emit("mcp:updated", ());
    }

    db.log_audit(
        server_id,
        &format!("mcp_server.{tool}"),
        server_name.or(server_id).unwrap_or("local"),
        if ok { "ok" } else { "error" },
        &summary.chars().take(180).collect::<String>(),
    );
}

async fn resolve_server_meta(
    args: &Value,
    db: &Database,
    ssh_pool: &SshPool,
) -> AppResult<(String, String)> {
    let raw = args
        .get("serverId")
        .or_else(|| args.get("serverName"))
        .or_else(|| args.get("server"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::InvalidInput("Missing required parameter 'serverId'".into()))?;

    let conn_map = ssh_pool.connected_summary().await;
    let list = db.list_servers(&conn_map)?;
    if let Some(exact_id) = list.iter().find(|s| s.id == raw) {
        return Ok((exact_id.id.clone(), exact_id.name.clone()));
    }
    if let Some(by_name) = list.iter().find(|s| s.name.eq_ignore_ascii_case(raw)) {
        return Ok((by_name.id.clone(), by_name.name.clone()));
    }
    Err(AppError::NotFound(format!(
        "Server '{raw}' not found. Call list_servers first."
    )))
}

async fn resolve_server_id(args: &Value, db: &Database, ssh_pool: &SshPool) -> AppResult<String> {
    resolve_server_meta(args, db, ssh_pool).await.map(|(id, _)| id)
}

pub async fn execute_hostdeck_tool(
    tool_name: &str,
    args: &Value,
    allow_exec: bool,
    db: &Database,
    ssh_pool: &SshPool,
    monitor: &MonitorCache,
) -> AppResult<String> {
    execute_hostdeck_tool_with_vault(tool_name, args, allow_exec, None, db, ssh_pool, monitor).await
}

pub async fn execute_hostdeck_tool_with_vault(
    tool_name: &str,
    args: &Value,
    allow_exec: bool,
    master_key: Option<&[u8; 32]>,
    db: &Database,
    ssh_pool: &SshPool,
    monitor: &MonitorCache,
) -> AppResult<String> {
    let req_str = |key: &str| -> AppResult<String> {
        args.get(key)
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::InvalidInput(format!("Missing required parameter '{key}'")))
    };

    match tool_name {
        "list_servers" => {
            let conn_map = ssh_pool.connected_summary().await;
            let list = db.list_servers(&conn_map)?;
            let safe: Vec<Value> = list
                .into_iter()
                .map(|s| {
                    json!({
                        "id": s.id,
                        "name": s.name,
                        "groupName": s.group_name,
                        "osInfo": s.os_info,
                        "connected": s.connected,
                        "latencyMs": s.latency_ms,
                        "port": s.port,
                    })
                })
                .collect();
            Ok(serde_json::to_string_pretty(&safe).unwrap_or_else(|_| "[]".into()))
        }
        "connect_server" => {
            let key = master_key.ok_or(AppError::VaultLocked)?;
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let res = ssh_pool.connect_or_test(db, key, &sid, false, true).await?;
            if res.host_key_status == "unknown" || res.host_key_status == "mismatch" {
                return Err(AppError::HostKeyUntrusted(format!(
                    "Host key verification required ({}). Connect once inside Hostdeck UI to verify fingerprint {}.",
                    res.host_key_status, res.fingerprint
                )));
            }
            if !res.ok {
                return Err(AppError::Ssh(res.message));
            }
            Ok(json!({
                "connected": true,
                "serverId": sid,
                "latencyMs": res.latency_ms,
                "osInfo": res.os_info,
                "message": res.message
            })
            .to_string())
        }
        "get_metrics" | "vps_get_metrics" => {
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let out = ssh_pool.exec_command(&sid, METRICS_BATCH_COMMAND, 15).await?;
            let m = monitor.parse_and_update(&sid, &out.stdout);
            Ok(serde_json::to_string_pretty(&m).unwrap_or_default())
        }
        "read_logs" | "vps_read_logs" => {
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let unit = args.get("unit").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty());
            let lines = args.get("lines").and_then(|v| v.as_u64()).unwrap_or(60).clamp(10, 200) as u32;
            if let Some(u) = unit {
                let res = systemd::query_journal_logs(ssh_pool, &sid, Some(u), lines, None, None).await?;
                Ok(res.lines.join("\n"))
            } else {
                let out = crate::modules::ai_ops::gather_vps_error_context(ssh_pool, &sid).await?;
                Ok(out)
            }
        }
        "list_services" => {
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let filter = args
                .get("filter")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty());
            let mut services = systemd::list_services(ssh_pool, &sid).await?;
            if let Some(ref f) = filter {
                services.retain(|s| {
                    s.unit.to_ascii_lowercase().contains(f)
                        || s.description.to_ascii_lowercase().contains(f)
                        || s.active_state.to_ascii_lowercase().contains(f)
                });
            }
            services.truncate(120);
            Ok(serde_json::to_string_pretty(&services).unwrap_or_else(|_| "[]".into()))
        }
        "pm2_list" => {
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let ov = pm2::get_overview(ssh_pool, &sid).await?;
            Ok(serde_json::to_string_pretty(&ov).unwrap_or_default())
        }
        "pm2_logs" => {
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let target = req_str("target")?;
            let lines = args.get("lines").and_then(|v| v.as_u64()).unwrap_or(80).clamp(10, 500) as u32;
            let logs = pm2::get_logs(ssh_pool, &sid, &target, lines).await?;
            Ok(logs.chars().take(24_000).collect())
        }
        "pm2_action" => {
            if !allow_exec {
                return Err(AppError::InvalidInput(
                    "pm2_action is disabled while Hostdeck MCP Server is in Read-Only mode.".into(),
                ));
            }
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let target = req_str("target")?;
            let action = req_str("action")?;
            pm2::control_process(ssh_pool, &sid, &target, &action).await
        }
        "docker_overview" | "vps_docker_overview" => {
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let ov = docker::get_overview(ssh_pool, &sid).await?;
            Ok(serde_json::to_string_pretty(&ov).unwrap_or_default())
        }
        "docker_logs" => {
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let container = req_str("container")?;
            let tail = args.get("tail").and_then(|v| v.as_u64()).unwrap_or(100).clamp(10, 500) as u32;
            let logs = docker::container_logs(ssh_pool, &sid, &container, tail).await?;
            Ok(logs.chars().take(24_000).collect())
        }
        "cf_tunnel_status" | "vps_cf_tunnel_status" => {
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let ov = cloudflare::get_overview(ssh_pool, &sid).await?;
            Ok(serde_json::to_string_pretty(&ov).unwrap_or_default())
        }
        "list_ports" | "vps_list_ports" => {
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let ports = network::list_listening_ports(ssh_pool, &sid).await?;
            Ok(serde_json::to_string_pretty(&ports).unwrap_or_default())
        }
        "sftp_list_dir" | "vps_list_dir" => {
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("/");
            let entries = sftp::list_dir(ssh_pool, &sid, path).await?;
            Ok(serde_json::to_string_pretty(&entries).unwrap_or_default())
        }
        "sftp_read_file" | "vps_read_file" => {
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let path = req_str("path")?;
            let content = sftp::read_text_file(ssh_pool, &sid, &path).await?;
            Ok(content.chars().take(24_000).collect())
        }
        "db_query_readonly" => {
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let engine = req_str("engine")?;
            let query = req_str("query")?;
            let spec = database::DbConnSpec {
                engine,
                host: args.get("host").and_then(|v| v.as_str()).unwrap_or("127.0.0.1").to_string(),
                port: args.get("port").and_then(|v| v.as_u64()).unwrap_or(0) as u16,
                username: args.get("username").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                password: args.get("password").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                database: args.get("database").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                docker_container: args.get("dockerContainer").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            };
            let res = database::run_query(ssh_pool, &sid, &spec, &query, true).await?;
            Ok(serde_json::to_string_pretty(&res).unwrap_or_default())
        }
        "sftp_write_file" => {
            if !allow_exec {
                return Err(AppError::InvalidInput(
                    "sftp_write_file is disabled while Hostdeck MCP Server is in Read-Only mode.".into(),
                ));
            }
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let path = req_str("path")?;
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| AppError::InvalidInput("Missing required parameter 'content'".into()))?;
            let note = args
                .get("note")
                .and_then(|v| v.as_str())
                .unwrap_or("MCP write backup");
            let res = sftp::write_text_file_with_backup(ssh_pool, db, &sid, &path, content, note).await?;
            Ok(json!({
                "ok": true,
                "path": path,
                "backupId": res.backup_id,
                "bytes": content.len()
            })
            .to_string())
        }
        "exec_command" | "vps_exec_command" => {
            if !allow_exec {
                return Err(AppError::InvalidInput(
                    "exec_command is disabled while Hostdeck MCP Server is in Read-Only mode.".into(),
                ));
            }
            let sid = resolve_server_id(args, db, ssh_pool).await?;
            let cmd = req_str("command")?;
            check_command_guard(&cmd).map_err(AppError::InvalidInput)?;
            let out = ssh_pool.exec_command(&sid, &cmd, 30).await?;
            Ok(format!(
                "exit_code: {}\nSTDOUT:\n{}\nSTDERR:\n{}",
                out.exit_code,
                out.stdout.chars().take(16_000).collect::<String>(),
                out.stderr.chars().take(4_000).collect::<String>()
            ))
        }
        other => Err(AppError::InvalidInput(format!("Unknown Hostdeck MCP tool: {other}"))),
    }
}

async fn write_http(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &str,
) -> AppResult<()> {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Authorization, Content-Type, Mcp-Session-Id\r\nAccess-Control-Allow-Methods: POST, GET, DELETE, OPTIONS\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(resp.as_bytes()).await?;
    stream.flush().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_guard_blocks_destructive_commands_and_allows_safe_ops() {
        assert!(check_command_guard("rm -rf /").is_err());
        assert!(check_command_guard("sudo rm -fr /*").is_err());
        assert!(check_command_guard("mkfs.ext4 /dev/sda1").is_err());
        assert!(check_command_guard("dd if=/dev/zero of=/dev/sda bs=1M").is_err());
        assert!(check_command_guard("sudo shutdown -h now").is_err());
        assert!(check_command_guard(":(){ :|:& };:").is_err());

        assert!(check_command_guard("rm -rf /tmp/build-cache").is_ok());
        assert!(check_command_guard("systemctl restart cloudflared").is_ok());
        assert!(check_command_guard("pm2 reload app-web").is_ok());
    }

    #[tokio::test]
    async fn local_mcp_server_auth_tools_persistence_guard_and_approval() {
        let tmp_db = std::env::temp_dir().join(format!("hd_mcp_test_{}.db", uuid::Uuid::new_v4()));
        let db = Arc::new(Database::open(&tmp_db).unwrap());
        let key = [7u8; 32];
        let vault = Arc::new(VaultState::default());
        vault.set_key(key.into()).unwrap();
        let pool = Arc::new(SshPool::default());
        let mon = Arc::new(MonitorCache::default());

        // 1. Token persists identically across DB reads
        let cfg1 = db.get_or_init_mcp_local_config(&key).unwrap();
        let cfg2 = db.get_or_init_mcp_local_config(&key).unwrap();
        assert_eq!(cfg1.token, cfg2.token);
        assert!(cfg1.token.starts_with("hd_mcp_"));
        assert_eq!(cfg1.permission_mode, "read_only");

        let server = Arc::new(McpLocalServer::default());
        server.configure(&cfg1);
        let st = server
            .start(0, "read_only", db.clone(), vault.clone(), pool, mon)
            .await
            .unwrap();
        assert!(st.running);
        assert_eq!(st.exposed_tools.len(), 14);

        // 2. Self-test loopback verifies auth + tools/list
        let probe = server.self_test().await;
        assert!(probe.ok, "self_test failed: {}", probe.message);
        assert_eq!(probe.tool_count, 14);

        let client = reqwest::Client::new();
        // 3. Missing bearer -> 401
        let unauth = client
            .post(&st.endpoint)
            .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status().as_u16(), 401);

        // 4. Switch to `ask` mode -> exposes 17 tools (includes pm2_action, sftp_write_file, exec_command)
        let st_ask = server.set_permission_mode("ask");
        assert_eq!(st_ask.exposed_tools.len(), 17);

        // 5. Command Guard immediately blocks `rm -rf /` without even hanging on approval
        let guard_resp = client
            .post(&st.endpoint)
            .bearer_auth(&st.token)
            .json(&json!({
                "jsonrpc": "2.0",
                "id": 9,
                "method": "tools/call",
                "params": { "name": "exec_command", "arguments": { "serverId": "x", "command": "rm -rf /" } }
            }))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert_eq!(guard_resp["result"]["isError"], true);
        assert!(guard_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Command Guard"));

        // 6. Ask mode waits for user decision and cleanly rejects when user clicks Reject
        let srv_bg = Arc::clone(&server);
        tokio::spawn(async move {
            for _ in 0..30 {
                tokio::time::sleep(std::time::Duration::from_millis(30)).await;
                let pending = srv_bg.status().pending_approvals;
                if let Some(req) = pending.first() {
                    srv_bg.resolve_approval(&req.id, false);
                    break;
                }
            }
        });
        let rej_resp = client
            .post(&st.endpoint)
            .bearer_auth(&st.token)
            .json(&json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": { "name": "exec_command", "arguments": { "serverId": "x", "command": "uptime" } }
            }))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert_eq!(rej_resp["result"]["isError"], true);
        assert!(rej_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("User rejected"));

        // 7. Call list_servers -> summary is clean ("0 VPS", not "[")
        let call = client
            .post(&st.endpoint)
            .bearer_auth(&st.token)
            .json(&json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "list_servers", "arguments": {} }
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(call.status().as_u16(), 200);
        assert_eq!(server.status().recent_calls[0].summary, "0 VPS");

        server.stop();
        drop(db);
        let _ = std::fs::remove_file(&tmp_db);
    }
}
