use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::modules::shell_quote;
use crate::ssh::pool::SshPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pm2Process {
    pub pm_id: i64,
    pub name: String,
    pub status: String, // online | stopped | errored | launching
    pub mode: String,   // fork | cluster
    pub pid: i64,
    pub cpu: f64,
    pub memory_bytes: u64,
    pub uptime_ms: i64,
    pub restarts: i64,
    pub script: String,
    pub cwd: String,
    pub node_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pm2Overview {
    pub installed: bool,
    pub version: String,
    pub processes: Vec<Pm2Process>,
}

const PATH_BOOTSTRAP: &str = r#"export PATH="$HOME/.nvm/versions/node/$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | tail -n1)/bin:$HOME/.fnm/current/bin:$HOME/.volta/bin:/usr/local/bin:/usr/bin:/bin:$PATH""#;

pub fn validate_pm2_target(val: &str) -> AppResult<&str> {
    let t = val.trim();
    if t.is_empty() || t.len() > 128 {
        return Err(AppError::InvalidInput("Invalid PM2 process name or ID.".into()));
    }
    if !t
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '/'))
    {
        return Err(AppError::InvalidInput(format!(
            "Unsafe characters in PM2 target: {t}"
        )));
    }
    Ok(t)
}

pub async fn get_overview(pool: &SshPool, server_id: &str) -> AppResult<Pm2Overview> {
    let cmd = format!(
        r#"{PATH_BOOTSTRAP}
if ! command -v pm2 >/dev/null 2>&1; then
  echo "PM2_NOT_INSTALLED"
  exit 0
fi
echo "===VER==="
pm2 -v 2>/dev/null | tail -n1
echo "===JLIST==="
pm2 jlist 2>/dev/null || echo "[]""#
    );
    let out = pool.exec_command(server_id, &cmd, 15).await?;
    Ok(parse_pm2_overview(&out.stdout))
}

pub fn parse_pm2_overview(raw: &str) -> Pm2Overview {
    if raw.contains("PM2_NOT_INSTALLED") {
        return Pm2Overview {
            installed: false,
            version: String::new(),
            processes: Vec::new(),
        };
    }

    let mut version = String::new();
    let mut json_buf = String::new();
    let mut section = "";

    for line in raw.lines() {
        let t = line.trim();
        if t == "===VER===" {
            section = "ver";
            continue;
        }
        if t == "===JLIST===" {
            section = "jlist";
            continue;
        }
        match section {
            "ver" if !t.is_empty() => version = t.to_string(),
            "jlist" => {
                json_buf.push_str(line);
                json_buf.push('\n');
            }
            _ => {}
        }
    }

    // PM2 sometimes prints `[PM2] Spawning PM2 daemon...` banner lines before the JSON array.
    // Find the first `[` whose slice parses as a valid JSON array.
    let parsed_array = json_buf
        .match_indices('[')
        .find_map(|(idx, _)| match serde_json::from_str::<Value>(&json_buf[idx..]) {
            Ok(Value::Array(arr)) => Some(arr),
            _ => None,
        });

    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut processes = Vec::new();
    if let Some(arr) = parsed_array {
        for item in arr {
            let env = &item["pm2_env"];
            let monit = &item["monit"];
            let pm_id = item["pm_id"].as_i64().unwrap_or(0);
            let name = item["name"]
                .as_str()
                .unwrap_or("unnamed")
                .to_string();
            let pid = item["pid"].as_i64().unwrap_or(0);
            let status = env["status"].as_str().unwrap_or("unknown").to_string();
            let raw_mode = env["exec_mode"].as_str().unwrap_or("fork_mode");
            let mode = if raw_mode.contains("cluster") {
                "cluster".to_string()
            } else {
                "fork".to_string()
            };
            let cpu = monit["cpu"].as_f64().unwrap_or(0.0);
            let memory_bytes = monit["memory"].as_u64().unwrap_or(0);
            let pm_uptime = env["pm_uptime"].as_i64().unwrap_or(0);
            let uptime_ms = if status == "online" && pm_uptime > 0 {
                (now_ms - pm_uptime).max(0)
            } else {
                0
            };
            let restarts = env["restart_time"].as_i64().unwrap_or(0);
            let script = env["pm_exec_path"].as_str().unwrap_or("").to_string();
            let cwd = env["pm_cwd"].as_str().unwrap_or("").to_string();
            let node_version = env["node_version"].as_str().unwrap_or("").to_string();

            processes.push(Pm2Process {
                pm_id,
                name,
                status,
                mode,
                pid,
                cpu,
                memory_bytes,
                uptime_ms,
                restarts,
                script,
                cwd,
                node_version,
            });
        }
    }

    processes.sort_by_key(|p| p.pm_id);

    Pm2Overview {
        installed: true,
        version,
        processes,
    }
}

pub async fn control_process(
    pool: &SshPool,
    server_id: &str,
    target: &str,
    action: &str,
) -> AppResult<String> {
    let safe_target = validate_pm2_target(target)?;
    let safe_action = match action {
        "reload" | "restart" | "stop" | "start" | "flush" => action,
        other => {
            return Err(AppError::InvalidInput(format!(
                "Unsupported PM2 action: {other}. Allowed: reload, restart, stop, start, flush"
            )))
        }
    };
    let cmd = if safe_action == "flush" {
        format!("{PATH_BOOTSTRAP}; pm2 flush {} 2>&1", shell_quote(safe_target))
    } else {
        format!(
            "{PATH_BOOTSTRAP}; pm2 {safe_action} {} 2>&1",
            shell_quote(safe_target)
        )
    };
    let out = pool.exec_command(server_id, &cmd, 30).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "pm2 {safe_action} {safe_target} failed (exit {}): {}{}",
            out.exit_code, out.stdout, out.stderr
        )));
    }
    Ok(format!("pm2 {safe_action} {safe_target}: OK"))
}

// my-edition: remove an app from PM2 by its numeric id (exact, even when names repeat),
// then `pm2 save` so it does not come back after a reboot. Kept out of `control_process`
// on purpose so the MCP `pm2_action` tool cannot delete apps.
pub fn delete_command(pm_id: u32) -> String {
    format!("{PATH_BOOTSTRAP}; pm2 delete {pm_id} 2>&1 && pm2 save --force 2>&1")
}

pub async fn delete_process(
    pool: &SshPool,
    server_id: &str,
    pm_id: u32,
    name: &str,
) -> AppResult<String> {
    let label = validate_pm2_target(name).unwrap_or("?");
    let out = pool.exec_command(server_id, &delete_command(pm_id), 30).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "pm2 delete {pm_id} ({label}) failed (exit {}): {}{}",
            out.exit_code, out.stdout, out.stderr
        )));
    }
    Ok(format!("pm2 delete {label} (id {pm_id}): OK"))
}

pub async fn get_logs(
    pool: &SshPool,
    server_id: &str,
    target: &str,
    lines: u32,
) -> AppResult<String> {
    let safe_target = validate_pm2_target(target)?;
    let n = lines.clamp(10, 500);
    let cmd = format!(
        "{PATH_BOOTSTRAP}; pm2 logs {} --nostream --lines {n} 2>&1",
        shell_quote(safe_target)
    );
    let out = pool.exec_command(server_id, &cmd, 15).await?;
    Ok(out.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pm2_jlist_output() {
        let sample = r#"===VER===
7.1.4
===JLIST===
[{"pm_id":0,"name":"app-web","pid":29500,"monit":{"memory":384827392,"cpu":7.8},"pm2_env":{"status":"online","exec_mode":"cluster_mode","restart_time":2,"pm_uptime":1700000000000,"pm_exec_path":"/var/www/app/server.js","pm_cwd":"/var/www/app","node_version":"20.18.0"}}]"#;
        let ov = parse_pm2_overview(sample);
        assert!(ov.installed);
        assert_eq!(ov.version, "7.1.4");
        assert_eq!(ov.processes.len(), 1);
        assert_eq!(ov.processes[0].name, "app-web");
        assert_eq!(ov.processes[0].mode, "cluster");
        assert_eq!(ov.processes[0].restarts, 2);
        assert!((ov.processes[0].cpu - 7.8).abs() < 0.01);
    }

    #[test]
    fn handles_pm2_not_installed() {
        let ov = parse_pm2_overview("PM2_NOT_INSTALLED\n");
        assert!(!ov.installed);
        assert!(ov.processes.is_empty());
    }

    #[test]
    fn handles_pm2_daemon_banner_and_rejects_injection() {
        let sample = "===VER===\n7.1.4\n===JLIST===\n[PM2] Spawning PM2 daemon with pm2_home=/root/.pm2\n[{\"pm_id\":1,\"name\":\"api\",\"pid\":102,\"monit\":{\"memory\":1048576,\"cpu\":1.5},\"pm2_env\":{\"status\":\"online\",\"exec_mode\":\"fork_mode\",\"restart_time\":0}}]";
        let ov = parse_pm2_overview(sample);
        assert!(ov.installed);
        assert_eq!(ov.processes.len(), 1);
        assert_eq!(ov.processes[0].name, "api");
        assert_eq!(ov.processes[0].mode, "fork");

        assert!(validate_pm2_target("app-web").is_ok());
        assert!(validate_pm2_target("api; rm -rf /").is_err());
        assert!(validate_pm2_target("").is_err());
    }

    #[test]
    fn delete_command_targets_numeric_id_and_saves() {
        let cmd = delete_command(7);
        assert!(cmd.contains("pm2 delete 7 2>&1 && pm2 save --force"));
    }
}
