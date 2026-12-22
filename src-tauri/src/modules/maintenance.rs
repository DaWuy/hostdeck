use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::models::ExecCommandOutput;
use crate::modules::{shell_quote, validate_safe_path};
use crate::ssh::pool::SshPool;

// --- Cron Jobs ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CronJob {
    pub index: usize,
    pub schedule: String,
    pub command: String,
    pub enabled: bool,
    pub comment: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCronJobsInput {
    pub jobs: Vec<CronJob>,
}

// --- Packages ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpgradablePackage {
    pub name: String,
    pub current_version: String,
    pub new_version: String,
    pub is_security: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageStatus {
    pub manager: String, // "apt" | "dnf" | "yum" | "apk" | "pacman" | "unknown"
    pub upgradable: Vec<UpgradablePackage>,
    pub reboot_required: bool,
}

// --- Disk Space Analyzer ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskUsageEntry {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
    pub pct_of_parent: f64,
}

// --- System Info / Maintenance ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemMaintenanceInfo {
    pub hostname: String,
    pub timezone: String,
    pub swap_total_mb: u64,
    pub swap_used_mb: u64,
    pub swap_files: Vec<String>,
    pub reboot_required: bool,
}

pub async fn list_cron_jobs(pool: &SshPool, server_id: &str) -> AppResult<Vec<CronJob>> {
    let out = pool
        .exec_command(server_id, "crontab -l 2>/dev/null || true", 10)
        .await?;
    Ok(parse_crontab(&out.stdout))
}

pub async fn save_cron_jobs(
    pool: &SshPool,
    server_id: &str,
    jobs: &[CronJob],
) -> AppResult<Vec<CronJob>> {
    let current = pool.exec_command(server_id, "crontab -l", 10).await?;
    let reason = current.stderr.to_lowercase();
    let has_none = ["no crontab", "no such file", "can't open"].iter().any(|m| reason.contains(m));
    if current.exit_code != 0 && !has_none {
        return Err(AppError::Ssh(format!(
            "Cannot read the current crontab, nothing was saved: {}",
            current.stderr.trim()
        )));
    }

    let mut content = format!("{CRONTAB_HEADER}\n");
    for line in unmanaged_crontab_lines(&current.stdout) {
        content.push_str(line);
        content.push('\n');
    }
    for job in jobs {
        let sched = job.schedule.trim();
        let cmd = job.command.trim();
        if sched.is_empty() || cmd.is_empty() {
            continue;
        }
        if sched.contains('\n') || cmd.contains('\n') {
            return Err(AppError::InvalidInput(
                "Cron schedule/command cannot contain newlines.".into(),
            ));
        }
        if !job.comment.trim().is_empty() {
            content.push_str(&format!("# np: {}\n", job.comment.trim().replace('\n', " ")));
        }
        if job.enabled {
            content.push_str(&format!("{sched} {cmd}\n"));
        } else {
            content.push_str(&format!("#disabled# {sched} {cmd}\n"));
        }
    }

    let install_cmd = format!("printf '%s' {} | crontab - 2>&1", shell_quote(&content));
    let out = pool.exec_command(server_id, &install_cmd, 12).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "Failed to save crontab: {}{}",
            out.stdout, out.stderr
        )));
    }
    list_cron_jobs(pool, server_id).await
}

pub async fn run_cron_now(
    pool: &SshPool,
    server_id: &str,
    command: &str,
) -> AppResult<ExecCommandOutput> {
    if command.trim().is_empty() {
        return Err(AppError::InvalidInput("Command is empty.".into()));
    }
    pool.exec_command(server_id, command, 45).await
}

pub const PKG_LIST_CMD: &str = r#"echo "===MGR==="
if command -v apt >/dev/null 2>&1; then echo "apt"
elif command -v dnf >/dev/null 2>&1; then echo "dnf"
elif command -v yum >/dev/null 2>&1; then echo "yum"
elif command -v apk >/dev/null 2>&1; then echo "apk"
elif command -v pacman >/dev/null 2>&1; then echo "pacman"
else echo "unknown"; fi
echo "===REBOOT==="
if [ -f /var/run/reboot-required ]; then echo "yes"; else echo "no"; fi
echo "===LIST==="
if command -v apt >/dev/null 2>&1; then
  apt list --upgradable 2>/dev/null | grep -v '^Listing'
elif command -v dnf >/dev/null 2>&1; then
  dnf check-update -q 2>/dev/null || true
elif command -v apk >/dev/null 2>&1; then
  apk list -u 2>/dev/null || true
fi"#;

pub async fn list_packages(pool: &SshPool, server_id: &str) -> AppResult<PackageStatus> {
    let out = pool.exec_command(server_id, PKG_LIST_CMD, 20).await?;
    Ok(parse_package_status(&out.stdout))
}

pub async fn upgrade_packages(
    pool: &SshPool,
    server_id: &str,
    refresh_only: bool,
) -> AppResult<ExecCommandOutput> {
    let cmd = if refresh_only {
        r#"if command -v apt-get >/dev/null 2>&1; then DEBIAN_FRONTEND=noninteractive apt-get update 2>&1
elif command -v dnf >/dev/null 2>&1; then dnf makecache 2>&1
elif command -v apk >/dev/null 2>&1; then apk update 2>&1
else echo "Unsupported package manager"; exit 1; fi"#
    } else {
        r#"if command -v apt-get >/dev/null 2>&1; then DEBIAN_FRONTEND=noninteractive apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y 2>&1
elif command -v dnf >/dev/null 2>&1; then dnf upgrade -y 2>&1
elif command -v apk >/dev/null 2>&1; then apk upgrade 2>&1
else echo "Unsupported package manager"; exit 1; fi"#
    };
    pool.exec_command(server_id, cmd, 120).await
}

pub async fn analyze_disk_usage(
    pool: &SshPool,
    server_id: &str,
    path: &str,
) -> AppResult<Vec<DiskUsageEntry>> {
    let safe = validate_safe_path(path)?;
    let cmd = format!(
        "du -x -B1 --max-depth=1 -- {} 2>/dev/null | sort -nr | head -n 25",
        shell_quote(safe)
    );
    let out = pool.exec_command(server_id, &cmd, 30).await?;
    Ok(parse_disk_usage(&out.stdout, safe))
}

pub const MAINT_INFO_CMD: &str = r#"echo "===HOST==="
hostname 2>/dev/null || cat /etc/hostname 2>/dev/null
echo "===TZ==="
timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || echo "UTC"
echo "===SWAP==="
free -m 2>/dev/null | awk '/^Swap:/ {print $2, $3}'
echo "===SWAPFILES==="
swapon --show=NAME,SIZE,USED --noheadings 2>/dev/null || true
echo "===REBOOT==="
if [ -f /var/run/reboot-required ]; then echo "yes"; else echo "no"; fi"#;

pub async fn get_maintenance_info(
    pool: &SshPool,
    server_id: &str,
) -> AppResult<SystemMaintenanceInfo> {
    let out = pool.exec_command(server_id, MAINT_INFO_CMD, 12).await?;
    Ok(parse_maintenance_info(&out.stdout))
}

pub async fn set_hostname(
    pool: &SshPool,
    server_id: &str,
    hostname: &str,
) -> AppResult<String> {
    let h = hostname.trim();
    if h.is_empty()
        || h.len() > 63
        || !h
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.'))
    {
        return Err(AppError::InvalidInput(format!("Invalid hostname: {h}")));
    }
    let cmd = format!("hostnamectl set-hostname {h} 2>&1 || hostname {h} 2>&1");
    let out = pool.exec_command(server_id, &cmd, 12).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "Failed to set hostname: {}{}",
            out.stdout, out.stderr
        )));
    }
    Ok(format!("Hostname updated to '{h}'"))
}

pub async fn set_timezone(
    pool: &SshPool,
    server_id: &str,
    timezone: &str,
) -> AppResult<String> {
    let tz = timezone.trim();
    if tz.is_empty()
        || tz.len() > 64
        || !tz
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '-' | '+'))
    {
        return Err(AppError::InvalidInput(format!("Invalid timezone: {tz}")));
    }
    let cmd = format!("timedatectl set-timezone {tz} 2>&1");
    let out = pool.exec_command(server_id, &cmd, 12).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "Failed to set timezone: {}{}",
            out.stdout, out.stderr
        )));
    }
    Ok(format!("Timezone updated to '{tz}'"))
}

pub async fn create_swapfile(
    pool: &SshPool,
    server_id: &str,
    size_gb: u32,
) -> AppResult<String> {
    if !(1..=16).contains(&size_gb) {
        return Err(AppError::InvalidInput(
            "Swap size must be between 1 GB and 16 GB.".into(),
        ));
    }
    let cmd = format!(
        "(fallocate -l {size_gb}G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count={}) && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && (grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab) 2>&1",
        size_gb * 1024
    );
    let out = pool.exec_command(server_id, &cmd, 60).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "Swap creation failed: {}{}",
            out.stdout, out.stderr
        )));
    }
    Ok(format!("Created and activated {size_gb} GB swapfile at /swapfile"))
}

// --- Parsers ---

const CRONTAB_HEADER: &str = "# Managed by NodePilot";

/// Lines the job list cannot show (`PATH=`, `MAILTO=`, plain comments) and must not lose.
fn unmanaged_crontab_lines(raw: &str) -> Vec<&str> {
    raw.lines()
        .map(str::trim)
        .filter(|l| {
            !l.is_empty()
                && *l != CRONTAB_HEADER
                && !l.starts_with("# np:")
                && parse_crontab(l).is_empty()
        })
        .collect()
}

pub fn parse_crontab(raw: &str) -> Vec<CronJob> {
    let mut jobs = Vec::new();
    let mut pending_comment = String::new();

    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if let Some(rest) = t.strip_prefix("# np:") {
            pending_comment = rest.trim().to_string();
            continue;
        }
        if let Some(rest) = t.strip_prefix("#disabled#") {
            if let Some((sched, cmd)) = split_cron_line(rest.trim()) {
                jobs.push(CronJob {
                    index: jobs.len(),
                    schedule: sched,
                    command: cmd,
                    enabled: false,
                    comment: std::mem::take(&mut pending_comment),
                });
            }
            continue;
        }
        if t.starts_with('#') {
            continue;
        }
        if t.contains('=') && !t.starts_with('@') && !t.chars().next().is_some_and(|c| c.is_ascii_digit() || c == '*') {
            continue; // environment var like SHELL=/bin/bash
        }
        if let Some((sched, cmd)) = split_cron_line(t) {
            jobs.push(CronJob {
                index: jobs.len(),
                schedule: sched,
                command: cmd,
                enabled: true,
                comment: std::mem::take(&mut pending_comment),
            });
        }
    }
    jobs
}

fn split_cron_line(line: &str) -> Option<(String, String)> {
    if line.starts_with('@') {
        let mut iter = line.splitn(2, char::is_whitespace);
        let sched = iter.next()?.trim().to_string();
        let cmd = iter.next()?.trim().to_string();
        if cmd.is_empty() {
            return None;
        }
        return Some((sched, cmd));
    }
    // Only the schedule is normalized: spacing inside the command can be significant.
    let mut rest = line.trim();
    let mut fields = Vec::with_capacity(5);
    for _ in 0..5 {
        let (field, tail) = rest.split_once(char::is_whitespace)?;
        fields.push(field);
        rest = tail.trim_start();
    }
    if rest.is_empty() {
        return None;
    }
    Some((fields.join(" "), rest.to_string()))
}

pub fn parse_package_status(raw: &str) -> PackageStatus {
    let mut manager = "unknown".to_string();
    let mut reboot_required = false;
    let mut list_sec = String::new();
    let mut mode = 0;

    for line in raw.lines() {
        let t = line.trim();
        if t == "===MGR===" {
            mode = 1;
            continue;
        }
        if t == "===REBOOT===" {
            mode = 2;
            continue;
        }
        if t == "===LIST===" {
            mode = 3;
            continue;
        }
        match mode {
            1 if !t.is_empty() => manager = t.to_string(),
            2 if !t.is_empty() => reboot_required = t == "yes",
            3 => {
                list_sec.push_str(line);
                list_sec.push('\n');
            }
            _ => {}
        }
    }

    let mut upgradable = Vec::new();
    for line in list_sec.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if manager == "apt" {
            // e.g. openssl/noble-security 3.0.13-0ubuntu3.4 amd64 [upgradable from: 3.0.13-0ubuntu3.1]
            let parts: Vec<&str> = t.split_whitespace().collect();
            if parts.len() >= 2 {
                let (name, repo) = parts[0].split_once('/').unwrap_or((parts[0], ""));
                let new_version = parts[1].to_string();
                let current_version = t
                    .split("upgradable from:")
                    .nth(1)
                    .map(|s| s.trim_end_matches(']').trim().to_string())
                    .unwrap_or_else(|| "installed".into());
                let is_security = repo.to_lowercase().contains("security");
                upgradable.push(UpgradablePackage {
                    name: name.to_string(),
                    current_version,
                    new_version,
                    is_security,
                });
            }
        } else {
            let parts: Vec<&str> = t.split_whitespace().collect();
            if parts.len() >= 2 {
                upgradable.push(UpgradablePackage {
                    name: parts[0].to_string(),
                    current_version: "installed".into(),
                    new_version: parts[1].to_string(),
                    is_security: t.to_lowercase().contains("security"),
                });
            }
        }
    }

    upgradable.sort_by(|a, b| b.is_security.cmp(&a.is_security).then_with(|| a.name.cmp(&b.name)));

    PackageStatus {
        manager,
        upgradable,
        reboot_required,
    }
}

pub fn parse_disk_usage(raw: &str, parent_path: &str) -> Vec<DiskUsageEntry> {
    let mut rows: Vec<(String, u64)> = Vec::new();
    let mut parent_total: u64 = 0;

    for line in raw.lines() {
        let mut parts = line.split_whitespace();
        let Some(size_s) = parts.next() else { continue };
        let Ok(size) = size_s.parse::<u64>() else { continue };
        let path = parts.collect::<Vec<_>>().join(" ");
        if path.is_empty() {
            continue;
        }
        if path == parent_path || path.trim_end_matches('/') == parent_path.trim_end_matches('/') {
            parent_total = parent_total.max(size);
            continue;
        }
        rows.push((path, size));
    }

    if parent_total == 0 {
        parent_total = rows.iter().map(|(_, s)| *s).sum::<u64>().max(1);
    }

    rows.into_iter()
        .map(|(path, size_bytes)| {
            let name = path.rsplit('/').next().unwrap_or(&path).to_string();
            let pct_of_parent =
                ((size_bytes as f64 / parent_total as f64) * 1000.0).round() / 10.0;
            DiskUsageEntry {
                path,
                name,
                size_bytes,
                pct_of_parent: pct_of_parent.clamp(0.0, 100.0),
            }
        })
        .collect()
}

pub fn parse_maintenance_info(raw: &str) -> SystemMaintenanceInfo {
    let mut hostname = "linux-vps".to_string();
    let mut timezone = "UTC".to_string();
    let mut swap_total_mb = 0;
    let mut swap_used_mb = 0;
    let mut swap_files = Vec::new();
    let mut reboot_required = false;
    let mut mode = 0;

    for line in raw.lines() {
        let t = line.trim();
        match t {
            "===HOST===" => { mode = 1; continue; }
            "===TZ===" => { mode = 2; continue; }
            "===SWAP===" => { mode = 3; continue; }
            "===SWAPFILES===" => { mode = 4; continue; }
            "===REBOOT===" => { mode = 5; continue; }
            _ => {}
        }
        if t.is_empty() {
            continue;
        }
        match mode {
            1 => hostname = t.to_string(),
            2 => timezone = t.to_string(),
            3 => {
                let parts: Vec<&str> = t.split_whitespace().collect();
                if parts.len() >= 2 {
                    swap_total_mb = parts[0].parse().unwrap_or(0);
                    swap_used_mb = parts[1].parse().unwrap_or(0);
                }
            }
            4 => swap_files.push(t.to_string()),
            5 => reboot_required = t == "yes",
            _ => {}
        }
    }

    SystemMaintenanceInfo {
        hostname,
        timezone,
        swap_total_mb,
        swap_used_mb,
        swap_files,
        reboot_required,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crontab_lines_outside_the_job_list_are_kept() {
        let raw = "# Managed by NodePilot\nMAILTO=ops\n# my note\n# np: Backup\n*/5  * * * * echo \"a  b\"\n#disabled# @daily /x\n";
        assert_eq!(unmanaged_crontab_lines(raw), ["MAILTO=ops", "# my note"]);
        let jobs = parse_crontab(raw);
        assert_eq!(jobs.len(), 2);
        assert_eq!(jobs[0].schedule, "*/5 * * * *");
        assert_eq!(jobs[0].command, "echo \"a  b\"");
    }
}
