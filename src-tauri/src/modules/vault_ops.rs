use std::path::Path;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::SnippetRecord;
use crate::modules::alerts::AlertRule;
use crate::modules::backup::BackupJob;
use crate::vault::{
    create_verifier, decrypt_string, derive_master_key, encrypt_string, generate_salt, sha256_hex,
    verify_key, VaultState,
};

pub const NPVAULT_FORMAT: &str = "nodepilot-vault-v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub auto_lock_mins: u32,
    pub default_monitor_interval_secs: u32,
    pub terminal_font_size: u32,
    pub default_ssh_timeout_secs: u32,
    pub confirm_dangerous_commands: bool,
    #[serde(default)]
    pub minimize_to_tray: bool,
    #[serde(default)]
    pub auto_connect_on_unlock: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            auto_lock_mins: 15,
            default_monitor_interval_secs: 3,
            terminal_font_size: 13,
            default_ssh_timeout_secs: 15,
            confirm_dangerous_commands: true,
            minimize_to_tray: false,
            auto_connect_on_unlock: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageStats {
    pub db_path: String,
    pub db_size_bytes: u64,
    pub servers_count: u64,
    pub ssh_keys_count: u64,
    pub metric_snapshots_count: u64,
    pub config_backups_count: u64,
    pub audit_logs_count: u64,
    pub alert_events_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultExportSummary {
    pub file_path: String,
    pub servers_exported: usize,
    pub ssh_keys_exported: usize,
    pub snippets_exported: usize,
    pub backup_jobs_exported: usize,
    pub alert_channels_exported: usize,
    pub alert_rules_exported: usize,
    pub included_ai_settings: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultImportSummary {
    pub servers_imported: usize,
    pub ssh_keys_imported: usize,
    pub snippets_imported: usize,
    pub backup_jobs_imported: usize,
    pub alert_channels_imported: usize,
    pub alert_rules_imported: usize,
    pub ai_settings_imported: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableSshKey {
    pub id: String,
    pub name: String,
    pub key_type: String,
    pub public_key: String,
    pub private_key_pem: String,
    pub passphrase: Option<String>,
    pub fingerprint: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableServer {
    pub id: String,
    pub name: String,
    pub group_name: String,
    pub tags: Vec<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_type: String,
    pub secret_plain: Option<String>,
    pub passphrase_plain: Option<String>,
    pub ssh_key_id: Option<String>,
    pub jump_server_id: Option<String>,
    #[serde(default)]
    pub cloudflare_tunnel: bool,
    #[serde(default)]
    pub cloudflared_path: Option<String>,
    pub host_key_fp: Option<String>,
    pub os_info: Option<String>,
    pub notes: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableAlertChannel {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub enabled: bool,
    pub target_preview: String,
    pub config_json_plain: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableAiSettings {
    pub provider: String,
    pub endpoint_url: String,
    pub model: String,
    pub api_key_plain: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableVaultPayload {
    pub version: u32,
    pub exported_at: i64,
    pub ssh_keys: Vec<PortableSshKey>,
    pub servers: Vec<PortableServer>,
    pub snippets: Vec<SnippetRecord>,
    pub backup_jobs: Vec<BackupJob>,
    pub alert_channels: Vec<PortableAlertChannel>,
    pub alert_rules: Vec<AlertRule>,
    pub ai_settings: Option<PortableAiSettings>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultBackupEnvelope {
    format: String,
    exported_at: i64,
    kdf_salt: String,
    payload_ct: String,
    payload_nonce: String,
    sha256: String,
}

pub fn export_encrypted_vault(
    db: &Database,
    master_key: &[u8; 32],
    export_passphrase: &str,
    dest_path: &Path,
) -> AppResult<VaultExportSummary> {
    if export_passphrase.len() < 8 {
        return Err(AppError::InvalidInput(
            "Export passphrase must be at least 8 characters.".into(),
        ));
    }

    let payload = db.export_vault_payload(master_key)?;
    let summary = VaultExportSummary {
        file_path: dest_path.to_string_lossy().to_string(),
        servers_exported: payload.servers.len(),
        ssh_keys_exported: payload.ssh_keys.len(),
        snippets_exported: payload.snippets.len(),
        backup_jobs_exported: payload.backup_jobs.len(),
        alert_channels_exported: payload.alert_channels.len(),
        alert_rules_exported: payload.alert_rules.len(),
        included_ai_settings: payload.ai_settings.is_some(),
    };

    let json_plain = Zeroizing::new(
        serde_json::to_string(&payload)
            .map_err(|e| AppError::Io(format!("Failed to serialize vault payload: {e}")))?,
    );
    let salt = generate_salt();
    let export_key = derive_master_key(export_passphrase, &salt)?;
    let (payload_ct, payload_nonce) = encrypt_string(&export_key, &json_plain)?;
    let integrity = sha256_hex(&format!("{NPVAULT_FORMAT}|{salt}|{payload_nonce}|{payload_ct}"));

    let envelope = VaultBackupEnvelope {
        format: NPVAULT_FORMAT.to_string(),
        exported_at: Utc::now().timestamp(),
        kdf_salt: salt,
        payload_ct,
        payload_nonce,
        sha256: integrity,
    };

    if let Some(parent) = dest_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    let out_bytes = serde_json::to_string_pretty(&envelope)
        .map_err(|e| AppError::Io(format!("Failed to serialize .npvault envelope: {e}")))?;
    std::fs::write(dest_path, out_bytes)?;
    Ok(summary)
}

pub fn import_encrypted_vault(
    db: &Database,
    master_key: &[u8; 32],
    import_passphrase: &str,
    src_path: &Path,
) -> AppResult<VaultImportSummary> {
    if import_passphrase.is_empty() {
        return Err(AppError::InvalidInput(
            "Backup passphrase is required to decrypt .npvault file.".into(),
        ));
    }
    let raw = std::fs::read_to_string(src_path)
        .map_err(|e| AppError::Io(format!("Failed to read backup file: {e}")))?;
    let envelope: VaultBackupEnvelope = serde_json::from_str(&raw).map_err(|e| {
        AppError::InvalidInput(format!("Not a valid NodePilot .npvault archive: {e}"))
    })?;

    if envelope.format != NPVAULT_FORMAT {
        return Err(AppError::InvalidInput(format!(
            "Unsupported archive format: {}",
            envelope.format
        )));
    }

    let expected = sha256_hex(&format!(
        "{}|{}|{}|{}",
        envelope.format, envelope.kdf_salt, envelope.payload_nonce, envelope.payload_ct
    ));
    if expected != envelope.sha256 {
        return Err(AppError::Crypto(
            "Vault backup integrity check failed (file corrupted or modified).".into(),
        ));
    }

    let import_key = derive_master_key(import_passphrase, &envelope.kdf_salt)?;
    let decrypted = Zeroizing::new(
        decrypt_string(&import_key, &envelope.payload_ct, &envelope.payload_nonce).map_err(|_| {
            AppError::Crypto("Incorrect backup passphrase or corrupted ciphertext.".into())
        })?,
    );
    let payload: PortableVaultPayload = serde_json::from_str(&decrypted)
        .map_err(|e| AppError::Crypto(format!("Corrupted vault payload JSON: {e}")))?;

    db.import_vault_payload(&payload, master_key)
}

pub fn change_master_password(
    db: &Database,
    vault: &VaultState,
    current_password: &str,
    new_password: &str,
) -> AppResult<()> {
    if new_password.len() < 8 {
        return Err(AppError::InvalidInput(
            "New master password must be at least 8 characters.".into(),
        ));
    }
    if current_password == new_password {
        return Err(AppError::InvalidInput(
            "New master password must be different from the current password.".into(),
        ));
    }

    let (old_salt, old_v_ct, old_v_nonce) = db.get_vault_meta()?.ok_or(AppError::VaultNotInitialized)?;
    let verified_old_key = derive_master_key(current_password, &old_salt)?;
    verify_key(&verified_old_key, &old_v_ct, &old_v_nonce)?;

    let new_salt = generate_salt();
    let new_key = derive_master_key(new_password, &new_salt)?;
    let (new_v_ct, new_v_nonce) = create_verifier(&new_key)?;

    db.rekey_all_secrets(&verified_old_key, &new_key, &new_salt, &new_v_ct, &new_v_nonce)?;
    vault.set_key(new_key)?;
    Ok(())
}
