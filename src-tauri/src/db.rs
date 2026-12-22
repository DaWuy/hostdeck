use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::models::{
    AuditLogRecord, ConfigBackupRecord, MetricHistoryPoint, ServerMetrics, ServerRecord,
    SnippetRecord, SshKeyRecord, StoredServerSecrets, UpsertServerInput, UpsertSnippetInput,
};
use crate::modules::ai_ops::{AiSettings, SaveAiSettingsInput};
use crate::modules::alerts::{
    AlertChannel, AlertEvent, AlertRule, DecryptedChannelSecret, UpsertAlertChannelInput,
    UpsertAlertRuleInput,
};
use crate::modules::backup::{BackupJob, BackupRunRecord, UpsertBackupJobInput};
use crate::modules::database::{DbConnectionProfile, UpsertDbConnectionInput};
use crate::modules::mcp_client::{DecryptedMcpServer, McpServerRecord, UpsertMcpServerInput};
use crate::modules::mcp_server::{generate_mcp_token, McpLocalConfig};
use crate::modules::ops::{
    DeployProjectRecord, McpAutoApproveRule, UptimeCheckResult, UptimeMonitorRecord,
    UpsertDeployProjectInput, UpsertUptimeMonitorInput,
};
use crate::modules::vault_ops::{
    AppSettings, PortableAiSettings, PortableAlertChannel, PortableServer, PortableSshKey,
    PortableVaultPayload, StorageStats, VaultImportSummary,
};
use crate::vault::{decrypt_string, encrypt_string, sha256_hex};

const CONFIG_BACKUP_SELECT: &str =
    "SELECT id, server_id, remote_path, content, note, created_at, content_nonce FROM config_backups";

/// Maps a `CONFIG_BACKUP_SELECT` row; `content` is still ciphertext when a nonce comes with it.
fn read_config_backup_row(
    r: &rusqlite::Row<'_>,
) -> rusqlite::Result<(ConfigBackupRecord, Option<String>)> {
    let record = ConfigBackupRecord {
        id: r.get(0)?,
        server_id: r.get(1)?,
        remote_path: r.get(2)?,
        content: r.get(3)?,
        sha256: String::new(),
        note: r.get(4)?,
        created_at: r.get(5)?,
    };
    Ok((record, r.get(6)?))
}

fn open_config_backup(
    master_key: &[u8; 32],
    mut record: ConfigBackupRecord,
    nonce: Option<String>,
) -> AppResult<ConfigBackupRecord> {
    if let Some(nonce) = nonce {
        record.content = decrypt_string(master_key, &record.content, &nonce)?;
    }
    record.sha256 = sha256_hex(&record.content);
    Ok(record)
}

/// Moves one encrypted column to a new key. Rows the old key cannot open are left untouched:
/// versions up to 1.2.1 skipped some tables on password change, and those rows must not block
/// every later change.
fn reencrypt_column(
    tx: &rusqlite::Transaction<'_>,
    old_key: &[u8; 32],
    new_key: &[u8; 32],
    table: &str,
    ct_col: &str,
    nonce_col: &str,
) -> AppResult<()> {
    let rows: Vec<(i64, String, String)> = tx
        .prepare(&format!(
            "SELECT rowid, {ct_col}, {nonce_col} FROM {table}
             WHERE {nonce_col} IS NOT NULL AND {nonce_col} <> ''"
        ))?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<Result<_, _>>()?;
    for (rowid, ct, nonce) in rows {
        if let Ok(plain) = decrypt_string(old_key, &ct, &nonce) {
            let (new_ct, new_nonce) = encrypt_string(new_key, &plain)?;
            tx.execute(
                &format!("UPDATE {table} SET {ct_col} = ?1, {nonce_col} = ?2 WHERE rowid = ?3"),
                params![new_ct, new_nonce, rowid],
            )?;
        }
    }
    Ok(())
}

pub struct Database {
    conn: Mutex<Connection>,
    path: PathBuf,
}

impl Database {
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE IF NOT EXISTS vault_meta (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                kdf_salt TEXT NOT NULL,
                verifier_ct TEXT NOT NULL,
                verifier_nonce TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ssh_keys (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                key_type TEXT NOT NULL,
                public_key TEXT NOT NULL,
                priv_ct TEXT NOT NULL,
                priv_nonce TEXT NOT NULL,
                passphrase_ct TEXT,
                passphrase_nonce TEXT,
                fingerprint TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS servers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                group_name TEXT NOT NULL DEFAULT 'Default',
                tags_json TEXT NOT NULL DEFAULT '[]',
                host TEXT NOT NULL,
                port INTEGER NOT NULL DEFAULT 22,
                username TEXT NOT NULL DEFAULT 'root',
                auth_type TEXT NOT NULL DEFAULT 'password',
                secret_ct TEXT,
                secret_nonce TEXT,
                passphrase_ct TEXT,
                passphrase_nonce TEXT,
                ssh_key_id TEXT,
                jump_server_id TEXT,
                host_key_fp TEXT,
                os_info TEXT,
                notes TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS metric_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                server_id TEXT NOT NULL,
                ts INTEGER NOT NULL,
                cpu_pct REAL NOT NULL,
                mem_used_mb REAL NOT NULL,
                mem_total_mb REAL NOT NULL,
                disk_used_gb REAL NOT NULL,
                disk_total_gb REAL NOT NULL,
                net_rx_bps REAL NOT NULL,
                net_tx_bps REAL NOT NULL,
                load1 REAL NOT NULL,
                FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_metric_server_ts ON metric_history(server_id, ts DESC);

            CREATE TABLE IF NOT EXISTS config_backups (
                id TEXT PRIMARY KEY,
                server_id TEXT NOT NULL,
                remote_path TEXT NOT NULL,
                content TEXT NOT NULL,
                sha256 TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_backup_server_path ON config_backups(server_id, remote_path, created_at DESC);

            CREATE TABLE IF NOT EXISTS snippets (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                category TEXT NOT NULL,
                command TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                id TEXT PRIMARY KEY,
                server_id TEXT,
                action TEXT NOT NULL,
                target TEXT NOT NULL,
                status TEXT NOT NULL,
                detail TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(created_at DESC);

            CREATE TABLE IF NOT EXISTS backup_jobs (
                id TEXT PRIMARY KEY,
                server_id TEXT NOT NULL,
                name TEXT NOT NULL,
                kind TEXT NOT NULL,
                source_target TEXT NOT NULL,
                docker_container TEXT NOT NULL DEFAULT '',
                db_user TEXT NOT NULL DEFAULT '',
                dest_dir TEXT NOT NULL DEFAULT '/var/backups/nodepilot',
                rclone_remote TEXT NOT NULL DEFAULT '',
                keep_last INTEGER NOT NULL DEFAULT 7,
                created_at INTEGER NOT NULL,
                FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS backup_runs (
                id TEXT PRIMARY KEY,
                job_id TEXT NOT NULL,
                server_id TEXT NOT NULL,
                job_name TEXT NOT NULL,
                kind TEXT NOT NULL,
                archive_path TEXT NOT NULL,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                output_log TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_backup_runs_server ON backup_runs(server_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS alert_channels (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                kind TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                target_preview TEXT NOT NULL DEFAULT '',
                config_ct TEXT NOT NULL,
                config_nonce TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS alert_rules (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                server_id TEXT NOT NULL DEFAULT '*',
                metric TEXT NOT NULL,
                threshold REAL NOT NULL,
                cooldown_mins INTEGER NOT NULL DEFAULT 15,
                enabled INTEGER NOT NULL DEFAULT 1,
                last_triggered_at INTEGER,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS alert_events (
                id TEXT PRIMARY KEY,
                rule_id TEXT NOT NULL,
                rule_name TEXT NOT NULL,
                server_id TEXT NOT NULL,
                server_name TEXT NOT NULL,
                metric TEXT NOT NULL,
                observed_value REAL NOT NULL,
                threshold REAL NOT NULL,
                severity TEXT NOT NULL,
                message TEXT NOT NULL,
                delivered_channels INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_alert_events_ts ON alert_events(created_at DESC);

            CREATE TABLE IF NOT EXISTS ai_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                provider TEXT NOT NULL DEFAULT 'offline',
                endpoint_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:11434',
                model TEXT NOT NULL DEFAULT 'llama3.2',
                api_key_ct TEXT,
                api_key_nonce TEXT
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                auto_lock_mins INTEGER NOT NULL DEFAULT 15,
                default_monitor_interval_secs INTEGER NOT NULL DEFAULT 3,
                terminal_font_size INTEGER NOT NULL DEFAULT 13,
                default_ssh_timeout_secs INTEGER NOT NULL DEFAULT 15,
                confirm_dangerous_commands INTEGER NOT NULL DEFAULT 1
            );

            CREATE TABLE IF NOT EXISTS mcp_servers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                transport TEXT NOT NULL DEFAULT 'stdio',
                command TEXT NOT NULL DEFAULT '',
                args_json TEXT NOT NULL DEFAULT '[]',
                url TEXT NOT NULL DEFAULT '',
                secret_keys_json TEXT NOT NULL DEFAULT '[]',
                secrets_ct TEXT,
                secrets_nonce TEXT,
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS mcp_local_config (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                port INTEGER NOT NULL DEFAULT 39281,
                allow_exec INTEGER NOT NULL DEFAULT 0,
                auto_start INTEGER NOT NULL DEFAULT 1,
                token_ct TEXT NOT NULL,
                token_nonce TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS deploy_projects (
                id TEXT PRIMARY KEY,
                server_id TEXT NOT NULL,
                name TEXT NOT NULL,
                repo_dir TEXT NOT NULL,
                branch TEXT NOT NULL DEFAULT 'main',
                build_cmd TEXT NOT NULL DEFAULT '',
                last_commit TEXT NOT NULL DEFAULT '',
                last_status TEXT NOT NULL DEFAULT '',
                last_deployed_at INTEGER,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS uptime_monitors (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                url TEXT NOT NULL,
                expected_status INTEGER NOT NULL DEFAULT 200,
                interval_secs INTEGER NOT NULL DEFAULT 60,
                enabled INTEGER NOT NULL DEFAULT 1,
                last_status INTEGER,
                last_latency_ms INTEGER,
                ssl_days_left INTEGER,
                last_ok INTEGER,
                last_error TEXT NOT NULL DEFAULT '',
                last_checked_at INTEGER,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS server_notes (
                server_id TEXT PRIMARY KEY,
                content_ct TEXT NOT NULL,
                content_nonce TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS mcp_auto_approve_rules (
                id TEXT PRIMARY KEY,
                tool_name TEXT NOT NULL,
                pattern TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS db_connections (
                id TEXT PRIMARY KEY,
                server_id TEXT NOT NULL,
                name TEXT NOT NULL,
                engine TEXT NOT NULL,
                host TEXT NOT NULL DEFAULT '127.0.0.1',
                port INTEGER NOT NULL DEFAULT 3306,
                username TEXT NOT NULL DEFAULT '',
                password_ct TEXT NOT NULL DEFAULT '',
                password_nonce TEXT NOT NULL DEFAULT '',
                database_name TEXT NOT NULL DEFAULT '',
                docker_container TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                FOREIGN KEY(server_id) REFERENCES servers(id) ON DELETE CASCADE
            );
            ",
        )?;
        let _ = conn.execute(
            "ALTER TABLE app_settings ADD COLUMN minimize_to_tray INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let settings_columns: Vec<String> = conn.prepare("PRAGMA table_info(app_settings)")?
            .query_map([], |row| row.get(1))?.collect::<Result<_, _>>()?;
        if !settings_columns.iter().any(|name| name == "auto_connect_on_unlock") {
            conn.execute("ALTER TABLE app_settings ADD COLUMN auto_connect_on_unlock INTEGER NOT NULL DEFAULT 0", [])?;
        }
        let _ = conn.execute(
            "ALTER TABLE backup_jobs ADD COLUMN local_dir TEXT NOT NULL DEFAULT ''",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE backup_runs ADD COLUMN local_path TEXT NOT NULL DEFAULT ''",
            [],
        );

        // NULL nonce marks a snapshot written before backups were encrypted.
        let backup_columns: Vec<String> = conn
            .prepare("PRAGMA table_info(config_backups)")?
            .query_map([], |row| row.get(1))?
            .collect::<Result<_, _>>()?;
        if !backup_columns.iter().any(|name| name == "content_nonce") {
            conn.execute("ALTER TABLE config_backups ADD COLUMN content_nonce TEXT", [])?;
        }

        // Existing vaults default to direct SSH. Only add missing columns.
        let columns: Vec<String> = conn.prepare("PRAGMA table_info(servers)")?
            .query_map([], |row| row.get(1))?
            .collect::<Result<_, _>>()?;
        if !columns.iter().any(|name| name == "cloudflare_tunnel") {
            conn.execute("ALTER TABLE servers ADD COLUMN cloudflare_tunnel INTEGER NOT NULL DEFAULT 0", [])?;
        }
        if !columns.iter().any(|name| name == "cloudflared_path") {
            conn.execute("ALTER TABLE servers ADD COLUMN cloudflared_path TEXT", [])?;
        }

        let db = Self {
            conn: Mutex::new(conn),
            path: path.to_path_buf(),
        };
        db.seed_default_snippets()?;
        Ok(db)
    }

    fn seed_default_snippets(&self) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM snippets", [], |r| r.get(0))?;
        if count > 0 {
            return Ok(());
        }
        let now = Utc::now().timestamp();
        let defaults = [
            (
                "System Overview",
                "Diagnostics",
                "uname -a && uptime && free -h && df -hT",
                "Quick OS, uptime, memory, and disk usage summary",
            ),
            (
                "Listening Ports",
                "Network",
                "ss -tulpn || netstat -tulpn",
                "List all listening TCP/UDP ports and owning processes",
            ),
            (
                "Failed Systemd Units",
                "Systemd",
                "systemctl --failed --no-pager",
                "Inspect failed systemd services",
            ),
            (
                "Top Disk Directories",
                "Storage",
                "du -xh --max-depth=1 /var | sort -hr | head -n 15",
                "Find largest subdirectories inside /var",
            ),
            (
                "Recent Auth Log",
                "Security",
                "tail -n 40 /var/log/auth.log 2>/dev/null || journalctl -u ssh -n 40 --no-pager",
                "View recent SSH login attempts and auth events",
            ),
            (
                "Docker Running Containers",
                "Docker",
                "docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'",
                "Compact table of running Docker containers",
            ),
            (
                "Nginx Test & Reload",
                "Web",
                "nginx -t && systemctl reload nginx",
                "Validate Nginx syntax before reloading gracefully",
            ),
        ];
        for (name, category, cmd, desc) in defaults {
            conn.execute(
                "INSERT INTO snippets (id, name, category, command, description, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![Uuid::new_v4().to_string(), name, category, cmd, desc, now],
            )?;
        }
        Ok(())
    }

    // --- Vault Meta ---

    pub fn get_vault_meta(&self) -> AppResult<Option<(String, String, String)>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let res = conn
            .query_row(
                "SELECT kdf_salt, verifier_ct, verifier_nonce FROM vault_meta WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        Ok(res)
    }

    pub fn init_vault_meta(&self, salt: &str, verifier_ct: &str, verifier_nonce: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let now = Utc::now().timestamp();
        conn.execute(
            "INSERT INTO vault_meta (id, kdf_salt, verifier_ct, verifier_nonce, created_at) VALUES (1, ?1, ?2, ?3, ?4)",
            params![salt, verifier_ct, verifier_nonce, now],
        )?;
        Ok(())
    }

    // --- Servers ---

    pub fn list_servers(
        &self,
        connected_ids: &HashMap<String, Option<u64>>,
    ) -> AppResult<Vec<ServerRecord>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, group_name, tags_json, host, port, username, auth_type,
                    ssh_key_id, jump_server_id, host_key_fp, os_info, notes,
                    secret_ct IS NOT NULL, passphrase_ct IS NOT NULL, created_at, updated_at, cloudflare_tunnel, cloudflared_path
             FROM servers ORDER BY group_name ASC, name ASC",
        )?;

        let rows = stmt.query_map([], |row| {
            let id: String = row.get(0)?;
            let tags_json: String = row.get(3)?;
            let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
            let auth_type: String = row.get(7)?;
            let has_secret: bool = row.get(13)?;
            let has_passphrase: bool = row.get(14)?;
            let connected = connected_ids.contains_key(&id);
            let latency_ms = connected_ids.get(&id).copied().flatten();
            Ok(ServerRecord {
                id,
                name: row.get(1)?,
                group_name: row.get(2)?,
                tags,
                host: row.get(4)?,
                port: row.get::<_, u16>(5)?,
                username: row.get(6)?,
                has_password: auth_type == "password" && has_secret,
                has_private_key: auth_type == "key" && has_secret,
                has_passphrase,
                auth_type,
                ssh_key_id: row.get(8)?,
                jump_server_id: row.get(9)?,
                cloudflare_tunnel: row.get(17)?,
                cloudflared_path: row.get(18)?,
                host_key_fingerprint: row.get(10)?,
                os_info: row.get(11)?,
                notes: row.get(12)?,
                connected,
                latency_ms,
                created_at: row.get(15)?,
                updated_at: row.get(16)?,
            })
        })?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item?);
        }
        Ok(list)
    }

    pub fn upsert_server(&self, input: &UpsertServerInput, key: &[u8; 32]) -> AppResult<String> {
        if input.name.trim().is_empty() || input.host.trim().is_empty() || input.username.trim().is_empty() {
            return Err(AppError::InvalidInput(
                "Name, host, and username are required.".into(),
            ));
        }
        crate::ssh::cloudflare::validate_config(input.cloudflare_tunnel, &input.host, input.jump_server_id.as_deref())?;
        if input.cloudflare_tunnel {
            crate::ssh::cloudflare::validate_executable(input.cloudflared_path.as_deref())?;
        }
        let now = Utc::now().timestamp();
        let tags_json = serde_json::to_string(&input.tags).unwrap_or_else(|_| "[]".into());
        let group_name = if input.group_name.trim().is_empty() {
            "Default".to_string()
        } else {
            input.group_name.trim().to_string()
        };

        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;

        let existing: Option<(Option<String>, Option<String>, Option<String>, Option<String>)> =
            if let Some(ref id) = input.id {
                conn.query_row(
                    "SELECT secret_ct, secret_nonce, passphrase_ct, passphrase_nonce FROM servers WHERE id = ?1",
                    params![id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()?
            } else {
                None
            };

        let (mut secret_ct, mut secret_nonce, mut pass_ct, mut pass_nonce) =
            existing.unwrap_or((None, None, None, None));

        match input.auth_type.as_str() {
            "password" => {
                if let Some(ref pw) = input.password {
                    if !pw.is_empty() {
                        let (ct, nonce) = encrypt_string(key, pw)?;
                        secret_ct = Some(ct);
                        secret_nonce = Some(nonce);
                    }
                }
            }
            "key" => {
                if let Some(ref pk) = input.private_key {
                    if !pk.trim().is_empty() {
                        let (ct, nonce) = encrypt_string(key, pk.trim())?;
                        secret_ct = Some(ct);
                        secret_nonce = Some(nonce);
                        // A replacement key must not inherit the previous key's passphrase.
                        pass_ct = None;
                        pass_nonce = None;
                    }
                }
                if let Some(ref pp) = input.passphrase {
                    if !pp.is_empty() {
                        let (ct, nonce) = encrypt_string(key, pp)?;
                        pass_ct = Some(ct);
                        pass_nonce = Some(nonce);
                    }
                }
            }
            "saved_key" => {
                // Uses ssh_key_id from ssh_keys table
            }
            other => {
                return Err(AppError::InvalidInput(format!("Unsupported authType: {other}")));
            }
        }

        if let Some(ref id) = input.id {
            let changed = conn.execute(
                "UPDATE servers
                 SET name = ?1, group_name = ?2, tags_json = ?3, host = ?4, port = ?5,
                     username = ?6, auth_type = ?7, secret_ct = ?8, secret_nonce = ?9,
                     passphrase_ct = ?10, passphrase_nonce = ?11, ssh_key_id = ?12,
                     jump_server_id = ?13, notes = ?14, updated_at = ?15, cloudflare_tunnel = ?17, cloudflared_path = ?18
                 WHERE id = ?16",
                params![
                    input.name.trim(),
                    group_name,
                    tags_json,
                    input.host.trim(),
                    input.port,
                    input.username.trim(),
                    input.auth_type,
                    secret_ct,
                    secret_nonce,
                    pass_ct,
                    pass_nonce,
                    input.ssh_key_id,
                    input.jump_server_id,
                    input.notes,
                    now,
                    id,
                    input.cloudflare_tunnel,
                    input.cloudflared_path.as_deref().map(str::trim).filter(|p| !p.is_empty())
                ],
            )?;
            if changed == 0 {
                return Err(AppError::NotFound(format!("Server {id}")));
            }
            Ok(id.clone())
        } else {
            let id = Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO servers (
                    id, name, group_name, tags_json, host, port, username, auth_type,
                    secret_ct, secret_nonce, passphrase_ct, passphrase_nonce,
                    ssh_key_id, jump_server_id, notes, created_at, updated_at, cloudflare_tunnel, cloudflared_path
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
                params![
                    id,
                    input.name.trim(),
                    group_name,
                    tags_json,
                    input.host.trim(),
                    input.port,
                    input.username.trim(),
                    input.auth_type,
                    secret_ct,
                    secret_nonce,
                    pass_ct,
                    pass_nonce,
                    input.ssh_key_id,
                    input.jump_server_id,
                    input.notes,
                    now,
                    now,
                    input.cloudflare_tunnel,
                    input.cloudflared_path.as_deref().map(str::trim).filter(|p| !p.is_empty())
                ],
            )?;
            Ok(id)
        }
    }

    pub fn get_server_secrets(&self, server_id: &str) -> AppResult<StoredServerSecrets> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.query_row(
            "SELECT id, name, host, port, username, auth_type, ssh_key_id, jump_server_id,
                    host_key_fp, secret_ct, secret_nonce, passphrase_ct, passphrase_nonce, cloudflare_tunnel, cloudflared_path
             FROM servers WHERE id = ?1",
            params![server_id],
            |r| {
                Ok(StoredServerSecrets {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    host: r.get(2)?,
                    port: r.get(3)?,
                    username: r.get(4)?,
                    auth_type: r.get(5)?,
                    ssh_key_id: r.get(6)?,
                    jump_server_id: r.get(7)?,
                    cloudflare_tunnel: r.get(13)?,
                    cloudflared_path: r.get(14)?,
                    host_key_fingerprint: r.get(8)?,
                    secret_ct: r.get(9)?,
                    secret_nonce: r.get(10)?,
                    passphrase_ct: r.get(11)?,
                    passphrase_nonce: r.get(12)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Server {server_id}")))
    }

    pub fn update_server_host_meta(
        &self,
        server_id: &str,
        fingerprint: Option<&str>,
        os_info: Option<&str>,
    ) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let now = Utc::now().timestamp();
        if let Some(fp) = fingerprint {
            conn.execute(
                "UPDATE servers SET host_key_fp = ?1, updated_at = ?2 WHERE id = ?3",
                params![fp, now, server_id],
            )?;
        }
        if let Some(os) = os_info {
            if !os.trim().is_empty() {
                conn.execute(
                    "UPDATE servers SET os_info = ?1, updated_at = ?2 WHERE id = ?3",
                    params![os.trim(), now, server_id],
                )?;
            }
        }
        Ok(())
    }

    pub fn delete_server(&self, server_id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM servers WHERE id = ?1", params![server_id])?;
        Ok(())
    }

    // --- SSH Keys ---

    pub fn list_ssh_keys(&self) -> AppResult<Vec<SshKeyRecord>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, key_type, public_key, fingerprint, created_at
             FROM ssh_keys ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(SshKeyRecord {
                id: r.get(0)?,
                name: r.get(1)?,
                key_type: r.get(2)?,
                public_key: r.get(3)?,
                fingerprint: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    }

    pub fn insert_ssh_key(
        &self,
        name: &str,
        key_type: &str,
        public_key: &str,
        private_key_pem: &str,
        passphrase: Option<&str>,
        fingerprint: &str,
        master_key: &[u8; 32],
    ) -> AppResult<SshKeyRecord> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        let (priv_ct, priv_nonce) = encrypt_string(master_key, private_key_pem)?;
        let (pp_ct, pp_nonce) = if let Some(pp) = passphrase {
            if !pp.is_empty() {
                let (c, n) = encrypt_string(master_key, pp)?;
                (Some(c), Some(n))
            } else {
                (None, None)
            }
        } else {
            (None, None)
        };

        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO ssh_keys (id, name, key_type, public_key, priv_ct, priv_nonce, passphrase_ct, passphrase_nonce, fingerprint, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![id, name.trim(), key_type, public_key, priv_ct, priv_nonce, pp_ct, pp_nonce, fingerprint, now],
        )?;

        Ok(SshKeyRecord {
            id,
            name: name.trim().to_string(),
            key_type: key_type.to_string(),
            public_key: public_key.to_string(),
            fingerprint: fingerprint.to_string(),
            created_at: now,
        })
    }

    pub fn get_ssh_key_decrypted(
        &self,
        key_id: &str,
        master_key: &[u8; 32],
    ) -> AppResult<(String, Option<String>)> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let row: Option<(String, String, Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT priv_ct, priv_nonce, passphrase_ct, passphrase_nonce FROM ssh_keys WHERE id = ?1",
                params![key_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let (ct, nonce, pp_ct, pp_nonce) =
            row.ok_or_else(|| AppError::NotFound(format!("SSH key {key_id}")))?;
        let priv_key = decrypt_string(master_key, &ct, &nonce)?;
        let passphrase = match (pp_ct, pp_nonce) {
            (Some(c), Some(n)) => Some(decrypt_string(master_key, &c, &n)?),
            _ => None,
        };
        Ok((priv_key, passphrase))
    }

    pub fn delete_ssh_key(&self, key_id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM ssh_keys WHERE id = ?1", params![key_id])?;
        Ok(())
    }

    // --- Metric History ---

    pub fn save_metric_snapshot(&self, metrics: &ServerMetrics) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let (disk_used_gb, disk_total_gb) = metrics
            .disks
            .iter()
            .find(|d| d.mount_point == "/")
            .or_else(|| metrics.disks.first())
            .map(|d| {
                (
                    d.used_bytes as f64 / 1_073_741_824.0,
                    d.total_bytes as f64 / 1_073_741_824.0,
                )
            })
            .unwrap_or((0.0, 0.0));

        conn.execute(
            "INSERT INTO metric_history (server_id, ts, cpu_pct, mem_used_mb, mem_total_mb, disk_used_gb, disk_total_gb, net_rx_bps, net_tx_bps, load1)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                metrics.server_id,
                metrics.timestamp,
                metrics.cpu_pct,
                metrics.mem_used_mb,
                metrics.mem_total_mb,
                disk_used_gb,
                disk_total_gb,
                metrics.total_rx_bps,
                metrics.total_tx_bps,
                metrics.load1
            ],
        )?;

        // Keep at most 1,000 points per server in Phase 1
        conn.execute(
            "DELETE FROM metric_history
             WHERE server_id = ?1 AND id NOT IN (
                SELECT id FROM metric_history WHERE server_id = ?1 ORDER BY ts DESC LIMIT 1000
             )",
            params![metrics.server_id],
        )?;
        Ok(())
    }

    pub fn get_metric_history(
        &self,
        server_id: &str,
        limit: usize,
    ) -> AppResult<Vec<MetricHistoryPoint>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT ts, cpu_pct, mem_used_mb, mem_total_mb, disk_used_gb, disk_total_gb, net_rx_bps, net_tx_bps, load1
             FROM metric_history WHERE server_id = ?1 ORDER BY ts DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![server_id, limit as i64], |r| {
            Ok(MetricHistoryPoint {
                ts: r.get(0)?,
                cpu_pct: r.get(1)?,
                mem_used_mb: r.get(2)?,
                mem_total_mb: r.get(3)?,
                disk_used_gb: r.get(4)?,
                disk_total_gb: r.get(5)?,
                net_rx_bps: r.get(6)?,
                net_tx_bps: r.get(7)?,
                load1: r.get(8)?,
            })
        })?;
        let mut list = Vec::new();
        for item in rows {
            list.push(item?);
        }
        list.reverse();
        Ok(list)
    }

    // --- Config Time-Machine Backups ---

    /// Stores an encrypted snapshot; returns None when it equals the latest one for this file.
    pub fn save_config_backup(
        &self,
        master_key: &[u8; 32],
        server_id: &str,
        remote_path: &str,
        content: &str,
        note: &str,
    ) -> AppResult<Option<String>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let latest = conn
            .query_row(
                &format!(
                    "{CONFIG_BACKUP_SELECT} WHERE server_id = ?1 AND remote_path = ?2
                     ORDER BY created_at DESC, rowid DESC LIMIT 1"
                ),
                params![server_id, remote_path],
                read_config_backup_row,
            )
            .optional()?;
        if let Some((record, nonce)) = latest {
            if open_config_backup(master_key, record, nonce).is_ok_and(|r| r.content == content) {
                return Ok(None);
            }
        }

        let id = Uuid::new_v4().to_string();
        let (ct, nonce) = encrypt_string(master_key, content)?;
        // The sha256 column stays empty: a plain hash would leak which secret a file held.
        conn.execute(
            "INSERT INTO config_backups (id, server_id, remote_path, content, content_nonce, sha256, note, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7)",
            params![id, server_id, remote_path, ct, nonce, note, Utc::now().timestamp()],
        )?;
        Ok(Some(id))
    }

    pub fn list_config_backups(
        &self,
        master_key: &[u8; 32],
        server_id: &str,
        remote_path: Option<&str>,
    ) -> AppResult<Vec<ConfigBackupRecord>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let limit = if remote_path.is_some() { 30 } else { 50 };
        let mut stmt = conn.prepare(&format!(
            "{CONFIG_BACKUP_SELECT} WHERE server_id = ?1 AND (?2 IS NULL OR remote_path = ?2)
             ORDER BY created_at DESC, rowid DESC LIMIT ?3"
        ))?;
        let rows = stmt.query_map(params![server_id, remote_path, limit], read_config_backup_row)?;
        rows.map(|row| {
            let (record, nonce) = row?;
            open_config_backup(master_key, record, nonce)
        })
        .collect()
    }

    pub fn get_config_backup(
        &self,
        master_key: &[u8; 32],
        backup_id: &str,
    ) -> AppResult<ConfigBackupRecord> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let (record, nonce) = conn
            .query_row(
                &format!("{CONFIG_BACKUP_SELECT} WHERE id = ?1"),
                params![backup_id],
                read_config_backup_row,
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("Backup {backup_id}")))?;
        open_config_backup(master_key, record, nonce)
    }

    /// Encrypts snapshots left in plain text by older versions, then wipes the freed pages.
    pub fn encrypt_legacy_config_backups(&self, master_key: &[u8; 32]) -> AppResult<usize> {
        let mut conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let legacy: Vec<(String, String)> = conn
            .prepare("SELECT id, content FROM config_backups WHERE content_nonce IS NULL")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        if legacy.is_empty() {
            return Ok(0);
        }
        let tx = conn.transaction()?;
        for (id, content) in &legacy {
            let (ct, nonce) = encrypt_string(master_key, content)?;
            tx.execute(
                "UPDATE config_backups SET content = ?1, content_nonce = ?2, sha256 = '' WHERE id = ?3",
                params![ct, nonce, id],
            )?;
        }
        tx.commit()?;
        conn.execute_batch("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);")?;
        Ok(legacy.len())
    }

    // --- Snippets ---

    pub fn list_snippets(&self) -> AppResult<Vec<SnippetRecord>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, category, command, description, created_at
             FROM snippets ORDER BY category ASC, name ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(SnippetRecord {
                id: r.get(0)?,
                name: r.get(1)?,
                category: r.get(2)?,
                command: r.get(3)?,
                description: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    }

    pub fn upsert_snippet(&self, input: &UpsertSnippetInput) -> AppResult<SnippetRecord> {
        if input.name.trim().is_empty() || input.command.trim().is_empty() {
            return Err(AppError::InvalidInput(
                "Snippet name and command are required.".into(),
            ));
        }
        let now = Utc::now().timestamp();
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let category = if input.category.trim().is_empty() {
            "General".to_string()
        } else {
            input.category.trim().to_string()
        };

        if let Some(ref id) = input.id {
            conn.execute(
                "UPDATE snippets SET name = ?1, category = ?2, command = ?3, description = ?4 WHERE id = ?5",
                params![input.name.trim(), category, input.command, input.description, id],
            )?;
            Ok(SnippetRecord {
                id: id.clone(),
                name: input.name.trim().to_string(),
                category,
                command: input.command.clone(),
                description: input.description.clone(),
                created_at: now,
            })
        } else {
            let id = Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO snippets (id, name, category, command, description, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![id, input.name.trim(), category, input.command, input.description, now],
            )?;
            Ok(SnippetRecord {
                id,
                name: input.name.trim().to_string(),
                category,
                command: input.command.clone(),
                description: input.description.clone(),
                created_at: now,
            })
        }
    }

    pub fn delete_snippet(&self, snippet_id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM snippets WHERE id = ?1", params![snippet_id])?;
        Ok(())
    }

    // --- Audit Logs ---

    pub fn log_audit(
        &self,
        server_id: Option<&str>,
        action: &str,
        target: &str,
        status: &str,
        detail: &str,
    ) {
        if let Ok(conn) = self.conn.lock() {
            let _ = conn.execute(
                "INSERT INTO audit_logs (id, server_id, action, target, status, detail, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    Uuid::new_v4().to_string(),
                    server_id,
                    action,
                    target,
                    status,
                    detail,
                    Utc::now().timestamp()
                ],
            );
        }
    }

    pub fn list_audit_logs(&self, limit: usize) -> AppResult<Vec<AuditLogRecord>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, server_id, action, target, status, detail, created_at
             FROM audit_logs ORDER BY created_at DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |r| {
            Ok(AuditLogRecord {
                id: r.get(0)?,
                server_id: r.get(1)?,
                action: r.get(2)?,
                target: r.get(3)?,
                status: r.get(4)?,
                detail: r.get(5)?,
                created_at: r.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    }

    // --- Backup Jobs & Runs (Phase 3) ---

    pub fn get_server_name_by_id(&self, server_id: &str) -> Option<String> {
        let conn = self.conn.lock().ok()?;
        conn.query_row(
            "SELECT name FROM servers WHERE id = ?1",
            params![server_id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn list_backup_jobs(&self, server_id: &str) -> AppResult<Vec<BackupJob>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, server_id, name, kind, source_target, docker_container, db_user, dest_dir, local_dir, rclone_remote, keep_last, created_at
             FROM backup_jobs WHERE server_id = ?1 ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map(params![server_id], |r| {
            Ok(BackupJob {
                id: r.get(0)?,
                server_id: r.get(1)?,
                name: r.get(2)?,
                kind: r.get(3)?,
                source_target: r.get(4)?,
                docker_container: r.get(5)?,
                db_user: r.get(6)?,
                dest_dir: r.get(7)?,
                local_dir: r.get(8)?,
                rclone_remote: r.get(9)?,
                keep_last: r.get::<_, u32>(10)?,
                created_at: r.get(11)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    }

    pub fn get_backup_job(&self, job_id: &str) -> AppResult<BackupJob> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.query_row(
            "SELECT id, server_id, name, kind, source_target, docker_container, db_user, dest_dir, local_dir, rclone_remote, keep_last, created_at
             FROM backup_jobs WHERE id = ?1",
            params![job_id],
            |r| {
                Ok(BackupJob {
                    id: r.get(0)?,
                    server_id: r.get(1)?,
                    name: r.get(2)?,
                    kind: r.get(3)?,
                    source_target: r.get(4)?,
                    docker_container: r.get(5)?,
                    db_user: r.get(6)?,
                    dest_dir: r.get(7)?,
                    local_dir: r.get(8)?,
                    rclone_remote: r.get(9)?,
                    keep_last: r.get::<_, u32>(10)?,
                    created_at: r.get(11)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Backup job {job_id}")))
    }

    pub fn upsert_backup_job(&self, input: &UpsertBackupJobInput) -> AppResult<BackupJob> {
        if input.name.trim().is_empty() || input.source_target.trim().is_empty() {
            return Err(AppError::InvalidInput(
                "Backup job name and source target are required.".into(),
            ));
        }
        let now = Utc::now().timestamp();
        let dest = if input.dest_dir.trim().is_empty() {
            "/var/backups/nodepilot".to_string()
        } else {
            input.dest_dir.trim().to_string()
        };
        let keep = input.keep_last.clamp(1, 100);
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;

        let id = if let Some(ref existing) = input.id {
            conn.execute(
                "UPDATE backup_jobs SET name=?1, kind=?2, source_target=?3, docker_container=?4, db_user=?5, dest_dir=?6, local_dir=?7, rclone_remote=?8, keep_last=?9 WHERE id=?10",
                params![
                    input.name.trim(),
                    input.kind.trim(),
                    input.source_target.trim(),
                    input.docker_container.trim(),
                    input.db_user.trim(),
                    dest,
                    input.local_dir.trim(),
                    input.rclone_remote.trim(),
                    keep,
                    existing
                ],
            )?;
            existing.clone()
        } else {
            let new_id = Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO backup_jobs (id, server_id, name, kind, source_target, docker_container, db_user, dest_dir, local_dir, rclone_remote, keep_last, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    new_id,
                    input.server_id,
                    input.name.trim(),
                    input.kind.trim(),
                    input.source_target.trim(),
                    input.docker_container.trim(),
                    input.db_user.trim(),
                    dest,
                    input.local_dir.trim(),
                    input.rclone_remote.trim(),
                    keep,
                    now
                ],
            )?;
            new_id
        };
        drop(conn);
        self.get_backup_job(&id)
    }

    pub fn delete_backup_job(&self, job_id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM backup_jobs WHERE id = ?1", params![job_id])?;
        Ok(())
    }

    pub fn insert_backup_run(&self, run: &BackupRunRecord) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO backup_runs (id, job_id, server_id, job_name, kind, archive_path, local_path, size_bytes, status, duration_ms, output_log, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                run.id,
                run.job_id,
                run.server_id,
                run.job_name,
                run.kind,
                run.archive_path,
                run.local_path,
                run.size_bytes as i64,
                run.status,
                run.duration_ms as i64,
                run.output_log,
                run.created_at
            ],
        )?;
        Ok(())
    }

    pub fn update_backup_run_local_path(&self, run_id: &str, local_path: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute(
            "UPDATE backup_runs SET local_path = ?1 WHERE id = ?2",
            params![local_path, run_id],
        )?;
        Ok(())
    }

    pub fn list_backup_runs(&self, server_id: &str, limit: usize) -> AppResult<Vec<BackupRunRecord>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, job_id, server_id, job_name, kind, archive_path, local_path, size_bytes, status, duration_ms, output_log, created_at
             FROM backup_runs WHERE server_id = ?1 ORDER BY created_at DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![server_id, limit as i64], |r| {
            Ok(BackupRunRecord {
                id: r.get(0)?,
                job_id: r.get(1)?,
                server_id: r.get(2)?,
                job_name: r.get(3)?,
                kind: r.get(4)?,
                archive_path: r.get(5)?,
                local_path: r.get(6)?,
                size_bytes: r.get::<_, i64>(7)?.max(0) as u64,
                status: r.get(8)?,
                duration_ms: r.get::<_, i64>(9)?.max(0) as u64,
                output_log: r.get(10)?,
                created_at: r.get(11)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    }

    pub fn get_backup_run(&self, run_id: &str) -> AppResult<BackupRunRecord> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.query_row(
            "SELECT id, job_id, server_id, job_name, kind, archive_path, local_path, size_bytes, status, duration_ms, output_log, created_at
             FROM backup_runs WHERE id = ?1",
            params![run_id],
            |r| {
                Ok(BackupRunRecord {
                    id: r.get(0)?,
                    job_id: r.get(1)?,
                    server_id: r.get(2)?,
                    job_name: r.get(3)?,
                    kind: r.get(4)?,
                    archive_path: r.get(5)?,
                    local_path: r.get(6)?,
                    size_bytes: r.get::<_, i64>(7)?.max(0) as u64,
                    status: r.get(8)?,
                    duration_ms: r.get::<_, i64>(9)?.max(0) as u64,
                    output_log: r.get(10)?,
                    created_at: r.get(11)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Backup run {run_id}")))
    }

    // --- Phase 4: Alert Channels, Rules, Events & AI Settings ---

    pub fn list_alert_channels(&self) -> AppResult<Vec<AlertChannel>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, kind, enabled, target_preview, created_at FROM alert_channels ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(AlertChannel {
                id: r.get(0)?,
                name: r.get(1)?,
                kind: r.get(2)?,
                enabled: r.get::<_, i64>(3)? != 0,
                target_preview: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    }

    pub fn upsert_alert_channel(
        &self,
        input: &UpsertAlertChannelInput,
        master_key: &[u8; 32],
    ) -> AppResult<AlertChannel> {
        if input.name.trim().is_empty() {
            return Err(AppError::InvalidInput("Channel name is required.".into()));
        }
        let webhook_url = input.webhook_url.clone().unwrap_or_default();
        let tg_token = input.telegram_bot_token.clone().unwrap_or_default();
        let tg_chat = input.telegram_chat_id.clone().unwrap_or_default();

        let preview = match input.kind.as_str() {
            "telegram" => format!("chat_id: {}", tg_chat.trim()),
            "discord" | "webhook" => {
                let u = webhook_url.trim();
                if u.len() > 36 {
                    format!("{}...{}", &u[..24], &u[u.len() - 6..])
                } else {
                    u.to_string()
                }
            }
            other => return Err(AppError::InvalidInput(format!("Unsupported channel kind: {other}"))),
        };

        let secret_json = serde_json::json!({
            "webhookUrl": webhook_url.trim(),
            "telegramBotToken": tg_token.trim(),
            "telegramChatId": tg_chat.trim(),
        })
        .to_string();
        let (ct, nonce) = encrypt_string(master_key, &secret_json)?;
        let now = Utc::now().timestamp();
        let enabled_i: i64 = if input.enabled { 1 } else { 0 };
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;

        let id = if let Some(ref existing) = input.id {
            conn.execute(
                "UPDATE alert_channels SET name=?1, kind=?2, enabled=?3, target_preview=?4, config_ct=?5, config_nonce=?6 WHERE id=?7",
                params![input.name.trim(), input.kind, enabled_i, preview, ct, nonce, existing],
            )?;
            existing.clone()
        } else {
            let new_id = Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO alert_channels (id, name, kind, enabled, target_preview, config_ct, config_nonce, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![new_id, input.name.trim(), input.kind, enabled_i, preview, ct, nonce, now],
            )?;
            new_id
        };

        Ok(AlertChannel {
            id,
            name: input.name.trim().to_string(),
            kind: input.kind.clone(),
            enabled: input.enabled,
            target_preview: preview,
            created_at: now,
        })
    }

    pub fn get_decrypted_alert_channels(
        &self,
        master_key: &[u8; 32],
    ) -> AppResult<Vec<DecryptedChannelSecret>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, kind, enabled, config_ct, config_nonce FROM alert_channels",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)? != 0,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
            ))
        })?;
        let mut out = Vec::new();
        for item in rows {
            let (id, name, kind, enabled, ct, nonce) = item?;
            let plain = decrypt_string(master_key, &ct, &nonce)?;
            let v: serde_json::Value = serde_json::from_str(&plain).unwrap_or_default();
            out.push(DecryptedChannelSecret {
                id,
                name,
                kind,
                enabled,
                webhook_url: v["webhookUrl"].as_str().unwrap_or("").to_string(),
                telegram_bot_token: v["telegramBotToken"].as_str().unwrap_or("").to_string(),
                telegram_chat_id: v["telegramChatId"].as_str().unwrap_or("").to_string(),
            });
        }
        Ok(out)
    }

    pub fn delete_alert_channel(&self, channel_id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM alert_channels WHERE id = ?1", params![channel_id])?;
        Ok(())
    }

    pub fn list_alert_rules(&self) -> AppResult<Vec<AlertRule>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, server_id, metric, threshold, cooldown_mins, enabled, last_triggered_at, created_at
             FROM alert_rules ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(AlertRule {
                id: r.get(0)?,
                name: r.get(1)?,
                server_id: r.get(2)?,
                metric: r.get(3)?,
                threshold: r.get(4)?,
                cooldown_mins: r.get::<_, u32>(5)?,
                enabled: r.get::<_, i64>(6)? != 0,
                last_triggered_at: r.get(7)?,
                created_at: r.get(8)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    }

    pub fn upsert_alert_rule(&self, input: &UpsertAlertRuleInput) -> AppResult<AlertRule> {
        if input.name.trim().is_empty() {
            return Err(AppError::InvalidInput("Alert rule name is required.".into()));
        }
        let now = Utc::now().timestamp();
        let enabled_i: i64 = if input.enabled { 1 } else { 0 };
        let cooldown = input.cooldown_mins.clamp(1, 1440);
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;

        let id = if let Some(ref existing) = input.id {
            conn.execute(
                "UPDATE alert_rules SET name=?1, server_id=?2, metric=?3, threshold=?4, cooldown_mins=?5, enabled=?6 WHERE id=?7",
                params![input.name.trim(), input.server_id, input.metric, input.threshold, cooldown, enabled_i, existing],
            )?;
            existing.clone()
        } else {
            let new_id = Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO alert_rules (id, name, server_id, metric, threshold, cooldown_mins, enabled, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![new_id, input.name.trim(), input.server_id, input.metric, input.threshold, cooldown, enabled_i, now],
            )?;
            new_id
        };

        Ok(AlertRule {
            id,
            name: input.name.trim().to_string(),
            server_id: input.server_id.clone(),
            metric: input.metric.clone(),
            threshold: input.threshold,
            cooldown_mins: cooldown,
            enabled: input.enabled,
            last_triggered_at: None,
            created_at: now,
        })
    }

    pub fn delete_alert_rule(&self, rule_id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM alert_rules WHERE id = ?1", params![rule_id])?;
        Ok(())
    }

    pub fn mark_alert_rule_triggered(&self, rule_id: &str, ts: i64) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute(
            "UPDATE alert_rules SET last_triggered_at = ?1 WHERE id = ?2",
            params![ts, rule_id],
        )?;
        Ok(())
    }

    pub fn insert_alert_event(&self, ev: &AlertEvent) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO alert_events (id, rule_id, rule_name, server_id, server_name, metric, observed_value, threshold, severity, message, delivered_channels, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                ev.id,
                ev.rule_id,
                ev.rule_name,
                ev.server_id,
                ev.server_name,
                ev.metric,
                ev.observed_value,
                ev.threshold,
                ev.severity,
                ev.message,
                ev.delivered_channels,
                ev.created_at
            ],
        )?;
        Ok(())
    }

    pub fn update_alert_event_delivered(&self, event_id: &str, delivered: u32) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute(
            "UPDATE alert_events SET delivered_channels = ?1 WHERE id = ?2",
            params![delivered, event_id],
        )?;
        Ok(())
    }

    pub fn list_alert_events(&self, limit: usize) -> AppResult<Vec<AlertEvent>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, rule_id, rule_name, server_id, server_name, metric, observed_value, threshold, severity, message, delivered_channels, created_at
             FROM alert_events ORDER BY created_at DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |r| {
            Ok(AlertEvent {
                id: r.get(0)?,
                rule_id: r.get(1)?,
                rule_name: r.get(2)?,
                server_id: r.get(3)?,
                server_name: r.get(4)?,
                metric: r.get(5)?,
                observed_value: r.get(6)?,
                threshold: r.get(7)?,
                severity: r.get(8)?,
                message: r.get(9)?,
                delivered_channels: r.get::<_, u32>(10)?,
                created_at: r.get(11)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    }

    pub fn get_ai_settings(
        &self,
        master_key: &[u8; 32],
    ) -> AppResult<(AiSettings, Option<String>)> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let row: Option<(String, String, String, Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT provider, endpoint_url, model, api_key_ct, api_key_nonce FROM ai_settings WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?;
        match row {
            Some((provider, endpoint_url, model, ct, nonce)) => {
                let api_key = match (ct, nonce) {
                    (Some(c), Some(n)) => Some(decrypt_string(master_key, &c, &n)?),
                    _ => None,
                };
                let has_api_key = api_key.as_deref().is_some_and(|k| !k.is_empty());
                Ok((
                    AiSettings {
                        provider,
                        endpoint_url,
                        model,
                        has_api_key,
                    },
                    api_key,
                ))
            }
            None => Ok((
                AiSettings {
                    provider: "offline".into(),
                    endpoint_url: "http://127.0.0.1:11434".into(),
                    model: "llama3.2".into(),
                    has_api_key: false,
                },
                None,
            )),
        }
    }

    pub fn save_ai_settings(
        &self,
        input: &SaveAiSettingsInput,
        master_key: &[u8; 32],
    ) -> AppResult<AiSettings> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let existing: Option<(Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT api_key_ct, api_key_nonce FROM ai_settings WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;

        let (mut ct, mut nonce) = existing.unwrap_or((None, None));
        if let Some(ref key) = input.api_key {
            if !key.trim().is_empty() {
                let (c, n) = encrypt_string(master_key, key.trim())?;
                ct = Some(c);
                nonce = Some(n);
            }
        }

        conn.execute(
            "INSERT INTO ai_settings (id, provider, endpoint_url, model, api_key_ct, api_key_nonce)
             VALUES (1, ?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET provider=excluded.provider, endpoint_url=excluded.endpoint_url, model=excluded.model, api_key_ct=excluded.api_key_ct, api_key_nonce=excluded.api_key_nonce",
            params![input.provider.trim(), input.endpoint_url.trim(), input.model.trim(), ct, nonce],
        )?;

        Ok(AiSettings {
            provider: input.provider.trim().to_string(),
            endpoint_url: input.endpoint_url.trim().to_string(),
            model: input.model.trim().to_string(),
            has_api_key: ct.is_some(),
        })
    }

    // --- Phase 5: App Settings, Storage Maintenance, Vault Re-key & Portable Export/Import ---

    pub fn get_app_settings(&self) -> AppResult<AppSettings> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let row: Option<AppSettings> = conn
            .query_row(
                "SELECT auto_lock_mins, default_monitor_interval_secs, terminal_font_size,
                        default_ssh_timeout_secs, confirm_dangerous_commands, minimize_to_tray, auto_connect_on_unlock
                 FROM app_settings WHERE id = 1",
                [],
                |r| {
                    Ok(AppSettings {
                        auto_lock_mins: r.get::<_, u32>(0)?,
                        default_monitor_interval_secs: r.get::<_, u32>(1)?,
                        terminal_font_size: r.get::<_, u32>(2)?,
                        default_ssh_timeout_secs: r.get::<_, u32>(3)?,
                        confirm_dangerous_commands: r.get::<_, i64>(4)? != 0,
                        minimize_to_tray: r.get::<_, i64>(5).unwrap_or(0) != 0,
                        auto_connect_on_unlock: r.get::<_, bool>(6)?,
                    })
                },
            )
            .optional()?;
        Ok(row.unwrap_or_default())
    }

    pub fn save_app_settings(&self, settings: &AppSettings) -> AppResult<AppSettings> {
        let clamped = AppSettings {
            auto_lock_mins: settings.auto_lock_mins.min(240),
            default_monitor_interval_secs: settings.default_monitor_interval_secs.clamp(2, 60),
            terminal_font_size: settings.terminal_font_size.clamp(11, 20),
            default_ssh_timeout_secs: settings.default_ssh_timeout_secs.clamp(5, 120),
            confirm_dangerous_commands: settings.confirm_dangerous_commands,
            minimize_to_tray: settings.minimize_to_tray,
            auto_connect_on_unlock: settings.auto_connect_on_unlock,
        };
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO app_settings (id, auto_lock_mins, default_monitor_interval_secs, terminal_font_size, default_ssh_timeout_secs, confirm_dangerous_commands, minimize_to_tray, auto_connect_on_unlock)
             VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
                auto_lock_mins = excluded.auto_lock_mins,
                default_monitor_interval_secs = excluded.default_monitor_interval_secs,
                terminal_font_size = excluded.terminal_font_size,
                default_ssh_timeout_secs = excluded.default_ssh_timeout_secs,
                confirm_dangerous_commands = excluded.confirm_dangerous_commands,
                minimize_to_tray = excluded.minimize_to_tray,
                auto_connect_on_unlock = excluded.auto_connect_on_unlock",
            params![
                clamped.auto_lock_mins,
                clamped.default_monitor_interval_secs,
                clamped.terminal_font_size,
                clamped.default_ssh_timeout_secs,
                if clamped.confirm_dangerous_commands { 1i64 } else { 0i64 },
                if clamped.minimize_to_tray { 1i64 } else { 0i64 },
                clamped.auto_connect_on_unlock
            ],
        )?;
        Ok(clamped)
    }

    pub fn get_storage_stats(&self) -> AppResult<StorageStats> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let count_of = |table: &str| -> AppResult<u64> {
            let sql = format!("SELECT COUNT(*) FROM {table}");
            let c: i64 = conn.query_row(&sql, [], |r| r.get(0))?;
            Ok(c.max(0) as u64)
        };
        let db_size_bytes = std::fs::metadata(&self.path)
            .map(|m| m.len())
            .unwrap_or(0);

        Ok(StorageStats {
            db_path: self.path.to_string_lossy().to_string(),
            db_size_bytes,
            servers_count: count_of("servers")?,
            ssh_keys_count: count_of("ssh_keys")?,
            metric_snapshots_count: count_of("metric_history")?,
            config_backups_count: count_of("config_backups")?,
            audit_logs_count: count_of("audit_logs")?,
            alert_events_count: count_of("alert_events")?,
        })
    }

    pub fn prune_old_metrics(&self, keep_days: u32) -> AppResult<u64> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let deleted = if keep_days == 0 {
            conn.execute("DELETE FROM metric_history", [])?
        } else {
            let cutoff = Utc::now().timestamp() - (keep_days as i64 * 86_400);
            conn.execute("DELETE FROM metric_history WHERE ts < ?1", params![cutoff])?
        };
        let _ = conn.execute_batch("VACUUM;");
        Ok(deleted as u64)
    }

    pub fn prune_old_audit_logs(&self, keep_days: u32) -> AppResult<u64> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let deleted = if keep_days == 0 {
            conn.execute("DELETE FROM audit_logs", [])?
        } else {
            let cutoff = Utc::now().timestamp() - (keep_days as i64 * 86_400);
            conn.execute("DELETE FROM audit_logs WHERE created_at < ?1", params![cutoff])?
        };
        let _ = conn.execute_batch("VACUUM;");
        Ok(deleted as u64)
    }

    pub fn rekey_all_secrets(
        &self,
        old_key: &[u8; 32],
        new_key: &[u8; 32],
        new_salt: &str,
        new_v_ct: &str,
        new_v_nonce: &str,
    ) -> AppResult<()> {
        let mut conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let tx = conn.transaction()?;

        // 1. Re-encrypt ssh_keys
        let ssh_rows: Vec<(String, String, String, Option<String>, Option<String>)> = {
            let mut stmt = tx.prepare(
                "SELECT id, priv_ct, priv_nonce, passphrase_ct, passphrase_nonce FROM ssh_keys",
            )?;
            let mapped = stmt.query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })?;
            let mut items = Vec::new();
            for row in mapped {
                items.push(row?);
            }
            items
        };
        for (id, priv_ct, priv_nonce, pp_ct, pp_nonce) in ssh_rows {
            let priv_plain = decrypt_string(old_key, &priv_ct, &priv_nonce)?;
            let (n_priv_ct, n_priv_nonce) = encrypt_string(new_key, &priv_plain)?;
            let (n_pp_ct, n_pp_nonce) = match (pp_ct, pp_nonce) {
                (Some(c), Some(n)) => {
                    let pp = decrypt_string(old_key, &c, &n)?;
                    let (nc, nn) = encrypt_string(new_key, &pp)?;
                    (Some(nc), Some(nn))
                }
                _ => (None, None),
            };
            tx.execute(
                "UPDATE ssh_keys SET priv_ct = ?1, priv_nonce = ?2, passphrase_ct = ?3, passphrase_nonce = ?4 WHERE id = ?5",
                params![n_priv_ct, n_priv_nonce, n_pp_ct, n_pp_nonce, id],
            )?;
        }

        // 2. Re-encrypt servers
        let srv_rows: Vec<(String, Option<String>, Option<String>, Option<String>, Option<String>)> = {
            let mut stmt = tx.prepare(
                "SELECT id, secret_ct, secret_nonce, passphrase_ct, passphrase_nonce FROM servers",
            )?;
            let mapped = stmt.query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })?;
            let mut items = Vec::new();
            for row in mapped {
                items.push(row?);
            }
            items
        };
        for (id, sec_ct, sec_nonce, pp_ct, pp_nonce) in srv_rows {
            let (n_sec_ct, n_sec_nonce) = match (sec_ct, sec_nonce) {
                (Some(c), Some(n)) => {
                    let s = decrypt_string(old_key, &c, &n)?;
                    let (nc, nn) = encrypt_string(new_key, &s)?;
                    (Some(nc), Some(nn))
                }
                _ => (None, None),
            };
            let (n_pp_ct, n_pp_nonce) = match (pp_ct, pp_nonce) {
                (Some(c), Some(n)) => {
                    let s = decrypt_string(old_key, &c, &n)?;
                    let (nc, nn) = encrypt_string(new_key, &s)?;
                    (Some(nc), Some(nn))
                }
                _ => (None, None),
            };
            tx.execute(
                "UPDATE servers SET secret_ct = ?1, secret_nonce = ?2, passphrase_ct = ?3, passphrase_nonce = ?4 WHERE id = ?5",
                params![n_sec_ct, n_sec_nonce, n_pp_ct, n_pp_nonce, id],
            )?;
        }

        // 3. Re-encrypt alert_channels
        let ch_rows: Vec<(String, String, String)> = {
            let mut stmt = tx.prepare("SELECT id, config_ct, config_nonce FROM alert_channels")?;
            let mapped = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
            let mut items = Vec::new();
            for row in mapped {
                items.push(row?);
            }
            items
        };
        for (id, ct, nonce) in ch_rows {
            let plain = decrypt_string(old_key, &ct, &nonce)?;
            let (nc, nn) = encrypt_string(new_key, &plain)?;
            tx.execute(
                "UPDATE alert_channels SET config_ct = ?1, config_nonce = ?2 WHERE id = ?3",
                params![nc, nn, id],
            )?;
        }

        // 4. Re-encrypt ai_settings
        let ai_row: Option<(Option<String>, Option<String>)> = tx
            .query_row(
                "SELECT api_key_ct, api_key_nonce FROM ai_settings WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((Some(ct), Some(nonce))) = ai_row {
            let plain = decrypt_string(old_key, &ct, &nonce)?;
            let (nc, nn) = encrypt_string(new_key, &plain)?;
            tx.execute(
                "UPDATE ai_settings SET api_key_ct = ?1, api_key_nonce = ?2 WHERE id = 1",
                params![nc, nn],
            )?;
        }

        // 4b. Re-encrypt mcp_servers secrets
        let mcp_rows: Vec<(String, Option<String>, Option<String>)> = {
            let mut stmt = tx.prepare("SELECT id, secrets_ct, secrets_nonce FROM mcp_servers")?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        for (id, ct, nonce) in mcp_rows {
            if let (Some(c), Some(n)) = (ct, nonce) {
                let plain = decrypt_string(old_key, &c, &n)?;
                let (nc, nn) = encrypt_string(new_key, &plain)?;
                tx.execute(
                    "UPDATE mcp_servers SET secrets_ct = ?1, secrets_nonce = ?2 WHERE id = ?3",
                    params![nc, nn, id],
                )?;
            }
        }

        // 4c. Re-encrypt mcp_local_config Bearer token
        let local_mcp_row: Option<(String, String)> = tx
            .query_row(
                "SELECT token_ct, token_nonce FROM mcp_local_config WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((ct, nonce)) = local_mcp_row {
            let plain = decrypt_string(old_key, &ct, &nonce)?;
            let (nc, nn) = encrypt_string(new_key, &plain)?;
            tx.execute(
                "UPDATE mcp_local_config SET token_ct = ?1, token_nonce = ?2 WHERE id = 1",
                params![nc, nn],
            )?;
        }

        // 4d. Re-encrypt runbook notes, saved DB passwords and Time Machine snapshots
        reencrypt_column(&tx, old_key, new_key, "server_notes", "content_ct", "content_nonce")?;
        reencrypt_column(&tx, old_key, new_key, "db_connections", "password_ct", "password_nonce")?;
        reencrypt_column(&tx, old_key, new_key, "config_backups", "content", "content_nonce")?;

        // 5. Update vault_meta verifier & salt
        tx.execute(
            "UPDATE vault_meta SET kdf_salt = ?1, verifier_ct = ?2, verifier_nonce = ?3 WHERE id = 1",
            params![new_salt, new_v_ct, new_v_nonce],
        )?;

        tx.commit()?;
        Ok(())
    }

    pub fn export_vault_payload(&self, master_key: &[u8; 32]) -> AppResult<PortableVaultPayload> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;

        // SSH Keys
        let mut ssh_keys = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, name, key_type, public_key, priv_ct, priv_nonce, passphrase_ct, passphrase_nonce, fingerprint, created_at
                 FROM ssh_keys ORDER BY created_at ASC",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, Option<String>>(6)?,
                    r.get::<_, Option<String>>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, i64>(9)?,
                ))
            })?;
            for item in rows {
                let (id, name, key_type, public_key, priv_ct, priv_nonce, pp_ct, pp_nonce, fingerprint, created_at) = item?;
                let private_key_pem = decrypt_string(master_key, &priv_ct, &priv_nonce)?;
                let passphrase = match (pp_ct, pp_nonce) {
                    (Some(c), Some(n)) => Some(decrypt_string(master_key, &c, &n)?),
                    _ => None,
                };
                ssh_keys.push(PortableSshKey {
                    id,
                    name,
                    key_type,
                    public_key,
                    private_key_pem,
                    passphrase,
                    fingerprint,
                    created_at,
                });
            }
        }

        // Servers
        let mut servers = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, name, group_name, tags_json, host, port, username, auth_type,
                        secret_ct, secret_nonce, passphrase_ct, passphrase_nonce,
                        ssh_key_id, jump_server_id, host_key_fp, os_info, notes, created_at, updated_at, cloudflare_tunnel, cloudflared_path
                 FROM servers ORDER BY created_at ASC",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, u16>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, Option<String>>(8)?,
                    r.get::<_, Option<String>>(9)?,
                    r.get::<_, Option<String>>(10)?,
                    r.get::<_, Option<String>>(11)?,
                    r.get::<_, Option<String>>(12)?,
                    r.get::<_, Option<String>>(13)?,
                    r.get::<_, Option<String>>(14)?,
                    r.get::<_, Option<String>>(15)?,
                    r.get::<_, String>(16)?,
                    r.get::<_, i64>(17)?,
                    r.get::<_, i64>(18)?,
                    r.get::<_, bool>(19)?,
                    r.get::<_, Option<String>>(20)?,
                ))
            })?;
            for item in rows {
                let (
                    id, name, group_name, tags_json, host, port, username, auth_type,
                    sec_ct, sec_nonce, pp_ct, pp_nonce,
                    ssh_key_id, jump_server_id, host_key_fp, os_info, notes, created_at, updated_at, cloudflare_tunnel, cloudflared_path,
                ) = item?;
                let secret_plain = match (sec_ct, sec_nonce) {
                    (Some(c), Some(n)) => Some(decrypt_string(master_key, &c, &n)?),
                    _ => None,
                };
                let passphrase_plain = match (pp_ct, pp_nonce) {
                    (Some(c), Some(n)) => Some(decrypt_string(master_key, &c, &n)?),
                    _ => None,
                };
                let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
                servers.push(PortableServer {
                    id,
                    name,
                    group_name,
                    tags,
                    host,
                    port,
                    username,
                    auth_type,
                    secret_plain,
                    passphrase_plain,
                    ssh_key_id,
                    jump_server_id,
                    cloudflare_tunnel,
                    cloudflared_path,
                    host_key_fp,
                    os_info,
                    notes,
                    created_at,
                    updated_at,
                });
            }
        }

        // Snippets
        let mut snippets = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, name, category, command, description, created_at FROM snippets",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(SnippetRecord {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    category: r.get(2)?,
                    command: r.get(3)?,
                    description: r.get(4)?,
                    created_at: r.get(5)?,
                })
            })?;
            for item in rows {
                snippets.push(item?);
            }
        }

        // Backup jobs
        let mut backup_jobs = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, server_id, name, kind, source_target, docker_container, db_user, dest_dir, local_dir, rclone_remote, keep_last, created_at
                 FROM backup_jobs",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(BackupJob {
                    id: r.get(0)?,
                    server_id: r.get(1)?,
                    name: r.get(2)?,
                    kind: r.get(3)?,
                    source_target: r.get(4)?,
                    docker_container: r.get(5)?,
                    db_user: r.get(6)?,
                    dest_dir: r.get(7)?,
                    local_dir: r.get(8)?,
                    rclone_remote: r.get(9)?,
                    keep_last: r.get::<_, u32>(10)?,
                    created_at: r.get(11)?,
                })
            })?;
            for item in rows {
                backup_jobs.push(item?);
            }
        }

        // Alert channels
        let mut alert_channels = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, name, kind, enabled, target_preview, config_ct, config_nonce, created_at FROM alert_channels",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)? != 0,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, i64>(7)?,
                ))
            })?;
            for item in rows {
                let (id, name, kind, enabled, target_preview, ct, nonce, created_at) = item?;
                let config_json_plain = decrypt_string(master_key, &ct, &nonce)?;
                alert_channels.push(PortableAlertChannel {
                    id,
                    name,
                    kind,
                    enabled,
                    target_preview,
                    config_json_plain,
                    created_at,
                });
            }
        }

        // Alert rules
        let mut alert_rules = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, name, server_id, metric, threshold, cooldown_mins, enabled, last_triggered_at, created_at FROM alert_rules",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(AlertRule {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    server_id: r.get(2)?,
                    metric: r.get(3)?,
                    threshold: r.get(4)?,
                    cooldown_mins: r.get::<_, u32>(5)?,
                    enabled: r.get::<_, i64>(6)? != 0,
                    last_triggered_at: r.get(7)?,
                    created_at: r.get(8)?,
                })
            })?;
            for item in rows {
                alert_rules.push(item?);
            }
        }

        // AI settings
        let ai_row: Option<(String, String, String, Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT provider, endpoint_url, model, api_key_ct, api_key_nonce FROM ai_settings WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?;
        let ai_settings = match ai_row {
            Some((provider, endpoint_url, model, ct, nonce)) => {
                let api_key_plain = match (ct, nonce) {
                    (Some(c), Some(n)) => Some(decrypt_string(master_key, &c, &n)?),
                    _ => None,
                };
                Some(PortableAiSettings {
                    provider,
                    endpoint_url,
                    model,
                    api_key_plain,
                })
            }
            None => None,
        };

        Ok(PortableVaultPayload {
            version: 1,
            exported_at: Utc::now().timestamp(),
            ssh_keys,
            servers,
            snippets,
            backup_jobs,
            alert_channels,
            alert_rules,
            ai_settings,
        })
    }

    pub fn import_vault_payload(
        &self,
        payload: &PortableVaultPayload,
        master_key: &[u8; 32],
    ) -> AppResult<VaultImportSummary> {
        let mut conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let tx = conn.transaction()?;

        let mut summary = VaultImportSummary {
            servers_imported: 0,
            ssh_keys_imported: 0,
            snippets_imported: 0,
            backup_jobs_imported: 0,
            alert_channels_imported: 0,
            alert_rules_imported: 0,
            ai_settings_imported: false,
        };

        // 1. SSH Keys
        for k in &payload.ssh_keys {
            let (priv_ct, priv_nonce) = encrypt_string(master_key, &k.private_key_pem)?;
            let (pp_ct, pp_nonce) = match k.passphrase.as_deref() {
                Some(pp) if !pp.is_empty() => {
                    let (c, n) = encrypt_string(master_key, pp)?;
                    (Some(c), Some(n))
                }
                _ => (None, None),
            };
            tx.execute(
                "INSERT INTO ssh_keys (id, name, key_type, public_key, priv_ct, priv_nonce, passphrase_ct, passphrase_nonce, fingerprint, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(id) DO UPDATE SET
                   name = excluded.name, key_type = excluded.key_type, public_key = excluded.public_key,
                   priv_ct = excluded.priv_ct, priv_nonce = excluded.priv_nonce,
                   passphrase_ct = excluded.passphrase_ct, passphrase_nonce = excluded.passphrase_nonce,
                   fingerprint = excluded.fingerprint",
                params![
                    k.id, k.name, k.key_type, k.public_key, priv_ct, priv_nonce,
                    pp_ct, pp_nonce, k.fingerprint, k.created_at
                ],
            )?;
            summary.ssh_keys_imported += 1;
        }

        // 2. Servers
        for s in &payload.servers {
            crate::ssh::cloudflare::validate_config(s.cloudflare_tunnel, &s.host, s.jump_server_id.as_deref())?;
            let (sec_ct, sec_nonce) = match s.secret_plain.as_deref() {
                Some(sec) if !sec.is_empty() => {
                    let (c, n) = encrypt_string(master_key, sec)?;
                    (Some(c), Some(n))
                }
                _ => (None, None),
            };
            let (pp_ct, pp_nonce) = match s.passphrase_plain.as_deref() {
                Some(pp) if !pp.is_empty() => {
                    let (c, n) = encrypt_string(master_key, pp)?;
                    (Some(c), Some(n))
                }
                _ => (None, None),
            };
            let tags_json = serde_json::to_string(&s.tags).unwrap_or_else(|_| "[]".into());
            tx.execute(
                "INSERT INTO servers (
                    id, name, group_name, tags_json, host, port, username, auth_type,
                    secret_ct, secret_nonce, passphrase_ct, passphrase_nonce,
                    ssh_key_id, jump_server_id, host_key_fp, os_info, notes, created_at, updated_at, cloudflare_tunnel, cloudflared_path
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)
                 ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name, group_name = excluded.group_name, tags_json = excluded.tags_json,
                    host = excluded.host, port = excluded.port, username = excluded.username, auth_type = excluded.auth_type,
                    secret_ct = excluded.secret_ct, secret_nonce = excluded.secret_nonce,
                    passphrase_ct = excluded.passphrase_ct, passphrase_nonce = excluded.passphrase_nonce,
                    ssh_key_id = excluded.ssh_key_id, jump_server_id = excluded.jump_server_id,
                    cloudflare_tunnel = excluded.cloudflare_tunnel,
                    host_key_fp = excluded.host_key_fp, os_info = excluded.os_info, notes = excluded.notes,
                    updated_at = excluded.updated_at",
                params![
                    s.id, s.name, s.group_name, tags_json, s.host, s.port, s.username, s.auth_type,
                    sec_ct, sec_nonce, pp_ct, pp_nonce,
                    s.ssh_key_id, s.jump_server_id, s.host_key_fp, s.os_info, s.notes, s.created_at, s.updated_at, s.cloudflare_tunnel,
                    // Never taken from the file: it names a program that connecting would run.
                    None::<String>
                ],
            )?;
            summary.servers_imported += 1;
        }

        // 3. Snippets
        for sn in &payload.snippets {
            tx.execute(
                "INSERT INTO snippets (id, name, category, command, description, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name, category = excluded.category,
                    command = excluded.command, description = excluded.description",
                params![sn.id, sn.name, sn.category, sn.command, sn.description, sn.created_at],
            )?;
            summary.snippets_imported += 1;
        }

        // 4. Backup Jobs
        for j in &payload.backup_jobs {
            tx.execute(
                "INSERT INTO backup_jobs (id, server_id, name, kind, source_target, docker_container, db_user, dest_dir, local_dir, rclone_remote, keep_last, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name, kind = excluded.kind, source_target = excluded.source_target,
                    docker_container = excluded.docker_container, db_user = excluded.db_user,
                    dest_dir = excluded.dest_dir, local_dir = excluded.local_dir, rclone_remote = excluded.rclone_remote, keep_last = excluded.keep_last",
                params![
                    j.id, j.server_id, j.name, j.kind, j.source_target, j.docker_container,
                    j.db_user, j.dest_dir, j.local_dir, j.rclone_remote, j.keep_last, j.created_at
                ],
            )?;
            summary.backup_jobs_imported += 1;
        }

        // 5. Alert Channels
        for ch in &payload.alert_channels {
            let (ct, nonce) = encrypt_string(master_key, &ch.config_json_plain)?;
            tx.execute(
                "INSERT INTO alert_channels (id, name, kind, enabled, target_preview, config_ct, config_nonce, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name, kind = excluded.kind, enabled = excluded.enabled,
                    target_preview = excluded.target_preview, config_ct = excluded.config_ct, config_nonce = excluded.config_nonce",
                params![
                    ch.id, ch.name, ch.kind, if ch.enabled { 1i64 } else { 0i64 },
                    ch.target_preview, ct, nonce, ch.created_at
                ],
            )?;
            summary.alert_channels_imported += 1;
        }

        // 6. Alert Rules
        for r in &payload.alert_rules {
            tx.execute(
                "INSERT INTO alert_rules (id, name, server_id, metric, threshold, cooldown_mins, enabled, last_triggered_at, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name, server_id = excluded.server_id, metric = excluded.metric,
                    threshold = excluded.threshold, cooldown_mins = excluded.cooldown_mins, enabled = excluded.enabled",
                params![
                    r.id, r.name, r.server_id, r.metric, r.threshold, r.cooldown_mins,
                    if r.enabled { 1i64 } else { 0i64 }, r.last_triggered_at, r.created_at
                ],
            )?;
            summary.alert_rules_imported += 1;
        }

        // 7. AI Settings
        if let Some(ref ai) = payload.ai_settings {
            let (ct, nonce) = match ai.api_key_plain.as_deref() {
                Some(k) if !k.is_empty() => {
                    let (c, n) = encrypt_string(master_key, k)?;
                    (Some(c), Some(n))
                }
                _ => (None, None),
            };
            tx.execute(
                "INSERT INTO ai_settings (id, provider, endpoint_url, model, api_key_ct, api_key_nonce)
                 VALUES (1, ?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET
                    provider = excluded.provider, endpoint_url = excluded.endpoint_url,
                    model = excluded.model, api_key_ct = excluded.api_key_ct, api_key_nonce = excluded.api_key_nonce",
                params![ai.provider, ai.endpoint_url, ai.model, ct, nonce],
            )?;
            summary.ai_settings_imported = true;
        }

        tx.commit()?;
        Ok(summary)
    }

    // --- MCP Servers (Encrypted ENV / Headers in SQLite Vault) ---

    pub fn list_mcp_servers(&self) -> AppResult<Vec<McpServerRecord>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, transport, command, args_json, url, secret_keys_json, secrets_ct, enabled, created_at
             FROM mcp_servers ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            let args_raw: String = r.get(4)?;
            let keys_raw: String = r.get(6)?;
            let secrets_ct: Option<String> = r.get(7)?;
            Ok(McpServerRecord {
                id: r.get(0)?,
                name: r.get(1)?,
                transport: r.get(2)?,
                command: r.get(3)?,
                args: serde_json::from_str(&args_raw).unwrap_or_default(),
                url: r.get(5)?,
                secret_keys: serde_json::from_str(&keys_raw).unwrap_or_default(),
                has_secrets: secrets_ct.is_some(),
                enabled: r.get::<_, i64>(8)? != 0,
                created_at: r.get(9)?,
            })
        })?;
        let mut list = Vec::new();
        for item in rows {
            list.push(item?);
        }
        Ok(list)
    }

    pub fn list_decrypted_mcp_servers(
        &self,
        master_key: &[u8; 32],
    ) -> AppResult<Vec<DecryptedMcpServer>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, transport, command, args_json, url, secret_keys_json, secrets_ct, secrets_nonce, enabled, created_at
             FROM mcp_servers ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            let args_raw: String = r.get(4)?;
            let keys_raw: String = r.get(6)?;
            let ct: Option<String> = r.get(7)?;
            let nonce: Option<String> = r.get(8)?;
            Ok((
                McpServerRecord {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    transport: r.get(2)?,
                    command: r.get(3)?,
                    args: serde_json::from_str(&args_raw).unwrap_or_default(),
                    url: r.get(5)?,
                    secret_keys: serde_json::from_str(&keys_raw).unwrap_or_default(),
                    has_secrets: ct.is_some(),
                    enabled: r.get::<_, i64>(9)? != 0,
                    created_at: r.get(10)?,
                },
                ct,
                nonce,
            ))
        })?;
        let mut out = Vec::new();
        for item in rows {
            let (record, ct, nonce) = item?;
            let secrets: HashMap<String, String> = match (ct, nonce) {
                (Some(c), Some(n)) => {
                    let plain = decrypt_string(master_key, &c, &n)?;
                    serde_json::from_str(&plain).unwrap_or_default()
                }
                _ => HashMap::new(),
            };
            out.push(DecryptedMcpServer { record, secrets });
        }
        Ok(out)
    }

    pub fn get_decrypted_mcp_server(
        &self,
        id: &str,
        master_key: &[u8; 32],
    ) -> AppResult<DecryptedMcpServer> {
        let all = self.list_decrypted_mcp_servers(master_key)?;
        all.into_iter()
            .find(|s| s.record.id == id)
            .ok_or_else(|| AppError::NotFound(format!("MCP server {id} not found")))
    }

    pub fn upsert_mcp_server(
        &self,
        input: &UpsertMcpServerInput,
        master_key: &[u8; 32],
    ) -> AppResult<McpServerRecord> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err(AppError::InvalidInput("MCP server name is required.".into()));
        }
        let transport = match input.transport.trim() {
            "stdio" => "stdio",
            "http" => "http",
            other => return Err(AppError::InvalidInput(format!("Invalid transport: {other}"))),
        };

        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let id = input
            .id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = Utc::now().timestamp();

        let existing: Option<(String, Option<String>, Option<String>, i64)> = conn
            .query_row(
                "SELECT secret_keys_json, secrets_ct, secrets_nonce, created_at FROM mcp_servers WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;

        let (secret_keys, secrets_ct, secrets_nonce) = match &input.secrets {
            Some(map) => {
                let clean: HashMap<String, String> = map
                    .iter()
                    .filter(|(k, _)| !k.trim().is_empty())
                    .map(|(k, v)| (k.trim().to_string(), v.clone()))
                    .collect();
                if clean.is_empty() {
                    (Vec::new(), None, None)
                } else {
                    let mut keys: Vec<String> = clean.keys().cloned().collect();
                    keys.sort();
                    let json_plain = serde_json::to_string(&clean)
                        .map_err(|e| AppError::Io(e.to_string()))?;
                    let (ct, nonce) = encrypt_string(master_key, &json_plain)?;
                    (keys, Some(ct), Some(nonce))
                }
            }
            None => match &existing {
                Some((keys_raw, ct, nonce, _)) => (
                    serde_json::from_str::<Vec<String>>(keys_raw).unwrap_or_default(),
                    ct.clone(),
                    nonce.clone(),
                ),
                None => (Vec::new(), None, None),
            },
        };

        let created_at = existing.as_ref().map(|e| e.3).unwrap_or(now);
        let args_json = serde_json::to_string(&input.args).unwrap_or_else(|_| "[]".into());
        let keys_json = serde_json::to_string(&secret_keys).unwrap_or_else(|_| "[]".into());

        conn.execute(
            "INSERT INTO mcp_servers (id, name, transport, command, args_json, url, secret_keys_json, secrets_ct, secrets_nonce, enabled, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name, transport = excluded.transport, command = excluded.command,
               args_json = excluded.args_json, url = excluded.url,
               secret_keys_json = excluded.secret_keys_json,
               secrets_ct = excluded.secrets_ct, secrets_nonce = excluded.secrets_nonce,
               enabled = excluded.enabled",
            params![
                id,
                name,
                transport,
                input.command.trim(),
                args_json,
                input.url.trim(),
                keys_json,
                secrets_ct,
                secrets_nonce,
                if input.enabled { 1i64 } else { 0i64 },
                created_at
            ],
        )?;

        Ok(McpServerRecord {
            id,
            name: name.to_string(),
            transport: transport.to_string(),
            command: input.command.trim().to_string(),
            args: input.args.clone(),
            url: input.url.trim().to_string(),
            has_secrets: secrets_ct.is_some(),
            secret_keys,
            enabled: input.enabled,
            created_at,
        })
    }

    pub fn delete_mcp_server(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM mcp_servers WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn get_or_init_mcp_local_config(&self, master_key: &[u8; 32]) -> AppResult<McpLocalConfig> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let row: Option<(i64, i64, i64, String, String)> = conn
            .query_row(
                "SELECT port, allow_exec, auto_start, token_ct, token_nonce FROM mcp_local_config WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?;

        if let Some((port, mode_int, auto_start, ct, nonce)) = row {
            let token = decrypt_string(master_key, &ct, &nonce)?;
            return Ok(McpLocalConfig {
                port: port.clamp(1024, 65535) as u16,
                permission_mode: McpLocalConfig::mode_from_db_int(mode_int),
                auto_start: auto_start != 0,
                token,
            });
        }

        let cfg = McpLocalConfig {
            port: 39281,
            permission_mode: "read_only".into(),
            auto_start: true,
            token: generate_mcp_token(),
        };
        let (ct, nonce) = encrypt_string(master_key, &cfg.token)?;
        conn.execute(
            "INSERT INTO mcp_local_config (id, port, allow_exec, auto_start, token_ct, token_nonce)
             VALUES (1, ?1, ?2, ?3, ?4, ?5)",
            params![
                cfg.port as i64,
                McpLocalConfig::mode_to_db_int(&cfg.permission_mode),
                if cfg.auto_start { 1i64 } else { 0i64 },
                ct,
                nonce
            ],
        )?;
        Ok(cfg)
    }

    pub fn save_mcp_local_config(
        &self,
        cfg: &McpLocalConfig,
        master_key: &[u8; 32],
    ) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let (ct, nonce) = encrypt_string(master_key, &cfg.token)?;
        conn.execute(
            "INSERT INTO mcp_local_config (id, port, allow_exec, auto_start, token_ct, token_nonce)
             VALUES (1, ?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
               port = excluded.port,
               allow_exec = excluded.allow_exec,
               auto_start = excluded.auto_start,
               token_ct = excluded.token_ct,
               token_nonce = excluded.token_nonce",
            params![
                cfg.port as i64,
                McpLocalConfig::mode_to_db_int(&cfg.permission_mode),
                if cfg.auto_start { 1i64 } else { 0i64 },
                ct,
                nonce
            ],
        )?;
        Ok(())
    }

    pub fn db_path(&self) -> &Path {
        &self.path
    }

    // ─── Deploy Projects ────────────────────────────────────────────────

    pub fn list_deploy_projects(&self, server_id: Option<&str>) -> AppResult<Vec<DeployProjectRecord>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut out = Vec::new();
        let sql = if server_id.is_some() {
            "SELECT id, server_id, name, repo_dir, branch, build_cmd, last_commit, last_status, last_deployed_at, created_at FROM deploy_projects WHERE server_id = ?1 ORDER BY created_at DESC"
        } else {
            "SELECT id, server_id, name, repo_dir, branch, build_cmd, last_commit, last_status, last_deployed_at, created_at FROM deploy_projects ORDER BY created_at DESC"
        };
        let mut stmt = conn.prepare(sql)?;
        let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<DeployProjectRecord> {
            Ok(DeployProjectRecord {
                id: r.get(0)?,
                server_id: r.get(1)?,
                name: r.get(2)?,
                repo_dir: r.get(3)?,
                branch: r.get(4)?,
                build_cmd: r.get(5)?,
                last_commit: r.get(6)?,
                last_status: r.get(7)?,
                last_deployed_at: r.get(8)?,
                created_at: r.get(9)?,
            })
        };
        if let Some(sid) = server_id {
            for r in stmt.query_map(params![sid], map_row)? {
                out.push(r?);
            }
        } else {
            for r in stmt.query_map([], map_row)? {
                out.push(r?);
            }
        }
        Ok(out)
    }

    pub fn upsert_deploy_project(&self, input: &UpsertDeployProjectInput) -> AppResult<DeployProjectRecord> {
        let name = input.name.trim();
        let repo_dir = input.repo_dir.trim();
        if name.is_empty() || repo_dir.is_empty() {
            return Err(AppError::InvalidInput("Project name and directory are required.".into()));
        }
        let branch = if input.branch.trim().is_empty() { "main" } else { input.branch.trim() };
        let id = input
            .id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = Utc::now().timestamp();
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO deploy_projects (id, server_id, name, repo_dir, branch, build_cmd, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name, repo_dir = excluded.repo_dir,
               branch = excluded.branch, build_cmd = excluded.build_cmd",
            params![id, input.server_id, name, repo_dir, branch, input.build_cmd.trim(), now],
        )?;
        Ok(DeployProjectRecord {
            id,
            server_id: input.server_id.clone(),
            name: name.to_string(),
            repo_dir: repo_dir.to_string(),
            branch: branch.to_string(),
            build_cmd: input.build_cmd.trim().to_string(),
            last_commit: String::new(),
            last_status: String::new(),
            last_deployed_at: None,
            created_at: now,
        })
    }

    pub fn record_deploy_result(&self, project_id: &str, commit: &str, ok: bool) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let now = Utc::now().timestamp();
        conn.execute(
            "UPDATE deploy_projects SET last_commit = ?2, last_status = ?3, last_deployed_at = ?4 WHERE id = ?1",
            params![project_id, commit, if ok { "ok" } else { "error" }, now],
        )?;
        Ok(())
    }

    pub fn delete_deploy_project(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM deploy_projects WHERE id = ?1", params![id])?;
        Ok(())
    }

    // ─── Uptime Monitors ────────────────────────────────────────────────

    pub fn list_uptime_monitors(&self) -> AppResult<Vec<UptimeMonitorRecord>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, url, expected_status, interval_secs, enabled, last_status, last_latency_ms, ssl_days_left, last_ok, last_error, last_checked_at, created_at
             FROM uptime_monitors ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            let last_ok_int: Option<i64> = r.get(9)?;
            Ok(UptimeMonitorRecord {
                id: r.get(0)?,
                name: r.get(1)?,
                url: r.get(2)?,
                expected_status: r.get(3)?,
                interval_secs: r.get(4)?,
                enabled: r.get::<_, i64>(5)? != 0,
                last_status: r.get(6)?,
                last_latency_ms: r.get(7)?,
                ssl_days_left: r.get(8)?,
                last_ok: last_ok_int.map(|v| v != 0),
                last_error: r.get(10)?,
                last_checked_at: r.get(11)?,
                created_at: r.get(12)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn upsert_uptime_monitor(&self, input: &UpsertUptimeMonitorInput) -> AppResult<UptimeMonitorRecord> {
        let name = input.name.trim();
        let url = input.url.trim();
        if name.is_empty() || !(url.starts_with("http://") || url.starts_with("https://")) {
            return Err(AppError::InvalidInput("Valid name and http(s):// URL are required.".into()));
        }
        let id = input
            .id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = Utc::now().timestamp();
        let expected = if input.expected_status <= 0 { 200 } else { input.expected_status };
        let interval = input.interval_secs.clamp(15, 3600);
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO uptime_monitors (id, name, url, expected_status, interval_secs, enabled, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name, url = excluded.url, expected_status = excluded.expected_status,
               interval_secs = excluded.interval_secs, enabled = excluded.enabled",
            params![id, name, url, expected, interval, if input.enabled { 1i64 } else { 0i64 }, now],
        )?;
        Ok(UptimeMonitorRecord {
            id,
            name: name.to_string(),
            url: url.to_string(),
            expected_status: expected,
            interval_secs: interval,
            enabled: input.enabled,
            last_status: None,
            last_latency_ms: None,
            ssl_days_left: None,
            last_ok: None,
            last_error: String::new(),
            last_checked_at: None,
            created_at: now,
        })
    }

    pub fn update_uptime_result(&self, id: &str, res: &UptimeCheckResult) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let now = Utc::now().timestamp();
        conn.execute(
            "UPDATE uptime_monitors SET last_status = ?2, last_latency_ms = ?3, ssl_days_left = ?4, last_ok = ?5, last_error = ?6, last_checked_at = ?7 WHERE id = ?1",
            params![
                id,
                res.status_code,
                res.latency_ms,
                res.ssl_days_left,
                if res.ok { 1i64 } else { 0i64 },
                res.error,
                now
            ],
        )?;
        Ok(())
    }

    pub fn delete_uptime_monitor(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM uptime_monitors WHERE id = ?1", params![id])?;
        Ok(())
    }

    // ─── Encrypted Per-Server Runbook Notes ─────────────────────────────

    pub fn get_server_note(&self, server_id: &str, master_key: &[u8; 32]) -> AppResult<String> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let row: Option<(String, String)> = conn
            .query_row(
                "SELECT content_ct, content_nonce FROM server_notes WHERE server_id = ?1",
                params![server_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        match row {
            Some((ct, nonce)) => decrypt_string(master_key, &ct, &nonce),
            None => Ok(String::new()),
        }
    }

    pub fn save_server_note(
        &self,
        server_id: &str,
        content: &str,
        master_key: &[u8; 32],
    ) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let (ct, nonce) = encrypt_string(master_key, content)?;
        let now = Utc::now().timestamp();
        conn.execute(
            "INSERT INTO server_notes (server_id, content_ct, content_nonce, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(server_id) DO UPDATE SET
               content_ct = excluded.content_ct,
               content_nonce = excluded.content_nonce,
               updated_at = excluded.updated_at",
            params![server_id, ct, nonce, now],
        )?;
        Ok(())
    }

    // ─── MCP Auto-Approve Rules ─────────────────────────────────────────

    pub fn list_mcp_auto_approve_rules(&self) -> AppResult<Vec<McpAutoApproveRule>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, tool_name, pattern, created_at FROM mcp_auto_approve_rules ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(McpAutoApproveRule {
                id: r.get(0)?,
                tool_name: r.get(1)?,
                pattern: r.get(2)?,
                created_at: r.get(3)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn add_mcp_auto_approve_rule(
        &self,
        tool_name: &str,
        pattern: &str,
    ) -> AppResult<McpAutoApproveRule> {
        let t = tool_name.trim();
        let p = pattern.trim();
        if p.is_empty() || p.len() > 200 {
            return Err(AppError::InvalidInput("Pattern must be 1..200 chars.".into()));
        }
        let safe_tool = match t {
            "exec_command" | "sftp_write_file" | "pm2_action" | "*" => t,
            other => return Err(AppError::InvalidInput(format!("Unsupported tool for rule: {other}"))),
        };
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO mcp_auto_approve_rules (id, tool_name, pattern, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![id, safe_tool, p, now],
        )?;
        Ok(McpAutoApproveRule {
            id,
            tool_name: safe_tool.to_string(),
            pattern: p.to_string(),
            created_at: now,
        })
    }

    pub fn delete_mcp_auto_approve_rule(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM mcp_auto_approve_rules WHERE id = ?1", params![id])?;
        Ok(())
    }

    // ─── Encrypted Saved Database Profiles per VPS ──────────────────────

    pub fn list_db_connections(
        &self,
        server_id: &str,
        master_key: &[u8; 32],
    ) -> AppResult<Vec<DbConnectionProfile>> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, server_id, name, engine, host, port, username, password_ct, password_nonce, database_name, docker_container, created_at
             FROM db_connections WHERE server_id = ?1 ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map(params![server_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, u16>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, i64>(11)?,
            ))
        })?;
        let mut out = Vec::new();
        for item in rows {
            let (id, srv_id, name, engine, host, port, username, ct, nonce, database, docker_container, created_at) = item?;
            let password = if !ct.is_empty() && !nonce.is_empty() {
                decrypt_string(master_key, &ct, &nonce).unwrap_or_default()
            } else {
                String::new()
            };
            out.push(DbConnectionProfile {
                id,
                server_id: srv_id,
                name,
                engine,
                host,
                port,
                username,
                password,
                database,
                docker_container,
                created_at,
            });
        }
        Ok(out)
    }

    pub fn upsert_db_connection(
        &self,
        input: &UpsertDbConnectionInput,
        master_key: &[u8; 32],
    ) -> AppResult<DbConnectionProfile> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err(AppError::InvalidInput("Tên kết nối không được để trống.".into()));
        }
        let id = input
            .id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = Utc::now().timestamp();
        let (ct, nonce) = if input.password.is_empty() {
            (String::new(), String::new())
        } else {
            encrypt_string(master_key, &input.password)?
        };
        let host = if input.host.trim().is_empty() { "127.0.0.1" } else { input.host.trim() };
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute(
            "INSERT INTO db_connections (id, server_id, name, engine, host, port, username, password_ct, password_nonce, database_name, docker_container, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name, engine = excluded.engine, host = excluded.host, port = excluded.port,
                username = excluded.username, password_ct = excluded.password_ct, password_nonce = excluded.password_nonce,
                database_name = excluded.database_name, docker_container = excluded.docker_container",
            params![
                id,
                input.server_id,
                name,
                input.engine.trim(),
                host,
                input.port,
                input.username.trim(),
                ct,
                nonce,
                input.database.trim(),
                input.docker_container.trim(),
                now
            ],
        )?;
        Ok(DbConnectionProfile {
            id,
            server_id: input.server_id.clone(),
            name: name.to_string(),
            engine: input.engine.trim().to_string(),
            host: host.to_string(),
            port: input.port,
            username: input.username.trim().to_string(),
            password: input.password.clone(),
            database: input.database.trim().to_string(),
            docker_container: input.docker_container.trim().to_string(),
            created_at: now,
        })
    }

    pub fn delete_db_connection(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|_| AppError::Db("DB lock poisoned".into()))?;
        conn.execute("DELETE FROM db_connections WHERE id = ?1", params![id])?;
        Ok(())
    }
}
