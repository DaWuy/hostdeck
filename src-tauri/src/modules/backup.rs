use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::modules::{shell_quote, validate_safe_path};
use crate::ssh::pool::SshPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupJob {
    pub id: String,
    pub server_id: String,
    pub name: String,
    pub kind: String, // "files" | "postgres" | "mysql" | "mongodb"
    pub source_target: String, // directory path OR database name
    pub docker_container: String, // optional container name to exec dump inside
    pub db_user: String,
    pub dest_dir: String,
    pub rclone_remote: String, // optional e.g. "r2:my-backups/vps1"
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
    pub size_bytes: u64,
    pub status: String, // "ok" | "error"
    pub duration_ms: u64,
    pub output_log: String,
    pub created_at: i64,
}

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

pub async fn run_backup_job(
    pool: &SshPool,
    db: &Database,
    job: &BackupJob,
) -> AppResult<BackupRunRecord> {
    let start = std::time::Instant::now();
    let ts_slug = Utc::now().format("%Y%m%d_%H%M%S");
    let safe_slug: String = job
        .name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .take(36)
        .collect();
    let dest_dir = validate_safe_path(if job.dest_dir.trim().is_empty() {
        "/var/backups/nodepilot"
    } else {
        job.dest_dir.trim()
    })?;

    let ext = match job.kind.as_str() {
        "files" => "tar.gz",
        "postgres" | "mysql" => "sql.gz",
        "mongodb" => "archive.gz",
        other => return Err(AppError::InvalidInput(format!("Unsupported backup kind: {other}"))),
    };

    let archive_path = format!("{dest_dir}/{safe_slug}_{ts_slug}.{ext}");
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
            format!("tar -czf {} {}", shell_quote(&archive_path), shell_quote(src))
        }
        "postgres" => {
            let db_name = validate_simple_ident(&job.source_target, "database name")?;
            let user = if job.db_user.trim().is_empty() {
                "postgres".to_string()
            } else {
                validate_simple_ident(&job.db_user, "db user")?
            };
            format!(
                "{docker_prefix}pg_dump -U {user} {db_name} | gzip > {}",
                shell_quote(&archive_path)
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
                shell_quote(&archive_path)
            )
        }
        "mongodb" => {
            let db_name = validate_simple_ident(&job.source_target, "database name")?;
            format!(
                "{docker_prefix}mongodump --db={db_name} --archive --gzip > {}",
                shell_quote(&archive_path)
            )
        }
        _ => unreachable!(),
    };

    let rclone_step = if !job.rclone_remote.trim().is_empty() {
        let remote = job.rclone_remote.trim();
        if !remote
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '/' | '-' | '_' | '.'))
        {
            return Err(AppError::InvalidInput("Invalid rclone remote path.".into()));
        }
        format!(
            " && rclone copy {} {} 2>&1",
            shell_quote(&archive_path),
            shell_quote(remote)
        )
    } else {
        String::new()
    };

    let keep = job.keep_last.clamp(1, 100);
    let prune_step = format!(
        " && ls -1t {dest}/{slug}_*.{ext} 2>/dev/null | tail -n +{keep_plus} | xargs -r rm -f",
        dest = shell_quote(dest_dir),
        slug = safe_slug,
        keep_plus = keep + 1
    );

    let full_cmd = format!(
        "mkdir -p {dest} && ({dump_cmd}){rclone_step}{prune_step} && stat -c '%s' {arch} 2>/dev/null || echo 0",
        dest = shell_quote(dest_dir),
        arch = shell_quote(&archive_path)
    );

    let out = pool.exec_command(&job.server_id, &full_cmd, 180).await?;
    let duration_ms = start.elapsed().as_millis() as u64;
    let size_bytes = out
        .stdout
        .lines()
        .last()
        .and_then(|l| l.trim().parse::<u64>().ok())
        .unwrap_or(0);

    let status = if out.exit_code == 0 { "ok" } else { "error" }.to_string();
    let output_log = format!(
        "{}{}",
        out.stdout,
        if out.stderr.is_empty() {
            String::new()
        } else {
            format!("\n[stderr]\n{}", out.stderr)
        }
    );

    let run = BackupRunRecord {
        id: Uuid::new_v4().to_string(),
        job_id: job.id.clone(),
        server_id: job.server_id.clone(),
        job_name: job.name.clone(),
        kind: job.kind.clone(),
        archive_path,
        size_bytes,
        status,
        duration_ms,
        output_log,
        created_at: Utc::now().timestamp(),
    };

    db.insert_backup_run(&run)?;
    Ok(run)
}

pub async fn restore_backup_run(
    pool: &SshPool,
    job: &BackupJob,
    run: &BackupRunRecord,
) -> AppResult<String> {
    let arch = validate_safe_path(&run.archive_path)?;
    let container = job.docker_container.trim();
    let docker_prefix = if !container.is_empty() {
        let safe_c = validate_simple_ident(container, "docker container")?;
        format!("docker exec -i {safe_c} ")
    } else {
        String::new()
    };

    let restore_cmd = match job.kind.as_str() {
        "files" => format!("tar -xzf {} -C / 2>&1", shell_quote(arch)),
        "postgres" => {
            let db_name = validate_simple_ident(&job.source_target, "database name")?;
            let user = if job.db_user.trim().is_empty() {
                "postgres".to_string()
            } else {
                validate_simple_ident(&job.db_user, "db user")?
            };
            format!(
                "gunzip -c {} | {docker_prefix}psql -U {user} -d {db_name} 2>&1",
                shell_quote(arch)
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
                "gunzip -c {} | {docker_prefix}mysql -u {user} {db_name} 2>&1",
                shell_quote(arch)
            )
        }
        "mongodb" => format!(
            "{docker_prefix}mongorestore --archive={} --gzip --drop 2>&1",
            shell_quote(arch)
        ),
        other => return Err(AppError::InvalidInput(format!("Unsupported restore kind: {other}"))),
    };

    let out = pool.exec_command(&run.server_id, &restore_cmd, 180).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "Restore failed (exit {}): {}{}",
            out.exit_code, out.stdout, out.stderr
        )));
    }
    Ok(format!("Successfully restored {} from {}", job.source_target, run.archive_path))
}
