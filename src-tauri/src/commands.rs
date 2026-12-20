use rand::RngCore;
use russh::keys::ssh_key::private::{Ed25519Keypair, KeypairData};
use russh::keys::ssh_key::LineEnding;
use russh::keys::{decode_secret_key, HashAlg, PrivateKey};
use tauri::{AppHandle, Emitter, State};

use crate::error::{AppError, AppResult};
use crate::models::{
    AuditLogRecord, ConfigBackupRecord, ConnectionTestResult, DemoVpsStatus, ExecCommandOutput,
    MetricHistoryPoint, ServerMetrics, ServerRecord, SftpEntry, SnippetRecord, SshKeyRecord,
    UpsertServerInput, UpsertSnippetInput, VaultStatus, WriteFileResult,
};
use crate::modules::{
    agent::{self, AgentStatus},
    ai_ops::{
        self, AiAnalysisResult, AiChatRequest, AiChatResponse, AiSettings, AiToolCall,
        SaveAiSettingsInput,
    },
    alerts::{
        self, AlertChannel, AlertEvent, AlertRule, UpsertAlertChannelInput, UpsertAlertRuleInput,
    },
    backup::{self, BackupJob, BackupRunRecord, UpsertBackupJobInput},
    cloudflare::{self, CloudflareOverview},
    diagnostics::{self, BenchmarkReport, DiagnosticOutput},
    docker::{self, DeployComposeInput, DockerOverview},
    fleet_ops::{self, BatchExecItemResult},
    maintenance::{
        self, CronJob, DiskUsageEntry, PackageStatus, SaveCronJobsInput, SystemMaintenanceInfo,
    },
    mcp_client::{self, McpServerRecord, McpTestResult, UpsertMcpServerInput},
    mcp_server::{McpLocalSelfTestResult, McpLocalServerStatus},
    network::{self, ListeningPort},
    pm2::{self, Pm2Overview},
    proxy::{self, CreateProxySiteInput, ProxyOverview},
    security::{
        self, AddUfwRuleInput, Fail2BanStatus, FirewallActionResult, SecurityAuditReport, UfwStatus,
    },
    ssh_import::{self, SshConfigCandidate},
    systemd::{self, LogQueryResult, SystemdService},
    vault_ops::{self, AppSettings, StorageStats, VaultExportSummary, VaultImportSummary},
};
use crate::monitor::METRICS_BATCH_COMMAND;
use crate::ssh::sftp;
use crate::ssh::tunnel::{CreateTunnelInput, SshTunnelInfo};
use crate::vault::{create_verifier, derive_master_key, generate_salt, verify_key};
use crate::AppState;

// --- Vault Commands ---

#[tauri::command]
pub async fn vault_status(state: State<'_, AppState>) -> AppResult<VaultStatus> {
    let initialized = state.db.get_vault_meta()?.is_some();
    let unlocked = state.vault.is_unlocked();
    Ok(VaultStatus {
        initialized,
        unlocked,
    })
}

async fn hydrate_and_autostart_mcp(state: &AppState, key: &[u8; 32]) {
    if let Ok(cfg) = state.db.get_or_init_mcp_local_config(key) {
        state.mcp_server.configure(&cfg);
        if cfg.auto_start && !state.mcp_server.status().running {
            let _ = state
                .mcp_server
                .start(
                    cfg.port,
                    &cfg.permission_mode,
                    state.db.clone(),
                    state.vault.clone(),
                    state.ssh_pool.clone(),
                    state.monitor.clone(),
                )
                .await;
        }
    }
}

#[tauri::command]
pub async fn vault_setup(
    state: State<'_, AppState>,
    master_password: String,
) -> AppResult<VaultStatus> {
    if master_password.len() < 6 {
        return Err(AppError::InvalidInput(
            "Master password must be at least 6 characters.".into(),
        ));
    }
    if state.db.get_vault_meta()?.is_some() {
        return Err(AppError::VaultAlreadyInitialized);
    }
    let salt = generate_salt();
    let key = derive_master_key(&master_password, &salt)?;
    let (v_ct, v_nonce) = create_verifier(&key)?;
    state.db.init_vault_meta(&salt, &v_ct, &v_nonce)?;
    hydrate_and_autostart_mcp(&state, &key).await;
    state.vault.set_key(key)?;
    state
        .db
        .log_audit(None, "vault.setup", "local", "ok", "Encrypted local vault created");
    Ok(VaultStatus {
        initialized: true,
        unlocked: true,
    })
}

#[tauri::command]
pub async fn vault_unlock(
    state: State<'_, AppState>,
    master_password: String,
) -> AppResult<VaultStatus> {
    let Some((salt, v_ct, v_nonce)) = state.db.get_vault_meta()? else {
        return Err(AppError::VaultNotInitialized);
    };
    let key = derive_master_key(&master_password, &salt)?;
    verify_key(&key, &v_ct, &v_nonce)?;
    state.vault.set_key(key)?;
    if let Ok(k) = state.vault.get_key() {
        hydrate_and_autostart_mcp(&state, &k).await;
    }
    state
        .db
        .log_audit(None, "vault.unlock", "local", "ok", "Vault unlocked");
    Ok(VaultStatus {
        initialized: true,
        unlocked: true,
    })
}

#[tauri::command]
pub async fn vault_lock(state: State<'_, AppState>) -> AppResult<VaultStatus> {
    state.tunnels.stop_all();
    state.terminals.close_all().await;
    state.ssh_pool.disconnect_all().await;
    state.vault.lock();
    state
        .db
        .log_audit(None, "vault.lock", "local", "ok", "Vault locked and sessions closed");
    Ok(VaultStatus {
        initialized: state.db.get_vault_meta()?.is_some(),
        unlocked: false,
    })
}

// --- Server Fleet Commands ---

#[tauri::command]
pub async fn list_servers(state: State<'_, AppState>) -> AppResult<Vec<ServerRecord>> {
    let _ = state.vault.get_key()?;
    let connected = state.ssh_pool.connected_summary().await;
    state.db.list_servers(&connected)
}

#[tauri::command]
pub async fn upsert_server(
    state: State<'_, AppState>,
    input: UpsertServerInput,
) -> AppResult<ServerRecord> {
    let key = state.vault.get_key()?;
    let id = state.db.upsert_server(&input, &key)?;
    state.db.log_audit(
        Some(&id),
        if input.id.is_some() {
            "server.update"
        } else {
            "server.create"
        },
        &format!("{}@{}:{}", input.username, input.host, input.port),
        "ok",
        &format!("Saved server '{}'", input.name),
    );
    let connected = state.ssh_pool.connected_summary().await;
    let servers = state.db.list_servers(&connected)?;
    servers
        .into_iter()
        .find(|s| s.id == id)
        .ok_or_else(|| AppError::NotFound(format!("Server {id}")))
}

#[tauri::command]
pub async fn delete_server(state: State<'_, AppState>, server_id: String) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    state.tunnels.stop_for_server(&server_id);
    state.terminals.close_for_server(&server_id).await;
    state.ssh_pool.disconnect(&server_id).await;
    state.monitor.clear_server(&server_id);
    state.db.delete_server(&server_id)?;
    state.db.log_audit(
        Some(&server_id),
        "server.delete",
        &server_id,
        "ok",
        "Removed server from fleet",
    );
    Ok(())
}

#[tauri::command]
pub async fn test_connection(
    state: State<'_, AppState>,
    server_id: String,
    trust_host_key: bool,
) -> AppResult<ConnectionTestResult> {
    let key = state.vault.get_key()?;
    let res = state
        .ssh_pool
        .connect_or_test(&state.db, &key, &server_id, trust_host_key, false)
        .await?;
    state.db.log_audit(
        Some(&server_id),
        "ssh.test",
        &server_id,
        if res.ok { "ok" } else { "pending" },
        &res.message,
    );
    Ok(res)
}

#[tauri::command]
pub async fn connect_server(
    state: State<'_, AppState>,
    server_id: String,
    trust_host_key: bool,
) -> AppResult<ConnectionTestResult> {
    let key = state.vault.get_key()?;
    let res = state
        .ssh_pool
        .connect_or_test(&state.db, &key, &server_id, trust_host_key, true)
        .await?;
    state.db.log_audit(
        Some(&server_id),
        "ssh.connect",
        &server_id,
        if res.ok { "ok" } else { "pending" },
        &format!("{} ({}ms)", res.message, res.latency_ms),
    );
    Ok(res)
}

#[tauri::command]
pub async fn disconnect_server(state: State<'_, AppState>, server_id: String) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    state.tunnels.stop_for_server(&server_id);
    state.terminals.close_for_server(&server_id).await;
    state.ssh_pool.disconnect(&server_id).await;
    state.monitor.clear_server(&server_id);
    state.db.log_audit(
        Some(&server_id),
        "ssh.disconnect",
        &server_id,
        "ok",
        "Disconnected SSH session",
    );
    Ok(())
}

// --- SSH Key Vault Commands ---

#[tauri::command]
pub async fn list_ssh_keys(state: State<'_, AppState>) -> AppResult<Vec<SshKeyRecord>> {
    let _ = state.vault.get_key()?;
    state.db.list_ssh_keys()
}

#[tauri::command]
pub async fn generate_ssh_key(state: State<'_, AppState>, name: String) -> AppResult<SshKeyRecord> {
    let key = state.vault.get_key()?;
    if name.trim().is_empty() {
        return Err(AppError::InvalidInput("Key name is required.".into()));
    }

    let mut seed = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut seed);
    let kp = Ed25519Keypair::from_seed(&seed);
    let comment = format!("nodepilot-{}", name.trim().replace(' ', "_"));
    let priv_key = PrivateKey::new(KeypairData::Ed25519(kp), comment.as_str())
        .map_err(|e| AppError::Crypto(format!("Key creation failed: {e}")))?;
    let pem = priv_key
        .to_openssh(LineEnding::LF)
        .map_err(|e| AppError::Crypto(format!("OpenSSH key encoding failed: {e}")))?;
    let pub_openssh = priv_key
        .public_key()
        .to_openssh()
        .map_err(|e| AppError::Crypto(format!("Public key encoding failed: {e}")))?;
    let fp = priv_key.public_key().fingerprint(HashAlg::Sha256).to_string();

    let rec = state
        .db
        .insert_ssh_key(&name, "ed25519", &pub_openssh, &pem, None, &fp, &key)?;
    state.db.log_audit(
        None,
        "sshkey.generate",
        &rec.name,
        "ok",
        &format!("Generated Ed25519 key ({fp})"),
    );
    Ok(rec)
}

#[tauri::command]
pub async fn import_ssh_key(
    state: State<'_, AppState>,
    name: String,
    private_key: String,
    passphrase: Option<String>,
) -> AppResult<SshKeyRecord> {
    let key = state.vault.get_key()?;
    if name.trim().is_empty() || private_key.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "Key name and private key PEM are required.".into(),
        ));
    }

    let parsed = decode_secret_key(private_key.trim(), passphrase.as_deref())
        .map_err(|e| AppError::InvalidInput(format!("Invalid SSH private key or passphrase: {e}")))?;
    let key_type = parsed.algorithm().as_str().to_string();
    let pub_openssh = parsed
        .public_key()
        .to_openssh()
        .map_err(|e| AppError::Crypto(format!("Public key export failed: {e}")))?;
    let fp = parsed.public_key().fingerprint(HashAlg::Sha256).to_string();

    let rec = state.db.insert_ssh_key(
        &name,
        &key_type,
        &pub_openssh,
        private_key.trim(),
        passphrase.as_deref(),
        &fp,
        &key,
    )?;
    state.db.log_audit(
        None,
        "sshkey.import",
        &rec.name,
        "ok",
        &format!("Imported {key_type} key ({fp})"),
    );
    Ok(rec)
}

#[tauri::command]
pub async fn delete_ssh_key(state: State<'_, AppState>, key_id: String) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    state.db.delete_ssh_key(&key_id)?;
    state
        .db
        .log_audit(None, "sshkey.delete", &key_id, "ok", "Deleted SSH key from vault");
    Ok(())
}

// --- Monitoring & Quick Exec ---

#[tauri::command]
pub async fn collect_server_metrics(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<ServerMetrics> {
    let master_key = state.vault.get_key()?;
    let output = state
        .ssh_pool
        .exec_command(&server_id, METRICS_BATCH_COMMAND, 12)
        .await?;
    let metrics = state.monitor.parse_and_update(&server_id, &output.stdout);
    let _ = state.db.save_metric_snapshot(&metrics);

    // Phase 4: Evaluate alert rules & dispatch Telegram/Discord/Webhook notifications
    let server_name = state
        .db
        .get_server_secrets(&server_id)
        .map(|s| s.name)
        .unwrap_or_else(|_| metrics.hostname.clone());
    if let Ok(triggered) =
        alerts::evaluate_metrics_against_rules(&state.db, &server_id, &server_name, &metrics)
    {
        if !triggered.is_empty() {
            let channels = state
                .db
                .get_decrypted_alert_channels(&master_key)
                .unwrap_or_default();
            for ev in triggered {
                let _ = app.emit("alert:triggered", &ev);
                if !channels.is_empty() {
                    let ch_clone = channels.clone();
                    let ev_id = ev.id.clone();
                    let title = format!("{} — {}", ev.rule_name, ev.server_name);
                    let msg = ev.message.clone();
                    let (delivered, _) = alerts::dispatch_to_channels(&ch_clone, &title, &msg).await;
                    let _ = state.db.update_alert_event_delivered(&ev_id, delivered);
                }
            }
        }
    }

    Ok(metrics)
}

#[tauri::command]
pub async fn get_metric_history(
    state: State<'_, AppState>,
    server_id: String,
    limit: Option<usize>,
) -> AppResult<Vec<MetricHistoryPoint>> {
    let _ = state.vault.get_key()?;
    state.db.get_metric_history(&server_id, limit.unwrap_or(60))
}

#[tauri::command]
pub async fn exec_quick_command(
    state: State<'_, AppState>,
    server_id: String,
    command: String,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out = state.ssh_pool.exec_command(&server_id, &command, 30).await?;
    state.db.log_audit(
        Some(&server_id),
        "ssh.exec",
        &command.chars().take(120).collect::<String>(),
        if out.exit_code == 0 { "ok" } else { "error" },
        &format!("exit_code={}", out.exit_code),
    );
    Ok(out)
}

// --- Interactive PTY Terminal Commands ---

#[tauri::command]
pub async fn terminal_open(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    cols: u32,
    rows: u32,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let sid = state
        .terminals
        .open_session(app, &state.ssh_pool, &server_id, cols, rows)
        .await?;
    state.db.log_audit(
        Some(&server_id),
        "terminal.open",
        &sid,
        "ok",
        &format!("Opened interactive PTY ({cols}x{rows})"),
    );
    Ok(sid)
}

#[tauri::command]
pub async fn terminal_write(
    state: State<'_, AppState>,
    session_id: String,
    data: String,
) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    state.terminals.write(&session_id, &data).await
}

#[tauri::command]
pub async fn terminal_resize(
    state: State<'_, AppState>,
    session_id: String,
    cols: u32,
    rows: u32,
) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    state.terminals.resize(&session_id, cols, rows).await
}

#[tauri::command]
pub async fn terminal_close(state: State<'_, AppState>, session_id: String) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    state.terminals.close(&session_id).await;
    Ok(())
}

// --- SFTP File Manager & Config Time-Machine ---

#[tauri::command]
pub async fn sftp_list_dir(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
) -> AppResult<Vec<SftpEntry>> {
    let _ = state.vault.get_key()?;
    sftp::list_dir(&state.ssh_pool, &server_id, &path).await
}

#[tauri::command]
pub async fn sftp_read_file(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    sftp::read_text_file(&state.ssh_pool, &server_id, &path).await
}

#[tauri::command]
pub async fn sftp_read_file_base64(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    sftp::read_file_base64(&state.ssh_pool, &server_id, &path).await
}

#[tauri::command]
pub async fn sftp_upload_path(
    state: State<'_, AppState>,
    server_id: String,
    local_path: String,
    remote_dir: String,
) -> AppResult<sftp::UploadPathResult> {
    let _ = state.vault.get_key()?;
    let res = sftp::upload_path(&state.ssh_pool, &server_id, &local_path, &remote_dir).await?;
    state.db.log_audit(
        Some(&server_id),
        "sftp.upload",
        &remote_dir,
        "ok",
        &format!("Uploaded {} file(s), {} bytes", res.files_count, res.total_bytes),
    );
    Ok(res)
}

#[tauri::command]
pub async fn sftp_write_file(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
    content: String,
    backup_note: Option<String>,
) -> AppResult<WriteFileResult> {
    let _ = state.vault.get_key()?;
    let res = sftp::write_text_file_with_backup(
        &state.ssh_pool,
        &state.db,
        &server_id,
        &path,
        &content,
        backup_note.as_deref().unwrap_or(""),
    )
    .await?;
    state.db.log_audit(
        Some(&server_id),
        "sftp.write",
        &path,
        "ok",
        &format!(
            "Saved {} bytes (backup_id={})",
            content.len(),
            res.backup_id.as_deref().unwrap_or("unchanged")
        ),
    );
    Ok(res)
}

#[tauri::command]
pub async fn sftp_mkdir(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    sftp::mkdir(&state.ssh_pool, &server_id, &path).await?;
    state
        .db
        .log_audit(Some(&server_id), "sftp.mkdir", &path, "ok", "Created directory");
    Ok(())
}

#[tauri::command]
pub async fn sftp_rename(
    state: State<'_, AppState>,
    server_id: String,
    old_path: String,
    new_path: String,
) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    sftp::rename(&state.ssh_pool, &server_id, &old_path, &new_path).await?;
    state.db.log_audit(
        Some(&server_id),
        "sftp.rename",
        &old_path,
        "ok",
        &format!("Renamed to {new_path}"),
    );
    Ok(())
}

#[tauri::command]
pub async fn sftp_delete(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
    is_dir: bool,
) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    sftp::delete_entry(&state.ssh_pool, &server_id, &path, is_dir).await?;
    state.db.log_audit(
        Some(&server_id),
        "sftp.delete",
        &path,
        "ok",
        if is_dir { "Deleted directory" } else { "Deleted file" },
    );
    Ok(())
}

#[tauri::command]
pub async fn sftp_chmod(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
    mode_octal: String,
) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    sftp::chmod(&state.ssh_pool, &server_id, &path, &mode_octal).await?;
    state.db.log_audit(
        Some(&server_id),
        "sftp.chmod",
        &path,
        "ok",
        &format!("Set permissions to {mode_octal}"),
    );
    Ok(())
}

#[tauri::command]
pub async fn sftp_upload_file(
    state: State<'_, AppState>,
    server_id: String,
    local_path: String,
    remote_path: String,
) -> AppResult<u64> {
    let _ = state.vault.get_key()?;
    let bytes = sftp::upload_file(&state.ssh_pool, &server_id, &local_path, &remote_path).await?;
    state.db.log_audit(
        Some(&server_id),
        "sftp.upload",
        &remote_path,
        "ok",
        &format!("Uploaded {bytes} bytes from {local_path}"),
    );
    Ok(bytes)
}

#[tauri::command]
pub async fn sftp_download_file(
    state: State<'_, AppState>,
    server_id: String,
    remote_path: String,
    local_path: String,
) -> AppResult<u64> {
    let _ = state.vault.get_key()?;
    let bytes = sftp::download_file(&state.ssh_pool, &server_id, &remote_path, &local_path).await?;
    state.db.log_audit(
        Some(&server_id),
        "sftp.download",
        &remote_path,
        "ok",
        &format!("Downloaded {bytes} bytes to {local_path}"),
    );
    Ok(bytes)
}

#[tauri::command]
pub async fn list_config_backups(
    state: State<'_, AppState>,
    server_id: String,
    remote_path: Option<String>,
) -> AppResult<Vec<ConfigBackupRecord>> {
    let _ = state.vault.get_key()?;
    state
        .db
        .list_config_backups(&server_id, remote_path.as_deref())
}

#[tauri::command]
pub async fn restore_config_backup(state: State<'_, AppState>, backup_id: String) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    let backup = state.db.get_config_backup(&backup_id)?;
    sftp::write_text_file_with_backup(
        &state.ssh_pool,
        &state.db,
        &backup.server_id,
        &backup.remote_path,
        &backup.content,
        &format!("Auto-backup before rollback to {}", &backup.id[..8]),
    )
    .await?;
    state.db.log_audit(
        Some(&backup.server_id),
        "config.restore",
        &backup.remote_path,
        "ok",
        &format!("Restored snapshot {}", &backup.id[..8]),
    );
    Ok(())
}

// --- Snippets & Audit Logs ---

#[tauri::command]
pub async fn list_snippets(state: State<'_, AppState>) -> AppResult<Vec<SnippetRecord>> {
    let _ = state.vault.get_key()?;
    state.db.list_snippets()
}

#[tauri::command]
pub async fn upsert_snippet(
    state: State<'_, AppState>,
    input: UpsertSnippetInput,
) -> AppResult<SnippetRecord> {
    let _ = state.vault.get_key()?;
    state.db.upsert_snippet(&input)
}

#[tauri::command]
pub async fn delete_snippet(state: State<'_, AppState>, snippet_id: String) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    state.db.delete_snippet(&snippet_id)
}

#[tauri::command]
pub async fn list_audit_logs(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> AppResult<Vec<AuditLogRecord>> {
    let _ = state.vault.get_key()?;
    state.db.list_audit_logs(limit.unwrap_or(100))
}

// --- Built-in Local Demo VPS ---

#[tauri::command]
pub async fn demo_vps_status(state: State<'_, AppState>) -> AppResult<DemoVpsStatus> {
    Ok(state.demo_vps.status().await)
}

#[tauri::command]
pub async fn start_demo_vps(state: State<'_, AppState>) -> AppResult<DemoVpsStatus> {
    let key = state.vault.get_key()?;
    let connected = state.ssh_pool.connected_summary().await;
    let existing_demo_id = state
        .db
        .list_servers(&connected)?
        .into_iter()
        .find(|s| s.name == "Demo Ubuntu VPS (Local)" && s.host == "127.0.0.1")
        .map(|s| s.id);

    let db = &state.db;
    let status = state
        .demo_vps
        .start(|port, password| {
            let id = db.upsert_server(
                &UpsertServerInput {
                    id: existing_demo_id,
                    name: "Demo Ubuntu VPS (Local)".into(),
                    group_name: "Sandbox".into(),
                    tags: vec!["demo".into(), "ubuntu-24.04".into(), "local".into()],
                    host: "127.0.0.1".into(),
                    port,
                    username: "root".into(),
                    auth_type: "password".into(),
                    password: Some(password.to_string()),
                    private_key: None,
                    passphrase: None,
                    ssh_key_id: None,
                    jump_server_id: None,
                    notes: "Built-in local SSH/SFTP simulator for safe NodePilot testing."
                        .into(),
                },
                &key,
            )?;
            // Reset stored fingerprint because ephemeral demo host key changes on restart
            let _ = db.update_server_host_meta(&id, Some(""), None);
            Ok(id)
        })
        .await?;

    state.db.log_audit(
        status.server_id.as_deref(),
        "demo.start",
        &format!("127.0.0.1:{}", status.port),
        "ok",
        "Started built-in Local Demo Ubuntu SSH/SFTP VPS",
    );
    Ok(status)
}

#[tauri::command]
pub async fn stop_demo_vps(state: State<'_, AppState>) -> AppResult<DemoVpsStatus> {
    if let Some(sid) = state.demo_vps.stop().await {
        state.terminals.close_for_server(&sid).await;
        state.ssh_pool.disconnect(&sid).await;
        state.monitor.clear_server(&sid);
    }
    state
        .db
        .log_audit(None, "demo.stop", "127.0.0.1", "ok", "Stopped Local Demo VPS");
    Ok(state.demo_vps.status().await)
}

// ============================================================================
// Phase 2: Systemd Services, Log Center, Ports, UFW, Fail2Ban, Audit, Maintenance
// ============================================================================

#[tauri::command]
pub async fn systemd_list_services(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<Vec<SystemdService>> {
    let _ = state.vault.get_key()?;
    systemd::list_services(&state.ssh_pool, &server_id).await
}

#[tauri::command]
pub async fn systemd_control_service(
    state: State<'_, AppState>,
    server_id: String,
    unit: String,
    action: String,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let msg = systemd::control_service(&state.ssh_pool, &server_id, &unit, &action).await?;
    state.db.log_audit(
        Some(&server_id),
        &format!("systemd.{action}"),
        &unit,
        "ok",
        &msg,
    );
    Ok(msg)
}

#[tauri::command]
pub async fn systemd_get_unit_file(
    state: State<'_, AppState>,
    server_id: String,
    unit: String,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    systemd::get_unit_file(&state.ssh_pool, &server_id, &unit).await
}

#[tauri::command]
pub async fn logs_query_journal(
    state: State<'_, AppState>,
    server_id: String,
    unit: Option<String>,
    lines: Option<u32>,
    priority: Option<String>,
    grep: Option<String>,
) -> AppResult<LogQueryResult> {
    let _ = state.vault.get_key()?;
    systemd::query_journal_logs(
        &state.ssh_pool,
        &server_id,
        unit.as_deref(),
        lines.unwrap_or(100),
        priority.as_deref(),
        grep.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn logs_tail_file(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
    lines: Option<u32>,
    grep: Option<String>,
) -> AppResult<LogQueryResult> {
    let _ = state.vault.get_key()?;
    systemd::tail_log_file(
        &state.ssh_pool,
        &server_id,
        &path,
        lines.unwrap_or(100),
        grep.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn network_list_ports(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<Vec<ListeningPort>> {
    let _ = state.vault.get_key()?;
    network::list_listening_ports(&state.ssh_pool, &server_id).await
}

#[tauri::command]
pub async fn security_ufw_status(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<UfwStatus> {
    let _ = state.vault.get_key()?;
    security::get_ufw_status(&state.ssh_pool, &server_id).await
}

#[tauri::command]
pub async fn security_ufw_set_enabled(
    state: State<'_, AppState>,
    server_id: String,
    enable: bool,
    anti_lockout: bool,
) -> AppResult<FirewallActionResult> {
    let _ = state.vault.get_key()?;
    let res = security::set_ufw_enabled(&state.ssh_pool, &server_id, enable, anti_lockout).await?;
    state.db.log_audit(
        Some(&server_id),
        if enable { "ufw.enable" } else { "ufw.disable" },
        "ufw",
        "ok",
        &res.message,
    );
    Ok(res)
}

#[tauri::command]
pub async fn security_ufw_add_rule(
    state: State<'_, AppState>,
    server_id: String,
    input: AddUfwRuleInput,
) -> AppResult<FirewallActionResult> {
    let _ = state.vault.get_key()?;
    let res = security::add_ufw_rule(&state.ssh_pool, &server_id, &input).await?;
    state.db.log_audit(
        Some(&server_id),
        "ufw.add_rule",
        &format!("{} {}/{}", input.action, input.port, input.protocol),
        "ok",
        &res.message,
    );
    Ok(res)
}

#[tauri::command]
pub async fn security_ufw_delete_rule(
    state: State<'_, AppState>,
    server_id: String,
    rule_number: u32,
    anti_lockout: bool,
) -> AppResult<FirewallActionResult> {
    let _ = state.vault.get_key()?;
    let res =
        security::delete_ufw_rule(&state.ssh_pool, &server_id, rule_number, anti_lockout).await?;
    state.db.log_audit(
        Some(&server_id),
        "ufw.delete_rule",
        &format!("#{rule_number}"),
        "ok",
        &res.message,
    );
    Ok(res)
}

#[tauri::command]
pub async fn security_ufw_confirm_keep(
    state: State<'_, AppState>,
    server_id: String,
    token: String,
) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    security::confirm_firewall_keep(&state.ssh_pool, &server_id, &token).await?;
    state.db.log_audit(
        Some(&server_id),
        "ufw.confirm",
        &token,
        "ok",
        "Confirmed SSH connectivity — anti-lockout rollback cancelled",
    );
    Ok(())
}

#[tauri::command]
pub async fn security_fail2ban_status(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<Fail2BanStatus> {
    let _ = state.vault.get_key()?;
    security::get_fail2ban_status(&state.ssh_pool, &server_id).await
}

#[tauri::command]
pub async fn security_fail2ban_action(
    state: State<'_, AppState>,
    server_id: String,
    jail: String,
    ip: String,
    action: String,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let msg = security::fail2ban_ip_action(&state.ssh_pool, &server_id, &jail, &ip, &action).await?;
    state.db.log_audit(
        Some(&server_id),
        &format!("fail2ban.{action}"),
        &format!("{jail}:{ip}"),
        "ok",
        &msg,
    );
    Ok(msg)
}

#[tauri::command]
pub async fn security_run_audit(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<SecurityAuditReport> {
    let _ = state.vault.get_key()?;
    let report = security::run_security_audit(&state.ssh_pool, &server_id).await?;
    state.db.log_audit(
        Some(&server_id),
        "security.audit",
        &server_id,
        "ok",
        &format!("Audit score: {}/100 (Grade {})", report.score, report.grade),
    );
    Ok(report)
}

#[tauri::command]
pub async fn maint_list_cron(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<Vec<CronJob>> {
    let _ = state.vault.get_key()?;
    maintenance::list_cron_jobs(&state.ssh_pool, &server_id).await
}

#[tauri::command]
pub async fn maint_save_cron(
    state: State<'_, AppState>,
    server_id: String,
    input: SaveCronJobsInput,
) -> AppResult<Vec<CronJob>> {
    let _ = state.vault.get_key()?;
    let jobs = maintenance::save_cron_jobs(&state.ssh_pool, &server_id, &input.jobs).await?;
    state.db.log_audit(
        Some(&server_id),
        "cron.save",
        "crontab",
        "ok",
        &format!("Saved {} cron job(s)", jobs.len()),
    );
    Ok(jobs)
}

#[tauri::command]
pub async fn maint_run_cron_now(
    state: State<'_, AppState>,
    server_id: String,
    command: String,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out = maintenance::run_cron_now(&state.ssh_pool, &server_id, &command).await?;
    state.db.log_audit(
        Some(&server_id),
        "cron.run_now",
        &command.chars().take(100).collect::<String>(),
        if out.exit_code == 0 { "ok" } else { "error" },
        &format!("exit_code={}", out.exit_code),
    );
    Ok(out)
}

#[tauri::command]
pub async fn maint_list_packages(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<PackageStatus> {
    let _ = state.vault.get_key()?;
    maintenance::list_packages(&state.ssh_pool, &server_id).await
}

#[tauri::command]
pub async fn maint_upgrade_packages(
    state: State<'_, AppState>,
    server_id: String,
    refresh_only: bool,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out = maintenance::upgrade_packages(&state.ssh_pool, &server_id, refresh_only).await?;
    state.db.log_audit(
        Some(&server_id),
        if refresh_only {
            "pkg.refresh"
        } else {
            "pkg.upgrade"
        },
        &server_id,
        if out.exit_code == 0 { "ok" } else { "error" },
        &format!("exit_code={}", out.exit_code),
    );
    Ok(out)
}

#[tauri::command]
pub async fn maint_disk_usage(
    state: State<'_, AppState>,
    server_id: String,
    path: String,
) -> AppResult<Vec<DiskUsageEntry>> {
    let _ = state.vault.get_key()?;
    maintenance::analyze_disk_usage(&state.ssh_pool, &server_id, &path).await
}

#[tauri::command]
pub async fn maint_get_info(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<SystemMaintenanceInfo> {
    let _ = state.vault.get_key()?;
    maintenance::get_maintenance_info(&state.ssh_pool, &server_id).await
}

#[tauri::command]
pub async fn maint_set_hostname(
    state: State<'_, AppState>,
    server_id: String,
    hostname: String,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let msg = maintenance::set_hostname(&state.ssh_pool, &server_id, &hostname).await?;
    state
        .db
        .log_audit(Some(&server_id), "sys.hostname", &hostname, "ok", &msg);
    Ok(msg)
}

#[tauri::command]
pub async fn maint_set_timezone(
    state: State<'_, AppState>,
    server_id: String,
    timezone: String,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let msg = maintenance::set_timezone(&state.ssh_pool, &server_id, &timezone).await?;
    state
        .db
        .log_audit(Some(&server_id), "sys.timezone", &timezone, "ok", &msg);
    Ok(msg)
}

#[tauri::command]
pub async fn maint_create_swap(
    state: State<'_, AppState>,
    server_id: String,
    size_gb: u32,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let msg = maintenance::create_swapfile(&state.ssh_pool, &server_id, size_gb).await?;
    state.db.log_audit(
        Some(&server_id),
        "sys.swap_create",
        "/swapfile",
        "ok",
        &msg,
    );
    Ok(msg)
}

// ============================================================================
// Phase 3: Docker & Compose, Nginx Proxy & SSL, Backups, Multi-VPS Batch Exec
// ============================================================================

#[tauri::command]
pub async fn docker_overview(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<DockerOverview> {
    let _ = state.vault.get_key()?;
    docker::get_overview(&state.ssh_pool, &server_id).await
}

#[tauri::command]
pub async fn docker_container_action(
    state: State<'_, AppState>,
    server_id: String,
    container_id: String,
    action: String,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let msg = docker::container_action(&state.ssh_pool, &server_id, &container_id, &action).await?;
    state.db.log_audit(
        Some(&server_id),
        &format!("docker.{action}"),
        &container_id,
        "ok",
        &msg,
    );
    Ok(msg)
}

#[tauri::command]
pub async fn docker_container_logs(
    state: State<'_, AppState>,
    server_id: String,
    container_id: String,
    tail: Option<u32>,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    docker::container_logs(&state.ssh_pool, &server_id, &container_id, tail.unwrap_or(120)).await
}

#[tauri::command]
pub async fn docker_pull_image(
    state: State<'_, AppState>,
    server_id: String,
    image: String,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out = docker::pull_image(&state.ssh_pool, &server_id, &image).await?;
    state.db.log_audit(
        Some(&server_id),
        "docker.pull",
        &image,
        if out.exit_code == 0 { "ok" } else { "error" },
        &format!("exit_code={}", out.exit_code),
    );
    Ok(out)
}

#[tauri::command]
pub async fn docker_remove_image(
    state: State<'_, AppState>,
    server_id: String,
    image_id: String,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let msg = docker::remove_image(&state.ssh_pool, &server_id, &image_id).await?;
    state
        .db
        .log_audit(Some(&server_id), "docker.rmi", &image_id, "ok", &msg);
    Ok(msg)
}

#[tauri::command]
pub async fn docker_prune_system(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out = docker::prune_system(&state.ssh_pool, &server_id).await?;
    state.db.log_audit(
        Some(&server_id),
        "docker.prune",
        &server_id,
        if out.exit_code == 0 { "ok" } else { "error" },
        "Ran docker system prune -f",
    );
    Ok(out)
}

#[tauri::command]
pub async fn docker_deploy_compose(
    state: State<'_, AppState>,
    server_id: String,
    input: DeployComposeInput,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out = docker::deploy_compose_stack(&state.ssh_pool, &server_id, &input).await?;
    state.db.log_audit(
        Some(&server_id),
        "docker.compose_deploy",
        &input.stack_name,
        if out.exit_code == 0 { "ok" } else { "error" },
        &format!("exit_code={}", out.exit_code),
    );
    Ok(out)
}

#[tauri::command]
pub async fn docker_compose_action(
    state: State<'_, AppState>,
    server_id: String,
    stack_name: String,
    config_file: String,
    action: String,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out =
        docker::compose_stack_action(&state.ssh_pool, &server_id, &stack_name, &config_file, &action)
            .await?;
    state.db.log_audit(
        Some(&server_id),
        &format!("docker.compose_{action}"),
        &stack_name,
        if out.exit_code == 0 { "ok" } else { "error" },
        &format!("exit_code={}", out.exit_code),
    );
    Ok(out)
}

#[tauri::command]
pub async fn proxy_overview(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<ProxyOverview> {
    let _ = state.vault.get_key()?;
    proxy::get_overview(&state.ssh_pool, &server_id).await
}

#[tauri::command]
pub async fn proxy_save_site(
    state: State<'_, AppState>,
    server_id: String,
    input: CreateProxySiteInput,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out = proxy::create_or_update_site(&state.ssh_pool, &state.db, &server_id, &input).await?;
    state.db.log_audit(
        Some(&server_id),
        "nginx.save_site",
        &input.domain,
        "ok",
        &format!("Configured site '{}' -> {}", input.site_name, input.upstream_url),
    );
    Ok(out)
}

#[tauri::command]
pub async fn proxy_toggle_site(
    state: State<'_, AppState>,
    server_id: String,
    site_name: String,
    enable: bool,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let msg = proxy::toggle_site(&state.ssh_pool, &server_id, &site_name, enable).await?;
    state.db.log_audit(
        Some(&server_id),
        if enable { "nginx.enable" } else { "nginx.disable" },
        &site_name,
        "ok",
        &msg,
    );
    Ok(msg)
}

#[tauri::command]
pub async fn proxy_delete_site(
    state: State<'_, AppState>,
    server_id: String,
    site_name: String,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let msg = proxy::delete_site(&state.ssh_pool, &server_id, &site_name).await?;
    state
        .db
        .log_audit(Some(&server_id), "nginx.delete", &site_name, "ok", &msg);
    Ok(msg)
}

#[tauri::command]
pub async fn proxy_test_reload(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out = proxy::test_and_reload_nginx(&state.ssh_pool, &server_id).await?;
    state.db.log_audit(
        Some(&server_id),
        "nginx.reload",
        "nginx",
        if out.exit_code == 0 { "ok" } else { "error" },
        &format!("exit_code={}", out.exit_code),
    );
    Ok(out)
}

#[tauri::command]
pub async fn proxy_issue_ssl(
    state: State<'_, AppState>,
    server_id: String,
    domain: String,
    email: String,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out = proxy::issue_ssl_cert(&state.ssh_pool, &server_id, &domain, &email).await?;
    state.db.log_audit(
        Some(&server_id),
        "ssl.issue",
        &domain,
        if out.exit_code == 0 { "ok" } else { "error" },
        &format!("certbot exit_code={}", out.exit_code),
    );
    Ok(out)
}

#[tauri::command]
pub async fn proxy_renew_ssl(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out = proxy::renew_ssl_certs(&state.ssh_pool, &server_id).await?;
    state.db.log_audit(
        Some(&server_id),
        "ssl.renew",
        "certbot",
        if out.exit_code == 0 { "ok" } else { "error" },
        &format!("certbot renew exit_code={}", out.exit_code),
    );
    Ok(out)
}

// --- Cloudflare Tunnel (cloudflared) ---

#[tauri::command]
pub async fn cf_tunnel_overview(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<CloudflareOverview> {
    let _ = state.vault.get_key()?;
    cloudflare::get_overview(&state.ssh_pool, &server_id).await
}

#[tauri::command]
pub async fn cf_tunnel_install_binary(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out = cloudflare::install_binary(&state.ssh_pool, &server_id).await?;
    state.db.log_audit(
        Some(&server_id),
        "cf_tunnel.install",
        "cloudflared",
        if out.exit_code == 0 { "ok" } else { "error" },
        &format!("install exit_code={}", out.exit_code),
    );
    Ok(out)
}

#[tauri::command]
pub async fn cf_tunnel_setup_token(
    state: State<'_, AppState>,
    server_id: String,
    token: String,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out = cloudflare::setup_token_service(&state.ssh_pool, &server_id, &token).await?;
    state.db.log_audit(
        Some(&server_id),
        "cf_tunnel.setup_token",
        "cloudflared.service",
        if out.exit_code == 0 { "ok" } else { "error" },
        "Installed cloudflared token service",
    );
    Ok(out)
}

#[tauri::command]
pub async fn cf_tunnel_control(
    state: State<'_, AppState>,
    server_id: String,
    action: String,
    docker_container: Option<String>,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let msg = cloudflare::control_service(
        &state.ssh_pool,
        &server_id,
        &action,
        docker_container.as_deref(),
    )
    .await?;
    state.db.log_audit(
        Some(&server_id),
        &format!("cf_tunnel.{action}"),
        docker_container.as_deref().unwrap_or("cloudflared.service"),
        "ok",
        &msg,
    );
    Ok(msg)
}

#[tauri::command]
pub async fn cf_tunnel_save_config(
    state: State<'_, AppState>,
    server_id: String,
    config_path: String,
    content: String,
) -> AppResult<ExecCommandOutput> {
    let _ = state.vault.get_key()?;
    let out = cloudflare::save_config_yaml(
        &state.ssh_pool,
        &state.db,
        &server_id,
        &config_path,
        &content,
    )
    .await?;
    state.db.log_audit(
        Some(&server_id),
        "cf_tunnel.save_config",
        &config_path,
        if out.exit_code == 0 { "ok" } else { "error" },
        "Saved and validated cloudflared config.yml",
    );
    Ok(out)
}

#[tauri::command]
pub async fn cf_tunnel_logs(
    state: State<'_, AppState>,
    server_id: String,
    docker_container: Option<String>,
    lines: u32,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    cloudflare::get_logs(&state.ssh_pool, &server_id, docker_container.as_deref(), lines).await
}

#[tauri::command]
pub async fn backup_list_jobs(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<Vec<BackupJob>> {
    let _ = state.vault.get_key()?;
    state.db.list_backup_jobs(&server_id)
}

#[tauri::command]
pub async fn backup_upsert_job(
    state: State<'_, AppState>,
    input: UpsertBackupJobInput,
) -> AppResult<BackupJob> {
    let _ = state.vault.get_key()?;
    let job = state.db.upsert_backup_job(&input)?;
    state.db.log_audit(
        Some(&job.server_id),
        "backup.save_job",
        &job.name,
        "ok",
        &format!("{} -> {}", job.kind, job.source_target),
    );
    Ok(job)
}

#[tauri::command]
pub async fn backup_delete_job(state: State<'_, AppState>, job_id: String) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    state.db.delete_backup_job(&job_id)
}

#[tauri::command]
pub async fn backup_run_job(
    state: State<'_, AppState>,
    job_id: String,
) -> AppResult<BackupRunRecord> {
    let _ = state.vault.get_key()?;
    let job = state.db.get_backup_job(&job_id)?;
    let run = backup::run_backup_job(&state.ssh_pool, &state.db, &job).await?;
    state.db.log_audit(
        Some(&job.server_id),
        "backup.run",
        &run.archive_path,
        &run.status,
        &format!("{} bytes in {}ms", run.size_bytes, run.duration_ms),
    );
    Ok(run)
}

#[tauri::command]
pub async fn backup_list_runs(
    state: State<'_, AppState>,
    server_id: String,
    limit: Option<usize>,
) -> AppResult<Vec<BackupRunRecord>> {
    let _ = state.vault.get_key()?;
    state.db.list_backup_runs(&server_id, limit.unwrap_or(40))
}

#[tauri::command]
pub async fn backup_restore_run(state: State<'_, AppState>, run_id: String) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let run = state.db.get_backup_run(&run_id)?;
    let job = state.db.get_backup_job(&run.job_id)?;
    let msg = backup::restore_backup_run(&state.ssh_pool, &job, &run).await?;
    state.db.log_audit(
        Some(&run.server_id),
        "backup.restore",
        &run.archive_path,
        "ok",
        &msg,
    );
    Ok(msg)
}

#[tauri::command]
pub async fn fleet_batch_exec(
    state: State<'_, AppState>,
    server_ids: Vec<String>,
    command: String,
) -> AppResult<Vec<BatchExecItemResult>> {
    let _ = state.vault.get_key()?;
    let connected = state.ssh_pool.connected_summary().await;
    let servers = state.db.list_servers(&connected)?;
    let targets: Vec<(String, String)> = server_ids
        .into_iter()
        .filter_map(|id| {
            servers
                .iter()
                .find(|s| s.id == id)
                .map(|s| (s.id.clone(), s.name.clone()))
        })
        .collect();
    let count = targets.len();
    let results = fleet_ops::batch_exec_across_fleet(&state.ssh_pool, targets, &command, 45).await?;
    state.db.log_audit(
        None,
        "fleet.batch_exec",
        &format!("{count} server(s)"),
        "ok",
        &command.chars().take(120).collect::<String>(),
    );
    Ok(results)
}

// ============================================================================
// Phase 4: Alerting Engine, Benchmarks & Diagnostics, AI Ops, Lightweight Agent
// ============================================================================

#[tauri::command]
pub async fn alerts_list_channels(state: State<'_, AppState>) -> AppResult<Vec<AlertChannel>> {
    let _ = state.vault.get_key()?;
    state.db.list_alert_channels()
}

#[tauri::command]
pub async fn alerts_upsert_channel(
    state: State<'_, AppState>,
    input: UpsertAlertChannelInput,
) -> AppResult<AlertChannel> {
    let key = state.vault.get_key()?;
    let ch = state.db.upsert_alert_channel(&input, &key)?;
    state.db.log_audit(
        None,
        "alerts.save_channel",
        &ch.name,
        "ok",
        &format!("Saved {} channel", ch.kind),
    );
    Ok(ch)
}

#[tauri::command]
pub async fn alerts_delete_channel(state: State<'_, AppState>, channel_id: String) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    state.db.delete_alert_channel(&channel_id)
}

#[tauri::command]
pub async fn alerts_test_channel(
    state: State<'_, AppState>,
    channel_id: String,
) -> AppResult<String> {
    let key = state.vault.get_key()?;
    let channels = state.db.get_decrypted_alert_channels(&key)?;
    let ch = channels
        .into_iter()
        .find(|c| c.id == channel_id)
        .ok_or_else(|| AppError::NotFound(format!("Alert channel {channel_id}")))?;
    alerts::send_test_channel(&ch).await
}

#[tauri::command]
pub async fn alerts_list_rules(state: State<'_, AppState>) -> AppResult<Vec<AlertRule>> {
    let _ = state.vault.get_key()?;
    state.db.list_alert_rules()
}

#[tauri::command]
pub async fn alerts_upsert_rule(
    state: State<'_, AppState>,
    input: UpsertAlertRuleInput,
) -> AppResult<AlertRule> {
    let _ = state.vault.get_key()?;
    let rule = state.db.upsert_alert_rule(&input)?;
    state.db.log_audit(
        None,
        "alerts.save_rule",
        &rule.name,
        "ok",
        &format!("{} >= {}", rule.metric, rule.threshold),
    );
    Ok(rule)
}

#[tauri::command]
pub async fn alerts_delete_rule(state: State<'_, AppState>, rule_id: String) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    state.db.delete_alert_rule(&rule_id)
}

#[tauri::command]
pub async fn alerts_list_events(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> AppResult<Vec<AlertEvent>> {
    let _ = state.vault.get_key()?;
    state.db.list_alert_events(limit.unwrap_or(50))
}

#[tauri::command]
pub async fn diag_run_benchmark(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<BenchmarkReport> {
    let _ = state.vault.get_key()?;
    let rep = diagnostics::run_benchmark(&state.ssh_pool, &server_id).await?;
    state.db.log_audit(
        Some(&server_id),
        "diag.benchmark",
        &server_id,
        "ok",
        &format!(
            "Disk W/R: {:.0}/{:.0} MB/s, SHA256: {}ms",
            rep.disk_write_mbps, rep.disk_read_mbps, rep.cpu_hash_ms
        ),
    );
    Ok(rep)
}

#[tauri::command]
pub async fn diag_run_network_tool(
    state: State<'_, AppState>,
    server_id: String,
    tool: String,
    target: String,
) -> AppResult<DiagnosticOutput> {
    let _ = state.vault.get_key()?;
    diagnostics::run_network_diagnostic(&state.ssh_pool, &server_id, &tool, &target).await
}

#[tauri::command]
pub async fn ai_get_settings(state: State<'_, AppState>) -> AppResult<AiSettings> {
    let key = state.vault.get_key()?;
    let (settings, _) = state.db.get_ai_settings(&key)?;
    Ok(settings)
}

#[tauri::command]
pub async fn ai_save_settings(
    state: State<'_, AppState>,
    input: SaveAiSettingsInput,
) -> AppResult<AiSettings> {
    let key = state.vault.get_key()?;
    let saved = state.db.save_ai_settings(&input, &key)?;
    state.db.log_audit(
        None,
        "ai.settings",
        &saved.provider,
        "ok",
        &format!("Configured AI model '{}'", saved.model),
    );
    Ok(saved)
}

#[tauri::command]
pub async fn ai_gather_vps_context(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    ai_ops::gather_vps_error_context(&state.ssh_pool, &server_id).await
}

#[tauri::command]
pub async fn ai_analyze_logs(
    state: State<'_, AppState>,
    logs: String,
    question: String,
) -> AppResult<AiAnalysisResult> {
    let key = state.vault.get_key()?;
    let (settings, api_key) = state.db.get_ai_settings(&key)?;
    ai_ops::analyze_logs(&settings, api_key.as_deref(), &logs, &question).await
}

#[tauri::command]
pub async fn ai_chat(
    state: State<'_, AppState>,
    request: AiChatRequest,
) -> AppResult<AiChatResponse> {
    let key = state.vault.get_key()?;
    let (settings, api_key) = state.db.get_ai_settings(&key)?;
    ai_ops::run_ai_chat(
        &settings,
        api_key.as_deref(),
        &key,
        &state.db,
        &state.ssh_pool,
        &state.monitor,
        &request,
    )
    .await
}

#[tauri::command]
pub async fn ai_execute_tool(
    state: State<'_, AppState>,
    server_id: Option<String>,
    tool_call: AiToolCall,
) -> AppResult<String> {
    let key = state.vault.get_key()?;
    ai_ops::execute_single_tool(
        &tool_call,
        server_id.as_deref(),
        &key,
        &state.db,
        &state.ssh_pool,
        &state.monitor,
    )
    .await
}

// --- MCP Client (External Stdio & HTTP MCP Servers) ---

#[tauri::command]
pub async fn mcp_list_servers(state: State<'_, AppState>) -> AppResult<Vec<McpServerRecord>> {
    let _ = state.vault.get_key()?;
    state.db.list_mcp_servers()
}

#[tauri::command]
pub async fn mcp_upsert_server(
    state: State<'_, AppState>,
    input: UpsertMcpServerInput,
) -> AppResult<McpServerRecord> {
    let key = state.vault.get_key()?;
    let rec = state.db.upsert_mcp_server(&input, &key)?;
    state.db.log_audit(
        None,
        "mcp_client.save",
        &rec.name,
        "ok",
        &format!("transport={}", rec.transport),
    );
    Ok(rec)
}

#[tauri::command]
pub async fn mcp_delete_server(state: State<'_, AppState>, server_id: String) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    state.db.delete_mcp_server(&server_id)?;
    state
        .db
        .log_audit(None, "mcp_client.delete", &server_id, "ok", "Deleted MCP server");
    Ok(())
}

#[tauri::command]
pub async fn mcp_test_server(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<McpTestResult> {
    let key = state.vault.get_key()?;
    let dec = state.db.get_decrypted_mcp_server(&server_id, &key)?;
    Ok(mcp_client::test_server(&dec).await)
}

// --- MCP Local Server (Expose Hostdeck to Antigravity / Cursor / Claude Desktop / Claude Code) ---

#[tauri::command]
pub async fn mcp_local_status(state: State<'_, AppState>) -> AppResult<McpLocalServerStatus> {
    let key = state.vault.get_key()?;
    if !state.mcp_server.is_hydrated() {
        hydrate_and_autostart_mcp(&state, &key).await;
    }
    Ok(state.mcp_server.status())
}

#[tauri::command]
pub async fn mcp_local_start(
    state: State<'_, AppState>,
    port: u16,
    allow_exec: bool,
    permission_mode: Option<String>,
) -> AppResult<McpLocalServerStatus> {
    let key = state.vault.get_key()?;
    if !state.mcp_server.is_hydrated() {
        if let Ok(cfg) = state.db.get_or_init_mcp_local_config(&key) {
            state.mcp_server.configure(&cfg);
        }
    }
    let mode = permission_mode.unwrap_or_else(|| {
        if allow_exec {
            "full".to_string()
        } else {
            "read_only".to_string()
        }
    });
    let st = state
        .mcp_server
        .start(
            port,
            &mode,
            state.db.clone(),
            state.vault.clone(),
            state.ssh_pool.clone(),
            state.monitor.clone(),
        )
        .await?;
    let _ = state
        .db
        .save_mcp_local_config(&state.mcp_server.current_config(), &key);
    state.db.log_audit(
        None,
        "mcp_server.start",
        &st.endpoint,
        "ok",
        &format!("mode={}", st.permission_mode),
    );
    Ok(st)
}

#[tauri::command]
pub async fn mcp_local_stop(state: State<'_, AppState>) -> AppResult<McpLocalServerStatus> {
    let _ = state.vault.get_key()?;
    let st = state.mcp_server.stop();
    state
        .db
        .log_audit(None, "mcp_server.stop", &st.endpoint, "ok", "Stopped local MCP server");
    Ok(st)
}

#[tauri::command]
pub async fn mcp_local_set_allow_exec(
    state: State<'_, AppState>,
    allow_exec: bool,
) -> AppResult<McpLocalServerStatus> {
    let key = state.vault.get_key()?;
    let st = state.mcp_server.set_allow_exec(allow_exec);
    state
        .db
        .save_mcp_local_config(&state.mcp_server.current_config(), &key)?;
    state.db.log_audit(
        None,
        "mcp_server.permission",
        "local",
        "ok",
        &st.permission_mode,
    );
    Ok(st)
}

#[tauri::command]
pub async fn mcp_local_set_permission_mode(
    state: State<'_, AppState>,
    mode: String,
) -> AppResult<McpLocalServerStatus> {
    let key = state.vault.get_key()?;
    let st = state.mcp_server.set_permission_mode(&mode);
    state
        .db
        .save_mcp_local_config(&state.mcp_server.current_config(), &key)?;
    state.db.log_audit(
        None,
        "mcp_server.permission",
        "local",
        "ok",
        &st.permission_mode,
    );
    Ok(st)
}

#[tauri::command]
pub async fn mcp_local_resolve_approval(
    state: State<'_, AppState>,
    approval_id: String,
    approved: bool,
) -> AppResult<bool> {
    let _ = state.vault.get_key()?;
    Ok(state.mcp_server.resolve_approval(&approval_id, approved))
}

#[tauri::command]
pub async fn mcp_local_set_auto_start(
    state: State<'_, AppState>,
    auto_start: bool,
) -> AppResult<McpLocalServerStatus> {
    let key = state.vault.get_key()?;
    let st = state.mcp_server.set_auto_start(auto_start);
    state
        .db
        .save_mcp_local_config(&state.mcp_server.current_config(), &key)?;
    Ok(st)
}

#[tauri::command]
pub async fn mcp_local_regenerate_token(
    state: State<'_, AppState>,
) -> AppResult<McpLocalServerStatus> {
    let key = state.vault.get_key()?;
    let st = state.mcp_server.regenerate_token();
    state
        .db
        .save_mcp_local_config(&state.mcp_server.current_config(), &key)?;
    state.db.log_audit(
        None,
        "mcp_server.rotate_token",
        "local",
        "ok",
        "Regenerated MCP Bearer token",
    );
    Ok(st)
}

#[tauri::command]
pub async fn mcp_local_clear_calls(state: State<'_, AppState>) -> AppResult<McpLocalServerStatus> {
    let _ = state.vault.get_key()?;
    Ok(state.mcp_server.clear_recent_calls())
}

#[tauri::command]
pub async fn mcp_local_test(state: State<'_, AppState>) -> AppResult<McpLocalSelfTestResult> {
    let _ = state.vault.get_key()?;
    Ok(state.mcp_server.self_test().await)
}

// --- PM2 & Node.js Process Manager ---

#[tauri::command]
pub async fn pm2_get_overview(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<Pm2Overview> {
    let _ = state.vault.get_key()?;
    pm2::get_overview(&state.ssh_pool, &server_id).await
}

#[tauri::command]
pub async fn pm2_control_process(
    state: State<'_, AppState>,
    server_id: String,
    target: String,
    action: String,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let msg = pm2::control_process(&state.ssh_pool, &server_id, &target, &action).await?;
    state.db.log_audit(
        Some(&server_id),
        &format!("pm2.{action}"),
        &target,
        "ok",
        &msg,
    );
    Ok(msg)
}

#[tauri::command]
pub async fn pm2_get_logs(
    state: State<'_, AppState>,
    server_id: String,
    target: String,
    lines: Option<u32>,
) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    pm2::get_logs(&state.ssh_pool, &server_id, &target, lines.unwrap_or(100)).await
}

// --- SSH Local Port Forwarding (DB / Private Service Tunnels) ---

#[tauri::command]
pub async fn tunnel_list(
    state: State<'_, AppState>,
    server_id: Option<String>,
) -> AppResult<Vec<SshTunnelInfo>> {
    let _ = state.vault.get_key()?;
    Ok(state.tunnels.list(server_id.as_deref()))
}

#[tauri::command]
pub async fn tunnel_start(
    state: State<'_, AppState>,
    input: CreateTunnelInput,
) -> AppResult<SshTunnelInfo> {
    let _ = state.vault.get_key()?;
    let sid = input.server_id.clone();
    let info = state
        .tunnels
        .start_local_forward(state.ssh_pool.clone(), input)
        .await?;
    state.db.log_audit(
        Some(&sid),
        "ssh.tunnel_start",
        &format!("127.0.0.1:{} -> {}:{}", info.local_port, info.remote_host, info.remote_port),
        "ok",
        &info.label,
    );
    Ok(info)
}

#[tauri::command]
pub async fn tunnel_stop(state: State<'_, AppState>, tunnel_id: String) -> AppResult<bool> {
    let _ = state.vault.get_key()?;
    Ok(state.tunnels.stop(&tunnel_id))
}

// --- Quick Import from ~/.ssh/config & Pasted SSH Commands ---

#[tauri::command]
pub async fn ssh_config_discover(state: State<'_, AppState>) -> AppResult<Vec<SshConfigCandidate>> {
    let _ = state.vault.get_key()?;
    ssh_import::read_local_ssh_config()
}

#[tauri::command]
pub async fn ssh_parse_command(
    state: State<'_, AppState>,
    command: String,
) -> AppResult<SshConfigCandidate> {
    let _ = state.vault.get_key()?;
    ssh_import::parse_ssh_command(&command)
}

#[tauri::command]
pub async fn ssh_config_import(
    state: State<'_, AppState>,
    entries: Vec<SshConfigCandidate>,
    group_name: Option<String>,
) -> AppResult<u32> {
    let key = state.vault.get_key()?;
    let grp = group_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Imported")
        .to_string();

    let mut count: u32 = 0;
    for entry in entries {
        let mut private_key: Option<String> = None;
        if let Some(ref id_path) = entry.identity_file {
            let expanded = ssh_import::expand_tilde(id_path);
            if let Ok(content) = std::fs::read_to_string(&expanded) {
                if content.contains("PRIVATE KEY") {
                    private_key = Some(content);
                }
            }
        }
        let auth_type = if private_key.is_some() {
            "private_key".to_string()
        } else {
            "password".to_string()
        };
        let input = UpsertServerInput {
            id: None,
            name: entry.name,
            group_name: grp.clone(),
            tags: vec!["ssh-config".into()],
            host: entry.host,
            port: entry.port,
            username: entry.username,
            auth_type,
            password: None,
            private_key,
            passphrase: None,
            ssh_key_id: None,
            jump_server_id: None,
            notes: entry
                .identity_file
                .map(|p| format!("Imported from ~/.ssh/config ({p})"))
                .unwrap_or_else(|| "Imported from ~/.ssh/config".into()),
        };
        if state.db.upsert_server(&input, &key).is_ok() {
            count += 1;
        }
    }

    state.db.log_audit(
        None,
        "server.import_ssh_config",
        "local",
        "ok",
        &format!("Imported {count} server(s)"),
    );
    Ok(count)
}

#[tauri::command]
pub async fn agent_get_status(
    state: State<'_, AppState>,
    server_id: String,
) -> AppResult<AgentStatus> {
    let _ = state.vault.get_key()?;
    agent::get_agent_status(&state.ssh_pool, &server_id).await
}

#[tauri::command]
pub async fn agent_install(state: State<'_, AppState>, server_id: String) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let msg = agent::install_lightweight_agent(&state.ssh_pool, &server_id).await?;
    state
        .db
        .log_audit(Some(&server_id), "agent.install", "nodepilot-agent", "ok", &msg);
    Ok(msg)
}

#[tauri::command]
pub async fn agent_uninstall(state: State<'_, AppState>, server_id: String) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let msg = agent::uninstall_agent(&state.ssh_pool, &server_id).await?;
    state
        .db
        .log_audit(Some(&server_id), "agent.uninstall", "nodepilot-agent", "ok", &msg);
    Ok(msg)
}

// --- Phase 5: App Settings, Storage Maintenance, Vault Re-key & Portable Export/Import ---

#[tauri::command]
pub async fn settings_get(state: State<'_, AppState>) -> AppResult<AppSettings> {
    state.db.get_app_settings()
}

#[tauri::command]
pub async fn settings_save(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> AppResult<AppSettings> {
    let _ = state.vault.get_key()?;
    let saved = state.db.save_app_settings(&settings)?;
    state.db.log_audit(
        None,
        "settings.save",
        "app_settings",
        "ok",
        &format!(
            "auto_lock={}m, monitor={}s, font={}px",
            saved.auto_lock_mins, saved.default_monitor_interval_secs, saved.terminal_font_size
        ),
    );
    Ok(saved)
}

#[tauri::command]
pub async fn storage_get_stats(state: State<'_, AppState>) -> AppResult<StorageStats> {
    let _ = state.vault.get_key()?;
    state.db.get_storage_stats()
}

#[tauri::command]
pub async fn storage_prune_metrics(state: State<'_, AppState>, keep_days: u32) -> AppResult<u64> {
    let _ = state.vault.get_key()?;
    let removed = state.db.prune_old_metrics(keep_days)?;
    state.db.log_audit(
        None,
        "storage.prune_metrics",
        "metric_history",
        "ok",
        &format!("Deleted {removed} metric rows (keep_days={keep_days})"),
    );
    Ok(removed)
}

#[tauri::command]
pub async fn storage_prune_audit_logs(
    state: State<'_, AppState>,
    keep_days: u32,
) -> AppResult<u64> {
    let _ = state.vault.get_key()?;
    let removed = state.db.prune_old_audit_logs(keep_days)?;
    state.db.log_audit(
        None,
        "storage.prune_audit",
        "audit_logs",
        "ok",
        &format!("Deleted {removed} audit log rows (keep_days={keep_days})"),
    );
    Ok(removed)
}

#[tauri::command]
pub async fn vault_change_master_password(
    state: State<'_, AppState>,
    current_password: String,
    new_password: String,
) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    vault_ops::change_master_password(&state.db, &state.vault, &current_password, &new_password)?;
    state.db.log_audit(
        None,
        "vault.change_password",
        "vault",
        "ok",
        "Rotated Argon2id salt and re-encrypted all Vault secrets atomically",
    );
    Ok(())
}

#[tauri::command]
pub async fn vault_export_backup(
    state: State<'_, AppState>,
    export_passphrase: String,
    dest_path: String,
) -> AppResult<VaultExportSummary> {
    let key = state.vault.get_key()?;
    let summary = vault_ops::export_encrypted_vault(
        &state.db,
        &key,
        &export_passphrase,
        std::path::Path::new(&dest_path),
    )?;
    state.db.log_audit(
        None,
        "vault.export",
        &summary.file_path,
        "ok",
        &format!(
            "Exported {} servers, {} SSH keys, {} snippets to encrypted .npvault",
            summary.servers_exported, summary.ssh_keys_exported, summary.snippets_exported
        ),
    );
    Ok(summary)
}

#[tauri::command]
pub async fn vault_import_backup(
    state: State<'_, AppState>,
    import_passphrase: String,
    src_path: String,
) -> AppResult<VaultImportSummary> {
    let key = state.vault.get_key()?;
    let summary = vault_ops::import_encrypted_vault(
        &state.db,
        &key,
        &import_passphrase,
        std::path::Path::new(&src_path),
    )?;
    state.db.log_audit(
        None,
        "vault.import",
        &src_path,
        "ok",
        &format!(
            "Imported {} servers, {} SSH keys, {} snippets from .npvault",
            summary.servers_imported, summary.ssh_keys_imported, summary.snippets_imported
        ),
    );
    Ok(summary)
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: Option<i64>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDirListing {
    pub path: String,
    pub parent: Option<String>,
    pub entries: Vec<LocalFileEntry>,
}

#[tauri::command]
pub async fn local_list_dir(
    state: State<'_, AppState>,
    path: Option<String>,
) -> AppResult<LocalDirListing> {
    let _ = state.vault.get_key()?;
    let target = match path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => std::path::PathBuf::from(p),
        None => std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| std::path::PathBuf::from(".")),
    };
    let canonical = target.canonicalize().unwrap_or(target);
    let mut entries = Vec::new();
    let read = std::fs::read_dir(&canonical)
        .map_err(|e| AppError::Io(format!("Cannot read local directory: {e}")))?;
    for entry in read.flatten() {
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let name = entry.file_name().to_string_lossy().to_string();
        let full = entry.path().to_string_lossy().to_string();
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64);
        entries.push(LocalFileEntry {
            name,
            path: full,
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified,
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    let clean_path = canonical
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_string();
    let parent = canonical.parent().map(|p| {
        p.to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_string()
    });
    for e in &mut entries {
        if e.path.starts_with(r"\\?\") {
            e.path = e.path.trim_start_matches(r"\\?\").to_string();
        }
    }

    Ok(LocalDirListing {
        path: clean_path,
        parent,
        entries,
    })
}

#[tauri::command]
pub async fn local_read_file(state: State<'_, AppState>, path: String) -> AppResult<String> {
    let _ = state.vault.get_key()?;
    let p = std::path::Path::new(&path);
    let meta = tokio::fs::metadata(p).await?;
    if meta.len() > 5 * 1024 * 1024 {
        return Err(AppError::InvalidInput(
            "File is larger than 5 MB for inline editor.".into(),
        ));
    }
    let bytes = tokio::fs::read(p).await?;
    Ok(String::from_utf8_lossy(&bytes).to_string())
}

#[tauri::command]
pub async fn local_write_file(
    state: State<'_, AppState>,
    path: String,
    content: String,
) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    tokio::fs::write(std::path::Path::new(&path), content.as_bytes()).await?;
    Ok(())
}

#[tauri::command]
pub async fn local_read_file_base64(
    state: State<'_, AppState>,
    path: String,
) -> AppResult<String> {
    use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
    let _ = state.vault.get_key()?;
    let p = std::path::Path::new(&path);
    let meta = tokio::fs::metadata(p).await?;
    if meta.len() > 15 * 1024 * 1024 {
        return Err(AppError::InvalidInput(
            "File is larger than 15 MB for preview.".into(),
        ));
    }
    let bytes = tokio::fs::read(p).await?;
    Ok(BASE64.encode(bytes))
}

#[tauri::command]
pub async fn local_open_path(state: State<'_, AppState>, path: String) -> AppResult<()> {
    let _ = state.vault.get_key()?;
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(AppError::InvalidInput(format!("File not found: {path}")));
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &path])
            .spawn()
            .map_err(|e| AppError::Io(format!("Cannot open file: {e}")))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| AppError::Io(format!("Cannot open file: {e}")))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| AppError::Io(format!("Cannot open file: {e}")))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn open_external_url(url: String) -> AppResult<()> {
    let u = url.trim();
    if !(u.starts_with("https://") || u.starts_with("http://") || u.starts_with("mailto:")) {
        return Err(AppError::InvalidInput("Unsupported URL scheme.".into()));
    }
    if u.chars().any(|c| c.is_control() || matches!(c, '"' | '\'' | '`' | '|' | '&' | ';' | '<' | '>')) {
        return Err(AppError::InvalidInput("Invalid characters in URL.".into()));
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", u])
            .spawn()
            .map_err(|e| AppError::Io(format!("Cannot open URL: {e}")))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(u)
            .spawn()
            .map_err(|e| AppError::Io(format!("Cannot open URL: {e}")))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(u)
            .spawn()
            .map_err(|e| AppError::Io(format!("Cannot open URL: {e}")))?;
    }
    Ok(())
}
