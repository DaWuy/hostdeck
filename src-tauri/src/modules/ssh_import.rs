use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigCandidate {
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub identity_file: Option<String>,
    pub has_identity_content: bool,
}

pub fn default_ssh_config_path() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(|h| PathBuf::from(h).join(".ssh").join("config"))
}

pub fn expand_tilde(path: &str) -> PathBuf {
    let trimmed = path.trim().trim_matches('"').trim_matches('\'');
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(trimmed)
}

pub fn read_local_ssh_config() -> AppResult<Vec<SshConfigCandidate>> {
    let Some(path) = default_ssh_config_path() else {
        return Ok(Vec::new());
    };
    if !path.exists() {
        return Ok(Vec::new());
    }
    let content = std::fs::read_to_string(&path)
        .map_err(|e| AppError::Io(format!("Cannot read {}: {e}", path.display())))?;
    Ok(parse_ssh_config(&content))
}

pub fn parse_ssh_config(content: &str) -> Vec<SshConfigCandidate> {
    let mut results = Vec::new();
    let mut current_aliases: Vec<String> = Vec::new();
    let mut hostname: Option<String> = None;
    let mut user: Option<String> = None;
    let mut port: u16 = 22;
    let mut identity_file: Option<String> = None;

    let flush = |aliases: &mut Vec<String>,
                 hostname: &mut Option<String>,
                 user: &mut Option<String>,
                 port: &mut u16,
                 identity_file: &mut Option<String>,
                 out: &mut Vec<SshConfigCandidate>| {
        for alias in aliases.drain(..) {
            if alias.contains('*') || alias.contains('?') || alias.starts_with('!') {
                continue;
            }
            let h = hostname.clone().unwrap_or_else(|| alias.clone());
            if h.trim().is_empty() {
                continue;
            }
            let id_exists = identity_file
                .as_deref()
                .map(|p| expand_tilde(p).is_file())
                .unwrap_or(false);
            out.push(SshConfigCandidate {
                name: alias,
                host: h,
                port: *port,
                username: user.clone().unwrap_or_else(|| "root".into()),
                identity_file: identity_file.clone(),
                has_identity_content: id_exists,
            });
        }
        *hostname = None;
        *user = None;
        *port = 22;
        *identity_file = None;
    };

    for raw_line in content.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.splitn(2, |c: char| c.is_whitespace() || c == '=');
        let key = parts.next().unwrap_or("").trim().to_ascii_lowercase();
        let val = parts
            .next()
            .unwrap_or("")
            .trim()
            .trim_start_matches('=')
            .trim()
            .trim_matches('"');

        match key.as_str() {
            "host" => {
                flush(
                    &mut current_aliases,
                    &mut hostname,
                    &mut user,
                    &mut port,
                    &mut identity_file,
                    &mut results,
                );
                current_aliases = val.split_whitespace().map(str::to_string).collect();
            }
            "hostname" if !val.is_empty() => hostname = Some(val.to_string()),
            "user" if !val.is_empty() => user = Some(val.to_string()),
            "port" => {
                if let Ok(p) = val.parse::<u16>() {
                    if p > 0 {
                        port = p;
                    }
                }
            }
            "identityfile" if !val.is_empty() => identity_file = Some(val.to_string()),
            _ => {}
        }
    }

    flush(
        &mut current_aliases,
        &mut hostname,
        &mut user,
        &mut port,
        &mut identity_file,
        &mut results,
    );

    results
}

/// Parse a pasted SSH command string such as `ssh -i ~/.ssh/id_ed25519 -p 2222 root@1.2.3.4`
pub fn parse_ssh_command(raw: &str) -> AppResult<SshConfigCandidate> {
    let tokens: Vec<&str> = raw.split_whitespace().collect();
    if tokens.is_empty() {
        return Err(AppError::InvalidInput("Empty SSH command.".into()));
    }

    let mut port: u16 = 22;
    let mut username: Option<String> = None;
    let mut host: Option<String> = None;
    let mut identity_file: Option<String> = None;

    let mut i = 0;
    if tokens[0].eq_ignore_ascii_case("ssh") {
        i = 1;
    }

    while i < tokens.len() {
        let tok = tokens[i];
        match tok {
            "-p" | "-P" => {
                if let Some(next) = tokens.get(i + 1) {
                    if let Ok(p) = next.parse::<u16>() {
                        if p > 0 {
                            port = p;
                        }
                    }
                    i += 2;
                    continue;
                }
            }
            "-l" => {
                if let Some(next) = tokens.get(i + 1) {
                    username = Some((*next).to_string());
                    i += 2;
                    continue;
                }
            }
            "-i" => {
                if let Some(next) = tokens.get(i + 1) {
                    identity_file = Some((*next).trim_matches('"').trim_matches('\'').to_string());
                    i += 2;
                    continue;
                }
            }
            t if t.starts_with('-') => {
                // Skip other flags with known arg (-o, -F, -J, -L, -R)
                if matches!(t, "-o" | "-F" | "-J" | "-L" | "-R" | "-D" | "-c" | "-b") {
                    i += 2;
                } else {
                    i += 1;
                }
                continue;
            }
            target => {
                if let Some((u, h)) = target.split_once('@') {
                    if !u.is_empty() {
                        username = Some(u.to_string());
                    }
                    let (h_only, p_opt) = split_host_port(h);
                    host = Some(h_only);
                    if let Some(p) = p_opt {
                        port = p;
                    }
                } else if host.is_none() {
                    let (h_only, p_opt) = split_host_port(target);
                    host = Some(h_only);
                    if let Some(p) = p_opt {
                        port = p;
                    }
                }
            }
        }
        i += 1;
    }

    let final_host = host
        .filter(|h| !h.trim().is_empty())
        .ok_or_else(|| AppError::InvalidInput("Could not find hostname or IP in SSH command.".into()))?;
    let id_exists = identity_file
        .as_deref()
        .map(|p| expand_tilde(p).is_file())
        .unwrap_or(false);

    Ok(SshConfigCandidate {
        name: final_host.clone(),
        host: final_host,
        port,
        username: username.unwrap_or_else(|| "root".into()),
        identity_file,
        has_identity_content: id_exists,
    })
}

fn split_host_port(s: &str) -> (String, Option<u16>) {
    let trimmed = s.trim().trim_start_matches("ssh://");
    if let Some((h, p_str)) = trimmed.rsplit_once(':') {
        if !h.contains(':') {
            if let Ok(p) = p_str.parse::<u16>() {
                if p > 0 {
                    return (h.to_string(), Some(p));
                }
            }
        }
    }
    (trimmed.to_string(), None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ssh_config_and_ignores_wildcards() {
        let cfg = r#"
Host *
  ServerAliveInterval 60

Host prod-web
  HostName 203.0.113.10
  User ubuntu
  Port 2222
  IdentityFile ~/.ssh/id_ed25519

Host db-01
  HostName 10.0.0.5
"#;
        let list = parse_ssh_config(cfg);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "prod-web");
        assert_eq!(list[0].host, "203.0.113.10");
        assert_eq!(list[0].username, "ubuntu");
        assert_eq!(list[0].port, 2222);
        assert_eq!(list[1].name, "db-01");
        assert_eq!(list[1].username, "root");
        assert_eq!(list[1].port, 22);
    }

    #[test]
    fn parses_pasted_ssh_cli_command() {
        let c = parse_ssh_command("ssh -i ~/.ssh/prod_key -p 2244 deploy@203.0.113.10").unwrap();
        assert_eq!(c.host, "203.0.113.10");
        assert_eq!(c.username, "deploy");
        assert_eq!(c.port, 2244);
        assert_eq!(c.identity_file.as_deref(), Some("~/.ssh/prod_key"));
    }
}
