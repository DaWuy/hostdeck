use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::ExecCommandOutput;
use crate::modules::{shell_quote, validate_safe_path};
use crate::ssh::pool::SshPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CfIngressRule {
    pub hostname: String,
    pub service: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CfNamedTunnel {
    pub id: String,
    pub name: String,
    pub created: String,
    pub connections: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudflareOverview {
    pub installed: bool,
    pub version: String,
    pub service_installed: bool,
    pub service_state: String,
    pub mode: String, // "token" | "config" | "docker" | "none"
    pub docker_container: Option<String>,
    pub config_path: Option<String>,
    pub raw_config: String,
    pub ingress_rules: Vec<CfIngressRule>,
    pub named_tunnels: Vec<CfNamedTunnel>,
    pub active_connections: u32,
    pub edge_locations: Vec<String>,
    pub recent_logs: String,
}

pub const CF_OVERVIEW_CMD: &str = r#"echo "===CF_VER==="
(cloudflared --version 2>&1 || echo "CF_MISSING") | head -n1
echo "===CF_SVC_ACTIVE==="
(systemctl is-active cloudflared 2>/dev/null || echo "not-found") | head -n1
echo "===CF_SVC_LOAD==="
(systemctl show -p LoadState --value cloudflared 2>/dev/null || echo "not-found") | head -n1
echo "===CF_SVC_EXEC==="
(systemctl show -p ExecStart --value cloudflared 2>/dev/null || true) | head -n1
echo "===CF_DOCKER==="
(docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}' 2>/dev/null | grep -i cloudflared | head -n1) || true
echo "===CF_CFG_PATH==="
CFG=""
for p in /etc/cloudflared/config.yml /etc/cloudflared/config.yaml /root/.cloudflared/config.yml "$HOME/.cloudflared/config.yml"; do
  if [ -f "$p" ]; then CFG="$p"; break; fi
done
echo "$CFG"
echo "===CF_CFG_RAW==="
if [ -n "$CFG" ]; then cat "$CFG" 2>/dev/null || true; fi
echo "===CF_TUNNELS==="
if command -v cloudflared >/dev/null 2>&1; then
  (cloudflared tunnel list 2>/dev/null | head -n 40) || true
fi
echo "===CF_LOGS==="
if systemctl is-active --quiet cloudflared 2>/dev/null || [ "$(systemctl show -p LoadState --value cloudflared 2>/dev/null)" = "loaded" ]; then
  journalctl -u cloudflared -n 60 --no-pager 2>/dev/null || true
else
  DC=$(docker ps -a --format '{{.Names}}\t{{.Image}}' 2>/dev/null | grep -i cloudflared | head -n1 | cut -f1)
  if [ -n "$DC" ]; then
    docker logs --tail 60 "$DC" 2>&1 || true
  fi
fi"#;

pub fn validate_cf_token(token: &str) -> AppResult<&str> {
    let t = token.trim();
    if t.len() < 20 || t.len() > 2048 {
        return Err(AppError::InvalidInput(
            "Invalid Cloudflare Tunnel token length.".into(),
        ));
    }
    if !t
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '=' | '.' | '+'))
    {
        return Err(AppError::InvalidInput(
            "Token contains unsupported characters. Paste only the token string.".into(),
        ));
    }
    Ok(t)
}

fn validate_container_name(name: &str) -> AppResult<&str> {
    let t = name.trim();
    if t.is_empty() || t.len() > 128 {
        return Err(AppError::InvalidInput("Invalid container name.".into()));
    }
    if !t
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(AppError::InvalidInput("Unsafe container name.".into()));
    }
    Ok(t)
}

pub async fn get_overview(pool: &SshPool, server_id: &str) -> AppResult<CloudflareOverview> {
    let out = pool.exec_command(server_id, CF_OVERVIEW_CMD, 18).await?;
    Ok(parse_cloudflare_overview(&out.stdout))
}

pub async fn install_binary(pool: &SshPool, server_id: &str) -> AppResult<ExecCommandOutput> {
    let cmd = r#"ARCH=$(uname -m)
case "$ARCH" in
  x86_64|amd64) BIN="cloudflared-linux-amd64" ;;
  aarch64|arm64) BIN="cloudflared-linux-arm64" ;;
  armv7l|armhf) BIN="cloudflared-linux-arm" ;;
  *) echo "Unsupported arch: $ARCH" >&2; exit 1 ;;
esac
URL="https://github.com/cloudflare/cloudflared/releases/latest/download/${BIN}"
TMP="/tmp/cloudflared.$$"
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$URL" -o "$TMP"
elif command -v wget >/dev/null 2>&1; then
  wget -qO "$TMP" "$URL"
else
  echo "curl or wget is required" >&2
  exit 1
fi
chmod +x "$TMP"
if [ "$(id -u)" -eq 0 ]; then
  mv "$TMP" /usr/local/bin/cloudflared
else
  sudo mv "$TMP" /usr/local/bin/cloudflared
fi
/usr/local/bin/cloudflared --version"#;
    pool.exec_command(server_id, cmd, 90).await
}

pub async fn setup_token_service(
    pool: &SshPool,
    server_id: &str,
    token: &str,
) -> AppResult<ExecCommandOutput> {
    let safe_token = validate_cf_token(token)?;
    let cmd = format!(
        r#"if ! command -v cloudflared >/dev/null 2>&1; then
  ARCH=$(uname -m)
  case "$ARCH" in
    x86_64|amd64) BIN="cloudflared-linux-amd64" ;;
    aarch64|arm64) BIN="cloudflared-linux-arm64" ;;
    armv7l|armhf) BIN="cloudflared-linux-arm" ;;
    *) echo "Unsupported arch: $ARCH" >&2; exit 1 ;;
  esac
  URL="https://github.com/cloudflare/cloudflared/releases/latest/download/${{BIN}}"
  if command -v curl >/dev/null 2>&1; then curl -fsSL "$URL" -o /usr/local/bin/cloudflared; else wget -qO /usr/local/bin/cloudflared "$URL"; fi
  chmod +x /usr/local/bin/cloudflared
fi
(cloudflared service uninstall 2>/dev/null || true)
cloudflared service install {tok} 2>&1
systemctl enable --now cloudflared 2>&1
systemctl is-active cloudflared"#,
        tok = shell_quote(safe_token)
    );
    let mut out = pool.exec_command(server_id, &cmd, 90).await?;
    out.stdout = redact_token(&out.stdout);
    out.stderr = redact_token(&out.stderr);
    Ok(out)
}

pub async fn control_service(
    pool: &SshPool,
    server_id: &str,
    action: &str,
    docker_container: Option<&str>,
) -> AppResult<String> {
    if !matches!(action, "start" | "stop" | "restart" | "uninstall") {
        return Err(AppError::InvalidInput(format!("Unsupported action: {action}")));
    }

    if let Some(container) = docker_container.filter(|s| !s.trim().is_empty()) {
        if action == "uninstall" {
            return Err(AppError::InvalidInput(
                "Docker container cannot be uninstalled here; manage it in Docker view.".into(),
            ));
        }
        let safe_c = validate_container_name(container)?;
        let cmd = format!("docker {} {} 2>&1", action, shell_quote(safe_c));
        let out = pool.exec_command(server_id, &cmd, 25).await?;
        if out.exit_code != 0 {
            return Err(AppError::Ssh(format!("{}{}", out.stdout, out.stderr)));
        }
        return Ok(format!("docker {action} {safe_c}"));
    }

    let cmd = match action {
        "uninstall" => "(cloudflared service uninstall 2>&1 || systemctl disable --now cloudflared 2>&1)".to_string(),
        other => format!("systemctl {other} cloudflared 2>&1"),
    };
    let out = pool.exec_command(server_id, &cmd, 25).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!("{}{}", out.stdout, out.stderr)));
    }
    Ok(format!("cloudflared {action} ok"))
}

pub async fn save_config_yaml(
    pool: &SshPool,
    db: &Database,
    server_id: &str,
    config_path: &str,
    content: &str,
) -> AppResult<ExecCommandOutput> {
    let safe_path = validate_safe_path(config_path)?;
    if !(safe_path.ends_with(".yml") || safe_path.ends_with(".yaml"))
        || !(safe_path.contains("/cloudflared/") || safe_path.contains("/.cloudflared/"))
    {
        return Err(AppError::InvalidInput(
            "Config path must be a .yml/.yaml file inside /etc/cloudflared/ or ~/.cloudflared/."
                .into(),
        ));
    }

    // Snapshot previous config into Config Time-Machine if present
    if let Ok(prev) = pool
        .exec_command(
            server_id,
            &format!("cat {} 2>/dev/null", shell_quote(safe_path)),
            8,
        )
        .await
    {
        if !prev.stdout.trim().is_empty() {
            let _ = db.save_config_backup(
                server_id,
                safe_path,
                &prev.stdout,
                "Auto-backup before cloudflared config update",
            );
        }
    }

    let parent_dir = safe_path
        .rsplit_once('/')
        .map(|(p, _)| p)
        .unwrap_or("/etc/cloudflared");

    // Atomic write + validate ingress rules + rollback on failure + restart service if active
    let cmd = format!(
        "mkdir -p {dir} && \
         (cp {cfg} {cfg}.hdbak 2>/dev/null || true) && \
         printf '%s' {body} > {cfg} && \
         if command -v cloudflared >/dev/null 2>&1; then \
           if cloudflared tunnel --config {cfg} ingress validate 2>&1; then \
             rm -f {cfg}.hdbak; \
             (systemctl is-active --quiet cloudflared && systemctl restart cloudflared 2>&1) || true; \
           else \
             (mv {cfg}.hdbak {cfg} 2>/dev/null || rm -f {cfg}); \
             exit 1; \
           fi; \
         else \
           rm -f {cfg}.hdbak; \
         fi",
        dir = shell_quote(parent_dir),
        cfg = shell_quote(safe_path),
        body = shell_quote(content),
    );

    let out = pool.exec_command(server_id, &cmd, 25).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "cloudflared ingress validate failed (rolled back):\n{}{}",
            out.stdout, out.stderr
        )));
    }
    Ok(out)
}

pub async fn get_logs(
    pool: &SshPool,
    server_id: &str,
    docker_container: Option<&str>,
    lines: u32,
) -> AppResult<String> {
    let n = lines.clamp(20, 500);
    let cmd = if let Some(c) = docker_container.filter(|s| !s.trim().is_empty()) {
        let safe_c = validate_container_name(c)?;
        format!("docker logs --tail {n} {} 2>&1", shell_quote(safe_c))
    } else {
        format!("journalctl -u cloudflared -n {n} --no-pager 2>&1")
    };
    let out = pool.exec_command(server_id, &cmd, 15).await?;
    let merged = if out.stdout.trim().is_empty() {
        out.stderr
    } else {
        out.stdout
    };
    Ok(redact_token(&merged))
}

// --- Parsers ---

fn redact_token(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    for line in input.lines() {
        if let Some(idx) = line.find("--token") {
            let before = &line[..idx + 7];
            let after = line[idx + 7..].trim_start();
            let rest = after
                .split_once(char::is_whitespace)
                .map(|(_, r)| format!(" {r}"))
                .unwrap_or_default();
            result.push_str(before);
            result.push_str(" [REDACTED]");
            result.push_str(&rest);
        } else {
            result.push_str(line);
        }
        result.push('\n');
    }
    result
}

pub fn parse_cloudflare_overview(raw: &str) -> CloudflareOverview {
    let mut ver = String::new();
    let mut svc_active = String::new();
    let mut svc_load = String::new();
    let mut svc_exec = String::new();
    let mut docker_line = String::new();
    let mut cfg_path = String::new();
    let mut cfg_raw = String::new();
    let mut tunnels_raw = String::new();
    let mut logs_raw = String::new();

    let mut mode = 0;
    for line in raw.lines() {
        let t = line.trim();
        match t {
            "===CF_VER===" => { mode = 1; continue; }
            "===CF_SVC_ACTIVE===" => { mode = 2; continue; }
            "===CF_SVC_LOAD===" => { mode = 3; continue; }
            "===CF_SVC_EXEC===" => { mode = 4; continue; }
            "===CF_DOCKER===" => { mode = 5; continue; }
            "===CF_CFG_PATH===" => { mode = 6; continue; }
            "===CF_CFG_RAW===" => { mode = 7; continue; }
            "===CF_TUNNELS===" => { mode = 8; continue; }
            "===CF_LOGS===" => { mode = 9; continue; }
            _ => {}
        }
        match mode {
            1 if !t.is_empty() => ver = t.to_string(),
            2 if !t.is_empty() => svc_active = t.to_string(),
            3 if !t.is_empty() => svc_load = t.to_string(),
            4 if !t.is_empty() => svc_exec = t.to_string(),
            5 if !t.is_empty() => docker_line = line.to_string(),
            6 if !t.is_empty() => cfg_path = t.to_string(),
            7 => {
                cfg_raw.push_str(line);
                cfg_raw.push('\n');
            }
            8 => {
                tunnels_raw.push_str(line);
                tunnels_raw.push('\n');
            }
            9 => {
                logs_raw.push_str(line);
                logs_raw.push('\n');
            }
            _ => {}
        }
    }

    let installed = !ver.is_empty() && !ver.contains("CF_MISSING");
    let clean_ver = ver
        .trim_start_matches("cloudflared version ")
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_string();

    let mut docker_container: Option<String> = None;
    let mut docker_state = String::new();
    if !docker_line.trim().is_empty() {
        let parts: Vec<&str> = docker_line.split('\t').collect();
        if !parts[0].trim().is_empty() {
            docker_container = Some(parts[0].trim().to_string());
        }
        if parts.len() >= 3 {
            docker_state = parts[2].trim().to_lowercase();
        }
    }

    let service_installed = svc_load == "loaded" || svc_active == "active" || svc_active == "failed";
    let service_state = if service_installed {
        if svc_active.is_empty() { "inactive".to_string() } else { svc_active.clone() }
    } else if docker_container.is_some() {
        if docker_state == "running" {
            "active".to_string()
        } else {
            "inactive".to_string()
        }
    } else {
        "not-found".to_string()
    };

    let run_mode = if service_installed && svc_exec.contains("--token") {
        "token".to_string()
    } else if !cfg_path.is_empty() {
        "config".to_string()
    } else if docker_container.is_some() {
        "docker".to_string()
    } else if service_installed {
        "token".to_string()
    } else {
        "none".to_string()
    };

    let ingress_rules = parse_ingress_rules(&cfg_raw);
    let named_tunnels = parse_named_tunnels(&tunnels_raw);
    let redacted_logs = redact_token(&logs_raw);
    let (active_connections, edge_locations) = parse_log_connections(&redacted_logs, service_state == "active");

    CloudflareOverview {
        installed: installed || docker_container.is_some(),
        version: if !clean_ver.is_empty() {
            clean_ver
        } else if docker_container.is_some() {
            "Docker".to_string()
        } else {
            String::new()
        },
        service_installed: service_installed || docker_container.is_some(),
        service_state,
        mode: run_mode,
        docker_container,
        config_path: if cfg_path.is_empty() { None } else { Some(cfg_path) },
        raw_config: cfg_raw,
        ingress_rules,
        named_tunnels,
        active_connections,
        edge_locations,
        recent_logs: redacted_logs,
    }
}

pub fn parse_ingress_rules(yaml: &str) -> Vec<CfIngressRule> {
    let mut rules = Vec::new();
    let mut in_ingress = false;
    let mut cur_host = String::new();
    let mut cur_service = String::new();
    let mut cur_path = String::new();

    let flush = |rules: &mut Vec<CfIngressRule>, h: &mut String, s: &mut String, p: &mut String| {
        if !s.is_empty() || !h.is_empty() {
            rules.push(CfIngressRule {
                hostname: if h.is_empty() { "* (catch-all)".to_string() } else { std::mem::take(h) },
                service: std::mem::take(s),
                path: std::mem::take(p),
            });
            h.clear();
        }
    };

    for raw_line in yaml.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = raw_line.len() - raw_line.trim_start().len();
        if indent == 0 {
            if trimmed.starts_with("ingress:") {
                in_ingress = true;
                continue;
            } else if in_ingress {
                flush(&mut rules, &mut cur_host, &mut cur_service, &mut cur_path);
                in_ingress = false;
                continue;
            }
        }
        if !in_ingress {
            continue;
        }

        let item_line = if let Some(rest) = trimmed.strip_prefix('-') {
            flush(&mut rules, &mut cur_host, &mut cur_service, &mut cur_path);
            rest.trim()
        } else {
            trimmed
        };

        if let Some((k, v)) = item_line.split_once(':') {
            let key = k.trim();
            let val = v.trim().trim_matches('"').trim_matches('\'').to_string();
            match key {
                "hostname" => cur_host = val,
                "service" => cur_service = val,
                "path" => cur_path = val,
                _ => {}
            }
        }
    }
    flush(&mut rules, &mut cur_host, &mut cur_service, &mut cur_path);
    rules
}

fn parse_named_tunnels(raw: &str) -> Vec<CfNamedTunnel> {
    let mut list = Vec::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with("ID ") || t.starts_with("You can obtain") {
            continue;
        }
        let cols: Vec<&str> = t.split_whitespace().collect();
        if cols.len() >= 3 && cols[0].len() >= 16 && cols[0].contains('-') {
            list.push(CfNamedTunnel {
                id: cols[0].to_string(),
                name: cols[1].to_string(),
                created: cols[2].to_string(),
                connections: if cols.len() > 3 { cols[3..].join(" ") } else { String::new() },
            });
        }
    }
    list
}

fn parse_log_connections(logs: &str, is_active: bool) -> (u32, Vec<String>) {
    if !is_active {
        return (0, Vec::new());
    }
    let mut conn_indices = BTreeSet::<String>::new();
    let mut locations = BTreeSet::<String>::new();

    for line in logs.lines() {
        if line.contains("Registered tunnel connection") {
            for tok in line.split_whitespace() {
                if let Some(idx) = tok.strip_prefix("connIndex=") {
                    conn_indices.insert(idx.trim_matches('"').to_string());
                } else if let Some(loc) = tok.strip_prefix("location=") {
                    locations.insert(loc.trim_matches('"').to_string());
                }
            }
        }
    }
    (conn_indices.len() as u32, locations.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_token_mode_and_edge_colos() {
        let sample = r#"===CF_VER===
cloudflared version 2026.2.0 (built 2026-02-01)
===CF_SVC_ACTIVE===
active
===CF_SVC_LOAD===
loaded
===CF_SVC_EXEC===
{ path=/usr/bin/cloudflared ; argv[]=/usr/bin/cloudflared --no-autoupdate tunnel run --token eyJhIjoiMTIzNDU2In0= ; }
===CF_DOCKER===

===CF_CFG_PATH===

===CF_CFG_RAW===
===CF_TUNNELS===
===CF_LOGS===
Dec 19 20:01:02 vps cloudflared[512]: INF Registered tunnel connection connIndex=0 event=0 ip=198.41.192.7 location=sin01 protocol=quic
Dec 19 20:01:03 vps cloudflared[512]: INF Registered tunnel connection connIndex=1 event=0 ip=198.41.200.13 location=hkg02 protocol=quic
Dec 19 20:01:04 vps cloudflared[512]: INF Registered tunnel connection connIndex=2 event=0 ip=198.41.192.47 location=sin01 protocol=quic
Dec 19 20:01:05 vps cloudflared[512]: INF Registered tunnel connection connIndex=3 event=0 ip=198.41.200.63 location=sgn01 protocol=quic
"#;
        let ov = parse_cloudflare_overview(sample);
        assert!(ov.installed);
        assert_eq!(ov.version, "2026.2.0");
        assert_eq!(ov.mode, "token");
        assert_eq!(ov.service_state, "active");
        assert_eq!(ov.active_connections, 4);
        assert_eq!(ov.edge_locations, vec!["hkg02", "sgn01", "sin01"]);
        assert!(!ov.recent_logs.contains("eyJh"));
    }

    #[test]
    fn parses_local_config_ingress() {
        let yaml = r#"
tunnel: 7b1e-1234
credentials-file: /etc/cloudflared/7b1e-1234.json
ingress:
  - hostname: app.example.com
    service: http://127.0.0.1:3000
  - hostname: api.example.com
    path: /v1/*
    service: http://127.0.0.1:8080
  - service: http_status:404
"#;
        let rules = parse_ingress_rules(yaml);
        assert_eq!(rules.len(), 3);
        assert_eq!(rules[0].hostname, "app.example.com");
        assert_eq!(rules[0].service, "http://127.0.0.1:3000");
        assert_eq!(rules[1].path, "/v1/*");
        assert_eq!(rules[2].hostname, "* (catch-all)");
        assert_eq!(rules[2].service, "http_status:404");
    }

    #[test]
    fn parses_docker_cloudflared_fallback() {
        let sample = r#"===CF_VER===
CF_MISSING
===CF_SVC_ACTIVE===
not-found
===CF_SVC_LOAD===
not-found
===CF_SVC_EXEC===
===CF_DOCKER===
cf-tunnel	cloudflare/cloudflared:latest	running	Up 4 days
===CF_CFG_PATH===
===CF_CFG_RAW===
===CF_TUNNELS===
===CF_LOGS===
INF Registered tunnel connection connIndex=0 location=sin01 protocol=quic
"#;
        let ov = parse_cloudflare_overview(sample);
        assert!(ov.installed);
        assert_eq!(ov.mode, "docker");
        assert_eq!(ov.docker_container.as_deref(), Some("cf-tunnel"));
        assert_eq!(ov.service_state, "active");
        assert_eq!(ov.active_connections, 1);
    }
}
