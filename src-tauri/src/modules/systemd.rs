use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::modules::{shell_quote, validate_safe_path, validate_unit_name};
use crate::ssh::pool::SshPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemdService {
    pub unit: String,
    pub load_state: String,
    pub active_state: String,
    pub sub_state: String,
    pub enabled_state: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogQueryResult {
    pub source: String,
    pub lines: Vec<String>,
}

pub const SYSTEMD_LIST_CMD: &str = r#"echo "===UNITS==="
systemctl list-units --type=service --all --no-pager --no-legend --plain 2>/dev/null
echo "===FILES==="
systemctl list-unit-files --type=service --no-pager --no-legend 2>/dev/null"#;

pub async fn list_services(pool: &SshPool, server_id: &str) -> AppResult<Vec<SystemdService>> {
    let out = pool.exec_command(server_id, SYSTEMD_LIST_CMD, 15).await?;
    Ok(parse_systemd_services(&out.stdout))
}

pub async fn control_service(
    pool: &SshPool,
    server_id: &str,
    unit: &str,
    action: &str,
) -> AppResult<String> {
    let safe_unit = validate_unit_name(unit)?;
    let safe_action = match action {
        "start" | "stop" | "restart" | "reload" | "enable" | "disable" => action,
        other => {
            return Err(AppError::InvalidInput(format!(
                "Unsupported systemd action: {other}"
            )))
        }
    };
    let cmd = format!("systemctl {safe_action} {safe_unit} 2>&1");
    let out = pool.exec_command(server_id, &cmd, 25).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "systemctl {safe_action} {safe_unit} failed (exit {}): {}{}",
            out.exit_code, out.stdout, out.stderr
        )));
    }
    Ok(format!("Successfully ran `systemctl {safe_action} {safe_unit}`"))
}

pub async fn get_unit_file(pool: &SshPool, server_id: &str, unit: &str) -> AppResult<String> {
    let safe_unit = validate_unit_name(unit)?;
    let cmd = format!("systemctl cat {safe_unit} --no-pager 2>&1");
    let out = pool.exec_command(server_id, &cmd, 12).await?;
    Ok(out.stdout)
}

pub async fn query_journal_logs(
    pool: &SshPool,
    server_id: &str,
    unit: Option<&str>,
    lines: u32,
    priority: Option<&str>,
    grep: Option<&str>,
) -> AppResult<LogQueryResult> {
    let n = lines.clamp(10, 1000);
    let mut cmd = format!("journalctl -n {n} --no-pager -o short-iso");
    let mut source = "systemd-journal".to_string();

    if let Some(u) = unit.map(str::trim).filter(|s| !s.is_empty()) {
        let safe_unit = validate_unit_name(u)?;
        cmd.push_str(&format!(" -u {safe_unit}"));
        source = safe_unit.to_string();
    }

    if let Some(prio) = priority.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        let p = match prio {
            "emerg" | "alert" | "crit" | "err" | "warning" | "notice" | "info" | "debug" => prio,
            other => {
                return Err(AppError::InvalidInput(format!(
                    "Invalid journal priority: {other}"
                )))
            }
        };
        cmd.push_str(&format!(" -p {p}"));
    }

    if let Some(q) = grep.map(str::trim).filter(|s| !s.is_empty()) {
        cmd.push_str(&format!(" | grep -i -F -- {}", shell_quote(q)));
    }

    cmd.push_str(" 2>&1");
    let out = pool.exec_command(server_id, &cmd, 15).await?;
    let log_lines: Vec<String> = out
        .stdout
        .lines()
        .map(str::to_string)
        .filter(|l| !l.is_empty())
        .collect();

    Ok(LogQueryResult {
        source,
        lines: log_lines,
    })
}

pub async fn tail_log_file(
    pool: &SshPool,
    server_id: &str,
    path: &str,
    lines: u32,
    grep: Option<&str>,
) -> AppResult<LogQueryResult> {
    let safe_path = validate_safe_path(path)?;
    let n = lines.clamp(10, 1000);
    let mut cmd = format!("tail -n {n} -- {}", shell_quote(safe_path));
    if let Some(q) = grep.map(str::trim).filter(|s| !s.is_empty()) {
        cmd.push_str(&format!(" | grep -i -F -- {}", shell_quote(q)));
    }
    cmd.push_str(" 2>&1");
    let out = pool.exec_command(server_id, &cmd, 15).await?;
    let log_lines: Vec<String> = out.stdout.lines().map(str::to_string).collect();
    Ok(LogQueryResult {
        source: safe_path.to_string(),
        lines: log_lines,
    })
}

pub fn parse_systemd_services(raw: &str) -> Vec<SystemdService> {
    let mut unit_section = String::new();
    let mut files_section = String::new();
    let mut mode = 0;

    for line in raw.lines() {
        let t = line.trim();
        if t == "===UNITS===" {
            mode = 1;
            continue;
        }
        if t == "===FILES===" {
            mode = 2;
            continue;
        }
        if mode == 1 {
            unit_section.push_str(line);
            unit_section.push('\n');
        } else if mode == 2 {
            files_section.push_str(line);
            files_section.push('\n');
        }
    }

    let mut enabled_map: HashMap<String, String> = HashMap::new();
    for line in files_section.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 2 && parts[0].ends_with(".service") {
            enabled_map.insert(parts[0].to_string(), parts[1].to_string());
        }
    }

    let mut services = Vec::new();
    for line in unit_section.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed.split_whitespace().collect();
        if parts.len() < 4 {
            continue;
        }
        let unit = parts[0].trim_start_matches('●').trim().to_string();
        if !unit.ends_with(".service") {
            continue;
        }
        let load_state = parts[1].to_string();
        let active_state = parts[2].to_string();
        let sub_state = parts[3].to_string();
        let description = if parts.len() > 4 {
            parts[4..].join(" ")
        } else {
            String::new()
        };
        let enabled_state = enabled_map
            .get(&unit)
            .cloned()
            .unwrap_or_else(|| "static".to_string());

        services.push(SystemdService {
            unit,
            load_state,
            active_state,
            sub_state,
            enabled_state,
            description,
        });
    }

    services.sort_by(|a, b| {
        let rank = |s: &SystemdService| match (s.active_state.as_str(), s.sub_state.as_str()) {
            ("failed", _) => 0,
            ("active", "running") => 1,
            ("active", _) => 2,
            _ => 3,
        };
        rank(a).cmp(&rank(b)).then_with(|| a.unit.cmp(&b.unit))
    });

    services
}
