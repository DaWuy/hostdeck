use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use uuid::Uuid;

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::modules::{shell_quote, validate_safe_path};
use crate::ssh::pool::SshPool;
use crate::ssh::sftp;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupJob {
    pub id: String,
    pub server_id: String,
    pub name: String,
    pub kind: String,             // "files" | "postgres" | "mysql" | "mongodb"
    pub source_target: String,    // directory path OR database name
    pub docker_container: String, // optional container name to exec dump inside
    pub db_user: String,
    pub dest_dir: String,
    #[serde(default)]
    pub local_dir: String,        // local PC directory to automatically pull archive into
    #[serde(default)]
    pub rclone_remote: String,    // legacy field kept for vault backward-compatibility
    pub keep_last: u32,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertBackupJobInput {
    pub id: Option<String>,
    pub server_id: String,
    pub name: String,
    pub kind: String,
    pub source_target: String,
    pub docker_container: String,
    pub db_user: String,
    pub dest_dir: String,
    #[serde(default)]
    pub local_dir: String,
    #[serde(default)]
    pub rclone_remote: String,
    pub keep_last: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRunRecord {
    pub id: String,
    pub job_id: String,
    pub server_id: String,
    pub job_name: String,
    pub kind: String,
    pub archive_path: String,
    #[serde(default)]
    pub local_path: String,
    pub size_bytes: u64,
    pub status: String, // "ok" | "error"
    pub duration_ms: u64,
    pub output_log: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBackupFile {
    pub name: String,
    pub path: String,
    pub server_folder: String,
    pub size_bytes: u64,
    pub modified_at: i64,
}

/// Makes `a | b` fail when `a` fails. Probed in a subshell because dash exits on a bad `set -o`.
const PIPEFAIL: &str = "(set -o pipefail) 2>/dev/null && set -o pipefail";

fn validate_simple_ident(val: &str, label: &str) -> AppResult<String> {
    let t = val.trim();
    if t.is_empty() || t.len() > 100 {
        return Err(AppError::InvalidInput(format!("Invalid {label}.")));
    }
    if !t
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(AppError::InvalidInput(format!(
            "Unsafe characters in {label}: {t}"
        )));
    }
    Ok(t.to_string())
}

pub fn sanitize_slug(raw: &str, max_len: usize) -> String {
    let s: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(max_len)
        .collect();
    let trimmed = s.trim_matches('_');
    if trimmed.is_empty() {
        "backup".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn default_local_backup_dir() -> String {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    let docs = home.join("Documents");
    let base = if docs.is_dir() { docs } else { home };
    base.join("Hostdeck-Backups").to_string_lossy().to_string()
}

pub fn prune_local_archives(dir: &Path, prefix: &str, ext: &str, keep_last: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let expected_prefix = format!("{prefix}_");
    let expected_suffix = format!(".{ext}");
    let mut matched: Vec<(i64, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            if !p.is_file() {
                return None;
            }
            let name = p.file_name()?.to_str()?;
            if !name.starts_with(&expected_prefix) || !name.ends_with(&expected_suffix) {
                return None;
            }
            let mtime = e
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            Some((mtime, p))
        })
        .collect();

    matched.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    for (_, old_path) in matched.into_iter().skip(keep_last.max(1)) {
        let _ = std::fs::remove_file(old_path);
    }
}

pub async fn run_backup_job(
    pool: &SshPool,
    db: &Database,
    job: &BackupJob,
) -> AppResult<BackupRunRecord> {
    let start = std::time::Instant::now();
    let ts_slug = Utc::now().format("%Y%m%d_%H%M%S");
    // The job id keeps pruning from touching another job whose name starts the same way.
    let job_id: String = job.id.chars().filter(char::is_ascii_alphanumeric).take(8).collect();
    let safe_slug = format!("{}_{job_id}", sanitize_slug(&job.name, 36));
    let dest_dir = validate_safe_path(if job.dest_dir.trim().is_empty() {
        "/var/backups/nodepilot"
    } else {
        job.dest_dir.trim()
    })?;

    let ext = match job.kind.as_str() {
        "files" => "tar.gz",
        "postgres" | "mysql" => "sql.gz",
        "mongodb" => "archive.gz",
        other => {
            return Err(AppError::InvalidInput(format!(
                "Unsupported backup kind: {other}"
            )))
        }
    };

    let filename = format!("{safe_slug}_{ts_slug}.{ext}");
    let archive_path = format!("{dest_dir}/{filename}");
    // Renamed only when complete, so a failed dump never counts as a kept backup.
    let partial_path = format!("{archive_path}.partial");
    let container = job.docker_container.trim();
    let docker_prefix = if !container.is_empty() {
        let safe_c = validate_simple_ident(container, "docker container")?;
        format!("docker exec {safe_c} ")
    } else {
        String::new()
    };

    let dump_cmd = match job.kind.as_str() {
        "files" => {
            let src = validate_safe_path(&job.source_target)?;
            format!("tar -czf {} {}", shell_quote(&partial_path), shell_quote(src))
        }
        "postgres" => {
            let db_name = validate_simple_ident(&job.source_target, "database name")?;
            let user = if job.db_user.trim().is_empty() {
                "postgres".to_string()
            } else {
                validate_simple_ident(&job.db_user, "db user")?
            };
            format!(
                "{docker_prefix}pg_dump --clean --if-exists -U {user} {db_name} | gzip > {}",
                shell_quote(&partial_path)
            )
        }
        "mysql" => {
            let db_name = validate_simple_ident(&job.source_target, "database name")?;
            let user = if job.db_user.trim().is_empty() {
                "root".to_string()
            } else {
                validate_simple_ident(&job.db_user, "db user")?
            };
            format!(
                "{docker_prefix}mysqldump -u {user} {db_name} | gzip > {}",
                shell_quote(&partial_path)
            )
        }
        "mongodb" => {
            let db_name = validate_simple_ident(&job.source_target, "database name")?;
            format!(
                "{docker_prefix}mongodump --db={db_name} --archive --gzip > {}",
                shell_quote(&partial_path)
            )
        }
        _ => unreachable!(),
    };

    let keep = job.keep_last.clamp(1, 100);
    let prune_step = format!(
        " && ls -1t {dest}/{slug}_*.{ext} 2>/dev/null | tail -n +{keep_plus} | xargs -r rm -f",
        dest = shell_quote(dest_dir),
        slug = safe_slug,
        keep_plus = keep + 1
    );

    let full_cmd = format!(
        "{PIPEFAIL}\n\
         umask 077\n\
         mkdir -p {dest} && ({dump_cmd}) && mv {part} {arch}{prune_step}\n\
         RC=$?\n\
         rm -f {part}\n\
         SZ=$(stat -c '%s' {arch} 2>/dev/null || echo 0)\n\
         echo \"__HD_SIZE__=$SZ\"\n\
         exit $RC",
        dest = shell_quote(dest_dir),
        arch = shell_quote(&archive_path),
        part = shell_quote(&partial_path)
    );

    let out = pool.exec_command(&job.server_id, &full_cmd, 240).await?;
    let mut size_bytes = out
        .stdout
        .lines()
        .rev()
        .find_map(|l| l.trim().strip_prefix("__HD_SIZE__="))
        .and_then(|v| v.trim().parse::<u64>().ok())
        .or_else(|| {
            out.stdout
                .lines()
                .rev()
                .find_map(|l| l.trim().parse::<u64>().ok())
        })
        .unwrap_or(0);

    let mut status = if out.exit_code == 0 { "ok" } else { "error" }.to_string();
    let cleaned_stdout: String = out
        .stdout
        .lines()
        .filter(|l| !l.trim().starts_with("__HD_SIZE__="))
        .collect::<Vec<_>>()
        .join("\n");
    let mut output_log = format!(
        "{}{}",
        cleaned_stdout,
        if out.stderr.is_empty() {
            String::new()
        } else {
            format!("\n[stderr]\n{}", out.stderr)
        }
    );

    // Automatically stream archive down to Local PC folder if configured
    let mut saved_local_path = String::new();
    let local_base = job.local_dir.trim();
    if status == "ok" && !local_base.is_empty() {
        let server_label = db
            .get_server_name_by_id(&job.server_id)
            .unwrap_or_else(|| job.server_id.clone());
        let server_slug = sanitize_slug(&server_label, 40);
        let local_target_dir = PathBuf::from(local_base).join(&server_slug);
        match std::fs::create_dir_all(&local_target_dir) {
            Ok(_) => {
                let local_file = local_target_dir.join(&filename);
                let local_file_str = local_file.to_string_lossy().to_string();
                match sftp::download_file(pool, &job.server_id, &archive_path, &local_file_str)
                    .await
                {
                    Ok(dl_bytes) => {
                        if dl_bytes > 0 {
                            size_bytes = dl_bytes;
                        }
                        saved_local_path = local_file_str.clone();
                        prune_local_archives(&local_target_dir, &safe_slug, ext, keep as usize);
                        if !output_log.is_empty() {
                            output_log.push('\n');
                        }
                        output_log.push_str(&format!(
                            "[Local] Đã lưu về máy: {local_file_str} ({dl_bytes} bytes)"
                        ));
                    }
                    Err(e) => {
                        status = "error".to_string();
                        if !output_log.is_empty() {
                            output_log.push('\n');
                        }
                        output_log.push_str(&format!("[Local Error] Không tải được về máy: {e}"));
                    }
                }
            }
            Err(e) => {
                status = "error".to_string();
                if !output_log.is_empty() {
                    output_log.push('\n');
                }
                output_log.push_str(&format!(
                    "[Local Error] Không tạo được thư mục {}: {e}",
                    local_target_dir.display()
                ));
            }
        }
    }

    let duration_ms = start.elapsed().as_millis() as u64;
    let run = BackupRunRecord {
        id: Uuid::new_v4().to_string(),
        job_id: job.id.clone(),
        server_id: job.server_id.clone(),
        job_name: job.name.clone(),
        kind: job.kind.clone(),
        archive_path,
        local_path: saved_local_path,
        size_bytes,
        status,
        duration_ms,
        output_log,
        created_at: Utc::now().timestamp(),
    };

    db.insert_backup_run(&run)?;
    Ok(run)
}

pub async fn pull_run_to_local(
    pool: &SshPool,
    db: &Database,
    run: &BackupRunRecord,
    local_dir: &str,
) -> AppResult<String> {
    let base = local_dir.trim();
    if base.is_empty() {
        return Err(AppError::InvalidInput(
            "Vui lòng chọn thư mục lưu trên máy.".into(),
        ));
    }
    let server_label = db
        .get_server_name_by_id(&run.server_id)
        .unwrap_or_else(|| run.server_id.clone());
    let server_slug = sanitize_slug(&server_label, 40);
    let target_dir = PathBuf::from(base).join(&server_slug);
    std::fs::create_dir_all(&target_dir)?;

    let fname = run
        .archive_path
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("backup.gz");
    let dest = target_dir.join(fname);
    let dest_str = dest.to_string_lossy().to_string();

    sftp::download_file(pool, &run.server_id, &run.archive_path, &dest_str).await?;
    let _ = db.update_backup_run_local_path(&run.id, &dest_str);
    Ok(dest_str)
}

fn build_restore_command(job: &BackupJob, archive_on_vps: &str) -> AppResult<String> {
    let arch = validate_safe_path(archive_on_vps)?;
    let container = job.docker_container.trim();
    let docker_prefix = if !container.is_empty() {
        let safe_c = validate_simple_ident(container, "docker container")?;
        format!("docker exec -i {safe_c} ")
    } else {
        String::new()
    };

    match job.kind.as_str() {
        "files" => Ok(format!("tar -xzf {} -C / 2>&1", shell_quote(arch))),
        "postgres" => {
            let db_name = validate_simple_ident(&job.source_target, "database name")?;
            let user = if job.db_user.trim().is_empty() {
                "postgres".to_string()
            } else {
                validate_simple_ident(&job.db_user, "db user")?
            };
            Ok(format!(
                "{PIPEFAIL}\ngunzip -c {} | {docker_prefix}psql -v ON_ERROR_STOP=1 --single-transaction -U {user} -d {db_name} 2>&1",
                shell_quote(arch)
            ))
        }
        "mysql" => {
            let db_name = validate_simple_ident(&job.source_target, "database name")?;
            let user = if job.db_user.trim().is_empty() {
                "root".to_string()
            } else {
                validate_simple_ident(&job.db_user, "db user")?
            };
            Ok(format!(
                "{PIPEFAIL}\ngunzip -c {} | {docker_prefix}mysql -u {user} {db_name} 2>&1",
                shell_quote(arch)
            ))
        }
        "mongodb" => Ok(format!(
            "{docker_prefix}mongorestore --archive --gzip --drop < {} 2>&1",
            shell_quote(arch)
        )),
        other => Err(AppError::InvalidInput(format!(
            "Unsupported restore kind: {other}"
        ))),
    }
}

pub async fn restore_backup_run(
    pool: &SshPool,
    job: &BackupJob,
    run: &BackupRunRecord,
) -> AppResult<String> {
    let restore_cmd = build_restore_command(job, &run.archive_path)?;
    let out = pool.exec_command(&run.server_id, &restore_cmd, 240).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "Restore failed (exit {}): {}{}",
            out.exit_code, out.stdout, out.stderr
        )));
    }
    Ok(format!(
        "Đã khôi phục {} từ {}",
        job.source_target, run.archive_path
    ))
}

/// Uploads a local archive file from this PC onto the VPS (/tmp), restores it into the
/// job's target database or folder, and cleans up the temporary file afterward.
pub async fn restore_from_local_file(
    pool: &SshPool,
    job: &BackupJob,
    local_file_path: &str,
) -> AppResult<String> {
    let p = Path::new(local_file_path);
    if !p.is_file() {
        return Err(AppError::NotFound(format!(
            "Không tìm thấy tệp sao lưu trên máy: {local_file_path}"
        )));
    }
    let ext = match job.kind.as_str() {
        "files" => "tar.gz",
        "postgres" | "mysql" => "sql.gz",
        "mongodb" => "archive.gz",
        _ => "gz",
    };
    let tmp_remote = format!("/tmp/hostdeck_restore_{}.{ext}", Uuid::new_v4().simple());
    sftp::upload_file(pool, &job.server_id, local_file_path, &tmp_remote).await?;

    let restore_cmd = build_restore_command(job, &tmp_remote)?;
    let out = pool.exec_command(&job.server_id, &restore_cmd, 240).await;
    let _ = pool
        .exec_command(
            &job.server_id,
            &format!("rm -f {}", shell_quote(&tmp_remote)),
            10,
        )
        .await;

    let out = out?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "Khôi phục từ máy thất bại (exit {}): {}{}",
            out.exit_code, out.stdout, out.stderr
        )));
    }
    let fname = p
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(local_file_path);
    Ok(format!("Đã tải lên & khôi phục {} từ máy ({fname}).", job.source_target))
}

pub fn list_local_backup_files(dir: &str) -> AppResult<Vec<LocalBackupFile>> {
    let root = Path::new(dir.trim());
    if !root.exists() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let is_archive = |name: &str| {
        let low = name.to_lowercase();
        low.ends_with(".tar.gz")
            || low.ends_with(".sql.gz")
            || low.ends_with(".archive.gz")
            || low.ends_with(".gz")
            || low.ends_with(".zip")
    };

    let push_file = |p: &Path, server_folder: &str, out: &mut Vec<LocalBackupFile>| {
        let Ok(meta) = std::fs::metadata(p) else {
            return;
        };
        if !meta.is_file() {
            return;
        }
        let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
            return;
        };
        if !is_archive(name) {
            return;
        }
        let modified_at = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        out.push(LocalBackupFile {
            name: name.to_string(),
            path: p.to_string_lossy().to_string(),
            server_folder: server_folder.to_string(),
            size_bytes: meta.len(),
            modified_at,
        });
    };

    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                push_file(&p, "", &mut out);
            } else if p.is_dir() {
                let sub_name = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_string();
                if let Ok(sub_entries) = std::fs::read_dir(&p) {
                    for se in sub_entries.flatten() {
                        push_file(&se.path(), &sub_name, &mut out);
                    }
                }
            }
        }
    }

    out.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sanitize_slug() {
        assert_eq!(sanitize_slug("DB Prod #1!", 36), "DB_Prod__1");
        assert_eq!(sanitize_slug("///", 36), "backup");
    }

    #[test]
    fn restore_reports_broken_archives_and_sql_errors() {
        let mut job = BackupJob {
            id: "j1".into(),
            server_id: "s1".into(),
            name: "db".into(),
            kind: "postgres".into(),
            source_target: "app".into(),
            db_user: String::new(),
            docker_container: "pg".into(),
            dest_dir: String::new(),
            local_dir: String::new(),
            rclone_remote: String::new(),
            keep_last: 3,
            created_at: 0,
        };
        let cmd = build_restore_command(&job, "/b/a.sql.gz").unwrap();
        assert!(cmd.starts_with(PIPEFAIL));
        assert!(cmd.contains("ON_ERROR_STOP=1 --single-transaction"));
        job.kind = "mongodb".into();
        // The archive lives on the host, outside the container.
        assert!(build_restore_command(&job, "/b/a.archive.gz").unwrap().contains("< '/b/a.archive.gz'"));
    }

    #[test]
    fn test_list_and_prune_local_backups() {
        let tmp = std::env::temp_dir().join(format!("hd_bk_test_{}", Uuid::new_v4().simple()));
        let sub = tmp.join("prod-sg-01");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("db_20260101_010000.sql.gz"), b"111").unwrap();
        std::fs::write(sub.join("db_20260102_010000.sql.gz"), b"2222").unwrap();
        std::fs::write(sub.join("db_20260103_010000.sql.gz"), b"33333").unwrap();
        std::fs::write(sub.join("readme.txt"), b"ignore").unwrap();

        let listed = list_local_backup_files(&tmp.to_string_lossy()).unwrap();
        assert_eq!(listed.len(), 3);
        assert_eq!(listed[0].server_folder, "prod-sg-01");

        prune_local_archives(&sub, "db", "sql.gz", 2);
        let after = list_local_backup_files(&tmp.to_string_lossy()).unwrap();
        assert_eq!(after.len(), 2);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
