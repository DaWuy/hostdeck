use serde::{Deserialize, Serialize};

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::ExecCommandOutput;
use crate::modules::shell_quote;
use crate::ssh::pool::SshPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NginxSite {
    pub name: String,
    pub config_path: String,
    pub enabled: bool,
    pub domains: Vec<String>,
    pub upstream: String,
    pub ssl_enabled: bool,
    pub raw_config: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SslCertificate {
    pub name: String,
    pub domains: Vec<String>,
    pub expiry_date: String,
    pub days_remaining: i32,
    pub cert_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyOverview {
    pub nginx_installed: bool,
    pub nginx_running: bool,
    pub nginx_version: String,
    pub certbot_installed: bool,
    pub sites: Vec<NginxSite>,
    pub certificates: Vec<SslCertificate>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProxySiteInput {
    pub site_name: String,
    pub domain: String,
    pub upstream_url: String,
    pub websocket: bool,
    pub client_max_body_mb: u32,
    pub enable_site: bool,
}

pub fn validate_site_name(name: &str) -> AppResult<&str> {
    let t = name.trim();
    if t.is_empty() || t.len() > 80 {
        return Err(AppError::InvalidInput("Invalid site name.".into()));
    }
    if !t
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return Err(AppError::InvalidInput(format!(
            "Unsafe characters in site name: {t}"
        )));
    }
    Ok(t)
}

pub fn validate_domain(domain: &str) -> AppResult<&str> {
    let t = domain.trim();
    if t.is_empty() || t.len() > 253 {
        return Err(AppError::InvalidInput("Domain name is required.".into()));
    }
    if !t
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ' ' | '*'))
    {
        return Err(AppError::InvalidInput(format!("Invalid domain: {t}")));
    }
    Ok(t)
}

pub const PROXY_OVERVIEW_CMD: &str = r#"echo "===NGINX_VER==="
(nginx -v 2>&1 || echo "NGINX_MISSING") | head -n1
echo "===NGINX_ACTIVE==="
(systemctl is-active nginx 2>/dev/null || echo "inactive") | head -n1
echo "===CERTBOT==="
if command -v certbot >/dev/null 2>&1; then echo "yes"; else echo "no"; fi
echo "===ENABLED==="
ls -1 /etc/nginx/sites-enabled 2>/dev/null || true
echo "===SITES==="
for f in /etc/nginx/sites-available/*; do
  [ -f "$f" ] || continue
  echo "---SITE:$(basename "$f")---"
  cat "$f"
done
echo "===CERTS==="
certbot certificates 2>/dev/null || true"#;

pub async fn get_overview(pool: &SshPool, server_id: &str) -> AppResult<ProxyOverview> {
    let out = pool.exec_command(server_id, PROXY_OVERVIEW_CMD, 15).await?;
    Ok(parse_proxy_overview(&out.stdout))
}

pub async fn create_or_update_site(
    pool: &SshPool,
    db: &Database,
    master_key: &[u8; 32],
    server_id: &str,
    input: &CreateProxySiteInput,
) -> AppResult<ExecCommandOutput> {
    let safe_name = validate_site_name(&input.site_name)?;
    let safe_domain = validate_domain(&input.domain)?;
    let upstream = input.upstream_url.trim();
    if !upstream.starts_with("http://") && !upstream.starts_with("https://") {
        return Err(AppError::InvalidInput(
            "Upstream URL must start with http:// or https:// (e.g. http://127.0.0.1:3000)".into(),
        ));
    }
    if upstream.contains('\n') || upstream.contains(';') || upstream.contains('{') || upstream.contains('}') {
        return Err(AppError::InvalidInput("Invalid characters in upstream URL.".into()));
    }

    let ws_block = if input.websocket {
        "        proxy_http_version 1.1;\n        proxy_set_header Upgrade $http_upgrade;\n        proxy_set_header Connection \"upgrade\";\n"
    } else {
        ""
    };
    let max_body = input.client_max_body_mb.clamp(1, 2048);

    let config = format!(
        "# Managed by NodePilot\nserver {{\n    listen 80;\n    server_name {safe_domain};\n\n    client_max_body_size {max_body}M;\n\n    location / {{\n        proxy_pass {upstream};\n{ws_block}        proxy_set_header Host $host;\n        proxy_set_header X-Real-IP $remote_addr;\n        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n        proxy_set_header X-Forwarded-Proto $scheme;\n    }}\n}}\n"
    );

    let file_name = if safe_name.ends_with(".conf") {
        safe_name.to_string()
    } else {
        format!("{safe_name}.conf")
    };
    let avail_path = format!("/etc/nginx/sites-available/{file_name}");
    let enabled_path = format!("/etc/nginx/sites-enabled/{file_name}");

    // Snapshot previous config into Config Time-Machine if present
    if let Ok(prev) = pool
        .exec_command(server_id, &format!("cat {} 2>/dev/null", shell_quote(&avail_path)), 8)
        .await
    {
        if !prev.stdout.trim().is_empty() {
            let _ = db.save_config_backup(
                master_key,
                server_id,
                &avail_path,
                &prev.stdout,
                "Auto-backup before Nginx site update",
            );
        }
    }

    let link_cmd = if input.enable_site {
        format!("ln -sf {} {}", shell_quote(&avail_path), shell_quote(&enabled_path))
    } else {
        format!("rm -f {}", shell_quote(&enabled_path))
    };

    // Safe atomic deploy: backup temp -> write -> `nginx -t` -> reload (or revert on syntax error!)
    let cmd = format!(
        "mkdir -p /etc/nginx/sites-available /etc/nginx/sites-enabled && \
         rm -f {avail}.npbak {avail}.nplink && \
         (cp {avail} {avail}.npbak 2>/dev/null || true) && \
         (cp -a {enabled} {avail}.nplink 2>/dev/null || true) && \
         printf '%s' {cfg} > {avail} && \
         {link_cmd} && \
         if nginx -t 2>&1; then \
           rm -f {avail}.npbak {avail}.nplink; \
           (systemctl reload nginx 2>&1 || nginx -s reload 2>&1); \
         else \
           (mv {avail}.npbak {avail} 2>/dev/null || rm -f {avail}); \
           rm -f {enabled}; mv {avail}.nplink {enabled} 2>/dev/null; \
           exit 1; \
         fi",
        avail = shell_quote(&avail_path),
        enabled = shell_quote(&enabled_path),
        cfg = shell_quote(&config),
    );

    let out = pool.exec_command(server_id, &cmd, 20).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "Nginx validation failed — rolled back automatically:\n{}{}",
            out.stdout, out.stderr
        )));
    }
    Ok(out)
}

pub async fn toggle_site(
    pool: &SshPool,
    server_id: &str,
    site_name: &str,
    enable: bool,
) -> AppResult<String> {
    let safe = validate_site_name(site_name)?;
    let avail = format!("/etc/nginx/sites-available/{safe}");
    let enabled = format!("/etc/nginx/sites-enabled/{safe}");
    let op = if enable {
        format!("ln -sf {} {}", shell_quote(&avail), shell_quote(&enabled))
    } else {
        format!("rm -f {}", shell_quote(&enabled))
    };
    let cmd = format!("{op} && nginx -t 2>&1 && (systemctl reload nginx 2>&1 || nginx -s reload 2>&1)");
    let out = pool.exec_command(server_id, &cmd, 15).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!("Toggle failed: {}{}", out.stdout, out.stderr)));
    }
    Ok(if enable {
        format!("Enabled Nginx site '{safe}' and reloaded.")
    } else {
        format!("Disabled Nginx site '{safe}' and reloaded.")
    })
}

pub async fn delete_site(pool: &SshPool, server_id: &str, site_name: &str) -> AppResult<String> {
    let safe = validate_site_name(site_name)?;
    let avail = format!("/etc/nginx/sites-available/{safe}");
    let enabled = format!("/etc/nginx/sites-enabled/{safe}");
    let cmd = format!(
        "rm -f {} {} && nginx -t 2>&1 && (systemctl reload nginx 2>&1 || nginx -s reload 2>&1)",
        shell_quote(&enabled),
        shell_quote(&avail)
    );
    let out = pool.exec_command(server_id, &cmd, 15).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!("Delete failed: {}{}", out.stdout, out.stderr)));
    }
    Ok(format!("Deleted Nginx site '{safe}'."))
}

pub async fn test_and_reload_nginx(pool: &SshPool, server_id: &str) -> AppResult<ExecCommandOutput> {
    pool.exec_command(
        server_id,
        "nginx -t 2>&1 && (systemctl reload nginx 2>&1 || nginx -s reload 2>&1)",
        15,
    )
    .await
}

pub async fn issue_ssl_cert(
    pool: &SshPool,
    server_id: &str,
    domain: &str,
    email: &str,
) -> AppResult<ExecCommandOutput> {
    let safe_domain = validate_domain(domain)?;
    let safe_email = email.trim();
    if !safe_email.contains('@')
        || !safe_email
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '@' | '.' | '-' | '_' | '+'))
    {
        return Err(AppError::InvalidInput("Valid email address is required for Let's Encrypt.".into()));
    }
    let cmd = format!(
        "certbot --nginx --non-interactive --agree-tos --redirect -m {} -d {} 2>&1",
        shell_quote(safe_email),
        shell_quote(safe_domain)
    );
    pool.exec_command(server_id, &cmd, 90).await
}

pub async fn renew_ssl_certs(pool: &SshPool, server_id: &str) -> AppResult<ExecCommandOutput> {
    pool.exec_command(server_id, "certbot renew 2>&1", 90).await
}

// --- Parsers ---

pub fn parse_proxy_overview(raw: &str) -> ProxyOverview {
    let mut ver = String::new();
    let mut active = false;
    let mut certbot_installed = false;
    let mut enabled_set = std::collections::HashSet::<String>::new();
    let mut sites_raw: Vec<(String, String)> = Vec::new();
    let mut certs_raw = String::new();

    let mut mode = 0;
    let mut cur_site_name: Option<String> = None;
    let mut cur_site_buf = String::new();

    for line in raw.lines() {
        let t = line.trim();
        match t {
            "===NGINX_VER===" => { mode = 1; continue; }
            "===NGINX_ACTIVE===" => { mode = 2; continue; }
            "===CERTBOT===" => { mode = 3; continue; }
            "===ENABLED===" => { mode = 4; continue; }
            "===SITES===" => { mode = 5; continue; }
            "===CERTS===" => {
                if let Some(n) = cur_site_name.take() {
                    sites_raw.push((n, std::mem::take(&mut cur_site_buf)));
                }
                mode = 6;
                continue;
            }
            _ => {}
        }

        match mode {
            1 if !t.is_empty() => ver = t.to_string(),
            2 if !t.is_empty() => active = t == "active",
            3 if !t.is_empty() => certbot_installed = t == "yes",
            4 if !t.is_empty() => { enabled_set.insert(t.to_string()); }
            5 => {
                if let Some(rest) = t.strip_prefix("---SITE:") {
                    if let Some(n) = cur_site_name.take() {
                        sites_raw.push((n, std::mem::take(&mut cur_site_buf)));
                    }
                    cur_site_name = Some(rest.trim_end_matches("---").trim().to_string());
                } else if cur_site_name.is_some() {
                    cur_site_buf.push_str(line);
                    cur_site_buf.push('\n');
                }
            }
            6 => {
                certs_raw.push_str(line);
                certs_raw.push('\n');
            }
            _ => {}
        }
    }
    if let Some(n) = cur_site_name {
        sites_raw.push((n, cur_site_buf));
    }

    let nginx_installed = !ver.is_empty() && !ver.contains("NGINX_MISSING");
    let mut sites = Vec::new();
    for (name, cfg) in sites_raw {
        let mut domains = Vec::new();
        let mut upstream = String::new();
        let mut ssl_enabled = false;
        for line in cfg.lines() {
            let lt = line.trim();
            if lt.starts_with('#') {
                continue;
            }
            if let Some(rest) = lt.strip_prefix("server_name ") {
                for d in rest.trim_end_matches(';').split_whitespace() {
                    if !domains.contains(&d.to_string()) {
                        domains.push(d.to_string());
                    }
                }
            } else if let Some(rest) = lt.strip_prefix("proxy_pass ") {
                if upstream.is_empty() {
                    upstream = rest.trim_end_matches(';').trim().to_string();
                }
            } else if lt.contains("ssl_certificate") || lt.contains("443 ssl") {
                ssl_enabled = true;
            }
        }
        sites.push(NginxSite {
            enabled: enabled_set.contains(&name),
            config_path: format!("/etc/nginx/sites-available/{name}"),
            name,
            domains,
            upstream,
            ssl_enabled,
            raw_config: cfg,
        });
    }

    let certificates = parse_certbot_certs(&certs_raw);

    ProxyOverview {
        nginx_installed,
        nginx_running: active,
        nginx_version: ver.replace("nginx version:", "").trim().to_string(),
        certbot_installed,
        sites,
        certificates,
    }
}

fn parse_certbot_certs(raw: &str) -> Vec<SslCertificate> {
    let mut certs = Vec::new();
    let mut current: Option<SslCertificate> = None;

    for line in raw.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("Certificate Name:") {
            if let Some(c) = current.take() {
                certs.push(c);
            }
            current = Some(SslCertificate {
                name: rest.trim().to_string(),
                domains: Vec::new(),
                expiry_date: String::new(),
                days_remaining: 0,
                cert_path: String::new(),
            });
        } else if let Some(ref mut c) = current {
            if let Some(rest) = t.strip_prefix("Domains:") {
                c.domains = rest.split_whitespace().map(str::to_string).collect();
            } else if let Some(rest) = t.strip_prefix("Expiry Date:") {
                c.expiry_date = rest.split('(').next().unwrap_or(rest).trim().to_string();
                if let Some(valid_part) = rest.split("VALID:").nth(1) {
                    c.days_remaining = valid_part
                        .split_whitespace()
                        .next()
                        .and_then(|n| n.parse::<i32>().ok())
                        .unwrap_or(0);
                } else if rest.contains("INVALID") {
                    c.days_remaining = -1;
                }
            } else if let Some(rest) = t.strip_prefix("Certificate Path:") {
                c.cert_path = rest.trim().to_string();
            }
        }
    }
    if let Some(c) = current {
        certs.push(c);
    }
    certs
}
