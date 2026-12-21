use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub initialized: bool,
    pub unlocked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerRecord {
    pub id: String,
    pub name: String,
    pub group_name: String,
    pub tags: Vec<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: String,
    pub ssh_key_id: Option<String>,
    pub jump_server_id: Option<String>,
    #[serde(default)]
    pub cloudflare_tunnel: bool,
    pub cloudflared_path: Option<String>,
    pub host_key_fingerprint: Option<String>,
    pub os_info: Option<String>,
    pub notes: String,
    pub has_password: bool,
    pub has_private_key: bool,
    pub has_passphrase: bool,
    pub connected: bool,
    pub latency_ms: Option<u64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertServerInput {
    pub id: Option<String>,
    pub name: String,
    pub group_name: String,
    pub tags: Vec<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: String,
    pub password: Option<String>,
    pub private_key: Option<String>,
    pub passphrase: Option<String>,
    pub ssh_key_id: Option<String>,
    pub jump_server_id: Option<String>,
    #[serde(default)]
    pub cloudflare_tunnel: bool,
    pub cloudflared_path: Option<String>,
    pub notes: String,
}

/// Internal server row including encrypted secrets
#[derive(Debug, Clone)]
pub struct StoredServerSecrets {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: String,
    pub ssh_key_id: Option<String>,
    pub jump_server_id: Option<String>,
    pub cloudflare_tunnel: bool,
    pub cloudflared_path: Option<String>,
    pub host_key_fingerprint: Option<String>,
    pub secret_ct: Option<String>,
    pub secret_nonce: Option<String>,
    pub passphrase_ct: Option<String>,
    pub passphrase_nonce: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshKeyRecord {
    pub id: String,
    pub name: String,
    pub key_type: String,
    pub public_key: String,
    pub fingerprint: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub os_info: String,
    pub fingerprint: String,
    pub host_key_status: String,
    pub previous_fingerprint: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskPartition {
    pub filesystem: String,
    pub mount_point: String,
    pub used_bytes: u64,
    pub total_bytes: u64,
    pub avail_bytes: u64,
    pub used_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetInterfaceStat {
    pub name: String,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub rx_bps: f64,
    pub tx_bps: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessItem {
    pub pid: u32,
    pub ppid: u32,
    pub user: String,
    pub cpu_pct: f64,
    pub mem_pct: f64,
    pub state: String,
    pub command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerMetrics {
    pub server_id: String,
    pub timestamp: i64,
    pub hostname: String,
    pub os_pretty: String,
    pub kernel: String,
    pub arch: String,
    pub uptime_secs: f64,
    pub cpu_pct: f64,
    pub cpu_per_core: Vec<f64>,
    pub cpu_cores: usize,
    pub load1: f64,
    pub load5: f64,
    pub load15: f64,
    pub mem_used_mb: f64,
    pub mem_total_mb: f64,
    pub mem_cached_mb: f64,
    pub mem_available_mb: f64,
    pub swap_used_mb: f64,
    pub swap_total_mb: f64,
    pub disks: Vec<DiskPartition>,
    pub net_interfaces: Vec<NetInterfaceStat>,
    pub total_rx_bps: f64,
    pub total_tx_bps: f64,
    pub processes: Vec<ProcessItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricHistoryPoint {
    pub ts: i64,
    pub cpu_pct: f64,
    pub mem_used_mb: f64,
    pub mem_total_mb: f64,
    pub disk_used_gb: f64,
    pub disk_total_gb: f64,
    pub net_rx_bps: f64,
    pub net_tx_bps: f64,
    pub load1: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecCommandOutput {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub permissions: String,
    pub mode_octal: String,
    pub uid: u32,
    pub gid: u32,
    pub modified_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteFileResult {
    pub backup_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigBackupRecord {
    pub id: String,
    pub server_id: String,
    pub remote_path: String,
    pub content: String,
    pub sha256: String,
    pub note: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetRecord {
    pub id: String,
    pub name: String,
    pub category: String,
    pub command: String,
    pub description: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertSnippetInput {
    pub id: Option<String>,
    pub name: String,
    pub category: String,
    pub command: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditLogRecord {
    pub id: String,
    pub server_id: Option<String>,
    pub action: String,
    pub target: String,
    pub status: String,
    pub detail: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoVpsStatus {
    pub running: bool,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub server_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalDataEvent {
    pub session_id: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalClosedEvent {
    pub session_id: String,
    pub reason: String,
}
