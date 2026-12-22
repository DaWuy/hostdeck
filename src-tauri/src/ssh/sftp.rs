use std::path::Path;
use std::time::UNIX_EPOCH;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::FileAttributes;
use serde::Serialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::{SftpEntry, WriteFileResult};
use crate::ssh::pool::SshPool;

const MAX_EDITOR_FILE_BYTES: u64 = 5 * 1024 * 1024; // 5 MB text editor safety cap
const MAX_PREVIEW_FILE_BYTES: u64 = 15 * 1024 * 1024; // 15 MB image preview cap

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadPathResult {
    pub files_count: u32,
    pub total_bytes: u64,
    pub is_dir: bool,
}

pub async fn open_sftp_session(pool: &SshPool, server_id: &str) -> AppResult<SftpSession> {
    let handle_arc = pool.get_handle(server_id).await?;
    let channel = {
        let handle = handle_arc.lock().await;
        let ch = handle
            .channel_open_session()
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to open SFTP channel: {e}")))?;
        ch.request_subsystem(true, "sftp")
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to request SFTP subsystem: {e}")))?;
        ch
    };

    SftpSession::new(channel.into_stream())
        .await
        .map_err(|e| AppError::Sftp(format!("SFTP session handshake failed: {e}")))
}

pub async fn list_dir(pool: &SshPool, server_id: &str, path: &str) -> AppResult<Vec<SftpEntry>> {
    let sftp = open_sftp_session(pool, server_id).await?;
    let target = if path.trim().is_empty() { "/" } else { path };

    let read_dir = sftp
        .read_dir(target)
        .await
        .map_err(|e| AppError::Sftp(format!("Failed to list {target}: {e}")))?;

    let mut entries = Vec::new();
    for entry in read_dir {
        let name = entry.file_name();
        let full_path = entry.path();
        let meta = entry.metadata();
        let raw_mode = meta.permissions.unwrap_or(0);
        let is_symlink = meta.is_symlink();
        // Resolve symlink target so symlinked folders (e.g. /bin, /lib) open as directories
        let is_dir = if is_symlink {
            sftp.metadata(&full_path)
                .await
                .map(|target_meta| target_meta.is_dir())
                .unwrap_or(false)
        } else {
            meta.is_dir()
        };
        let mode_octal = format!("{:03o}", raw_mode & 0o777);
        let permissions = format_unix_mode(raw_mode, is_dir, is_symlink);
        let modified_at = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);

        entries.push(SftpEntry {
            name,
            path: full_path,
            is_dir,
            is_symlink,
            size: meta.len(),
            permissions,
            mode_octal,
            uid: meta.uid.unwrap_or(0),
            gid: meta.gid.unwrap_or(0),
            modified_at,
        });
    }

    let _ = sftp.close().await;

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(entries)
}

pub async fn read_text_file(pool: &SshPool, server_id: &str, path: &str) -> AppResult<String> {
    let sftp = open_sftp_session(pool, server_id).await?;
    let meta = sftp
        .metadata(path)
        .await
        .map_err(|e| AppError::Sftp(format!("Cannot stat {path}: {e}")))?;
    if meta.len() > MAX_EDITOR_FILE_BYTES {
        let _ = sftp.close().await;
        return Err(AppError::InvalidInput(format!(
            "File is too large for inline editor ({} bytes; max 5 MB). Download it instead.",
            meta.len()
        )));
    }
    let bytes = sftp
        .read(path)
        .await
        .map_err(|e| AppError::Sftp(format!("Failed to read {path}: {e}")))?;
    let _ = sftp.close().await;
    Ok(String::from_utf8_lossy(&bytes).to_string())
}

pub async fn read_file_base64(pool: &SshPool, server_id: &str, path: &str) -> AppResult<String> {
    let sftp = open_sftp_session(pool, server_id).await?;
    let meta = sftp
        .metadata(path)
        .await
        .map_err(|e| AppError::Sftp(format!("Cannot stat {path}: {e}")))?;
    if meta.len() > MAX_PREVIEW_FILE_BYTES {
        let _ = sftp.close().await;
        return Err(AppError::InvalidInput(format!(
            "File is too large for preview ({} bytes; max 15 MB). Download it instead.",
            meta.len()
        )));
    }
    let bytes = sftp
        .read(path)
        .await
        .map_err(|e| AppError::Sftp(format!("Failed to read {path}: {e}")))?;
    let _ = sftp.close().await;
    Ok(BASE64.encode(bytes))
}

pub async fn write_text_file_with_backup(
    pool: &SshPool,
    db: &Database,
    master_key: &[u8; 32],
    server_id: &str,
    path: &str,
    content: &str,
    backup_note: &str,
) -> AppResult<WriteFileResult> {
    let sftp = open_sftp_session(pool, server_id).await?;

    // Config Time-Machine: snapshot previous remote content before overwriting
    let mut backup_id = None;
    let cannot_check = |e| AppError::Sftp(format!("Cannot snapshot {path}, nothing was written: {e}"));
    if sftp.try_exists(path).await.map_err(cannot_check)? {
        let size = sftp.metadata(path).await.map_err(cannot_check)?.len();
        if size > MAX_EDITOR_FILE_BYTES {
            return Err(AppError::InvalidInput(format!(
                "{path} is too large to snapshot ({size} bytes; max 5 MB). Nothing was written."
            )));
        }
        let existing_bytes = sftp.read(path).await.map_err(cannot_check)?;
        // The editor shows such a file with replacement characters; saving would corrupt it.
        let existing_text = String::from_utf8(existing_bytes).map_err(|_| {
            AppError::InvalidInput(format!("{path} is not UTF-8 text. Nothing was written."))
        })?;
        let note = match backup_note.trim() {
            "" => "Auto-backup before save",
            note => note,
        };
        backup_id = db.save_config_backup(master_key, server_id, path, &existing_text, note)?;
    }

    sftp.write(path, content.as_bytes())
        .await
        .map_err(|e| AppError::Sftp(format!("Failed to write {path}: {e}")))?;
    let _ = sftp.close().await;

    Ok(WriteFileResult { backup_id })
}

pub async fn mkdir(pool: &SshPool, server_id: &str, path: &str) -> AppResult<()> {
    let sftp = open_sftp_session(pool, server_id).await?;
    sftp.create_dir(path)
        .await
        .map_err(|e| AppError::Sftp(format!("Failed to create directory {path}: {e}")))?;
    let _ = sftp.close().await;
    Ok(())
}

pub async fn rename(pool: &SshPool, server_id: &str, old_path: &str, new_path: &str) -> AppResult<()> {
    let sftp = open_sftp_session(pool, server_id).await?;
    sftp.rename(old_path, new_path)
        .await
        .map_err(|e| AppError::Sftp(format!("Failed to rename {old_path} -> {new_path}: {e}")))?;
    let _ = sftp.close().await;
    Ok(())
}

pub async fn delete_entry(pool: &SshPool, server_id: &str, path: &str) -> AppResult<()> {
    if path == "/" || path.trim().is_empty() {
        return Err(AppError::InvalidInput("Refusing to delete root directory /".into()));
    }
    let sftp = open_sftp_session(pool, server_id).await?;
    // lstat, so that deleting a link to a folder removes the link and not the folder's contents
    let is_dir = sftp
        .symlink_metadata(path)
        .await
        .map_err(|e| AppError::Sftp(format!("Cannot stat {path}: {e}")))?
        .is_dir();
    let res = if is_dir {
        remove_dir_recursive(&sftp, path).await
    } else {
        sftp.remove_file(path)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to delete file {path}: {e}")))
    };
    let _ = sftp.close().await;
    res
}

fn remove_dir_recursive<'a>(
    sftp: &'a SftpSession,
    path: &'a str,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = AppResult<()>> + Send + 'a>> {
    Box::pin(async move {
        let entries = sftp
            .read_dir(path)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to list {path} for deletion: {e}")))?;
        for entry in entries {
            let child_path = entry.path();
            if entry.metadata().is_dir() {
                remove_dir_recursive(sftp, &child_path).await?;
            } else {
                sftp.remove_file(&child_path)
                    .await
                    .map_err(|e| AppError::Sftp(format!("Failed to remove {child_path}: {e}")))?;
            }
        }
        sftp.remove_dir(path)
            .await
            .map_err(|e| AppError::Sftp(format!("Failed to remove directory {path}: {e}")))?;
        Ok(())
    })
}

pub async fn chmod(pool: &SshPool, server_id: &str, path: &str, mode_octal: &str) -> AppResult<()> {
    let trimmed = mode_octal.trim();
    if trimmed.is_empty() || trimmed.len() > 4 || !trimmed.chars().all(|c| ('0'..='7').contains(&c)) {
        return Err(AppError::InvalidInput(format!(
            "Invalid octal permission mode: {mode_octal} (expected e.g. 644 or 755)"
        )));
    }
    let perm_bits = u32::from_str_radix(trimmed, 8)
        .map_err(|_| AppError::InvalidInput(format!("Invalid octal mode: {mode_octal}")))?;

    let sftp = open_sftp_session(pool, server_id).await?;
    let mut attrs = FileAttributes::empty();
    attrs.permissions = Some(perm_bits);
    sftp.set_metadata(path, attrs)
        .await
        .map_err(|e| AppError::Sftp(format!("Failed to chmod {path}: {e}")))?;
    let _ = sftp.close().await;
    Ok(())
}

pub async fn upload_file(
    pool: &SshPool,
    server_id: &str,
    local_path: &str,
    remote_path: &str,
) -> AppResult<u64> {
    let sftp = open_sftp_session(pool, server_id).await?;
    let total = upload_single_on_session(&sftp, Path::new(local_path), remote_path).await?;
    let _ = sftp.close().await;
    Ok(total)
}

async fn upload_single_on_session(
    sftp: &SftpSession,
    local_path: &Path,
    remote_path: &str,
) -> AppResult<u64> {
    let mut local = tokio::fs::File::open(local_path).await?;
    let mut remote = sftp
        .create(remote_path)
        .await
        .map_err(|e| AppError::Sftp(format!("Cannot create remote file {remote_path}: {e}")))?;

    let mut buf = vec![0u8; 64 * 1024];
    let mut total: u64 = 0;
    loop {
        let n = local.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        remote
            .write_all(&buf[..n])
            .await
            .map_err(|e| AppError::Sftp(format!("Remote write failed: {e}")))?;
        total += n as u64;
    }
    // Writes are queued; a full disk is only reported here.
    remote
        .close()
        .await
        .map_err(|e| AppError::Sftp(format!("Upload to {remote_path} failed: {e}")))?;
    Ok(total)
}

fn upload_dir_recursive<'a>(
    sftp: &'a SftpSession,
    local_dir: &'a Path,
    remote_dir: &'a str,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = AppResult<(u32, u64)>> + Send + 'a>> {
    Box::pin(async move {
        let _ = sftp.create_dir(remote_dir).await;
        let mut rd = tokio::fs::read_dir(local_dir).await?;
        let mut files_count: u32 = 0;
        let mut total_bytes: u64 = 0;

        while let Some(entry) = rd.next_entry().await? {
            let child_local = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let base = if remote_dir == "/" {
                ""
            } else {
                remote_dir.trim_end_matches('/')
            };
            let child_remote = format!("{base}/{name}");
            let meta = entry.metadata().await?;
            if meta.is_dir() {
                let (fc, tb) = upload_dir_recursive(sftp, &child_local, &child_remote).await?;
                files_count += fc;
                total_bytes += tb;
            } else if meta.is_file() {
                let n = upload_single_on_session(sftp, &child_local, &child_remote).await?;
                files_count += 1;
                total_bytes += n;
            }
        }
        Ok((files_count, total_bytes))
    })
}

pub async fn upload_path(
    pool: &SshPool,
    server_id: &str,
    local_path: &str,
    remote_dir: &str,
) -> AppResult<UploadPathResult> {
    let src = Path::new(local_path);
    let meta = tokio::fs::metadata(src)
        .await
        .map_err(|e| AppError::Io(format!("Cannot read local path {local_path}: {e}")))?;
    let name = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::InvalidInput("Invalid local file name.".into()))?;

    let base = if remote_dir.trim().is_empty() || remote_dir == "/" {
        ""
    } else {
        remote_dir.trim_end_matches('/')
    };
    let dest = format!("{base}/{name}");

    let sftp = open_sftp_session(pool, server_id).await?;
    let res = if meta.is_dir() {
        let (files_count, total_bytes) = upload_dir_recursive(&sftp, src, &dest).await?;
        Ok(UploadPathResult {
            files_count,
            total_bytes,
            is_dir: true,
        })
    } else {
        let total_bytes = upload_single_on_session(&sftp, src, &dest).await?;
        Ok(UploadPathResult {
            files_count: 1,
            total_bytes,
            is_dir: false,
        })
    };
    let _ = sftp.close().await;
    res
}

pub async fn download_file(
    pool: &SshPool,
    server_id: &str,
    remote_path: &str,
    local_path: &str,
) -> AppResult<u64> {
    let sftp = open_sftp_session(pool, server_id).await?;
    let mut remote = sftp
        .open(remote_path)
        .await
        .map_err(|e| AppError::Sftp(format!("Cannot open remote file {remote_path}: {e}")))?;
    let mut local = tokio::fs::File::create(Path::new(local_path)).await?;

    let mut buf = vec![0u8; 64 * 1024];
    let mut total: u64 = 0;
    loop {
        let n = remote
            .read(&mut buf)
            .await
            .map_err(|e| AppError::Sftp(format!("Remote read failed: {e}")))?;
        if n == 0 {
            break;
        }
        local.write_all(&buf[..n]).await?;
        total += n as u64;
    }
    local.flush().await?;
    let _ = remote.close().await;
    let _ = sftp.close().await;
    Ok(total)
}

fn format_unix_mode(mode: u32, is_dir: bool, is_symlink: bool) -> String {
    let mut s = String::with_capacity(10);
    s.push(if is_symlink {
        'l'
    } else if is_dir {
        'd'
    } else {
        '-'
    });
    let flags = [
        (0o400, 'r'),
        (0o200, 'w'),
        (0o100, 'x'),
        (0o040, 'r'),
        (0o020, 'w'),
        (0o010, 'x'),
        (0o004, 'r'),
        (0o002, 'w'),
        (0o001, 'x'),
    ];
    for (bit, ch) in flags {
        s.push(if (mode & bit) != 0 { ch } else { '-' });
    }
    s
}
