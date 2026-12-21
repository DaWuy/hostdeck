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
    #[serde(default)]
    pub cloudflare_tunnel: bool,
    #[serde(default)]
    pub cloudflared_path: Option<String>,
    #[serde(default)]
    pub unsupported_proxy: bool,
}

pub fn default_ssh_config_path() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(|h| PathBuf::from(h).join(".ssh").join("config"))
}

pub fn expand_tilde(path: &str) -> PathBuf {
    let trimmed = path.trim().trim_matches('"').trim_matches('\'');
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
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

/// Tokenize quoted paths/arguments without invoking a shell or interpreting backslashes.
fn ssh_words(raw: &str) -> AppResult<Vec<String>> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut quote = None;
    for c in raw.chars() {
        if let Some(q) = quote {
            if c == q {
                quote = None;
            } else {
                word.push(c);
            }
        } else if c == '\'' || c == '"' {
            quote = Some(c);
        } else if c.is_whitespace() {
            if !word.is_empty() {
                words.push(std::mem::take(&mut word));
            }
        } else {
            word.push(c);
        }
    }
    if quote.is_some() {
        return Err(AppError::InvalidInput(
            "Unclosed quote in SSH command.".into(),
        ));
    }
    if !word.is_empty() {
        words.push(word);
    }
    Ok(words)
}

// Only recognize the documented cloudflared SSH transport, never execute ProxyCommand.
fn cloudflare_proxy(raw: &str, hostname: &str) -> Option<String> {
    let mut words = ssh_words(raw).ok()?;
    if words.first().is_some_and(|w| w == "exec") {
        words.remove(0);
    }
    if words.len() != 5 {
        return None;
    }
    let executable = words[0].rsplit(['/', '\\']).next()?.to_ascii_lowercase();
    if !matches!(executable.as_str(), "cloudflared" | "cloudflared.exe")
        || words[1] != "access"
        || words[2] != "ssh"
        || words[3] != "--hostname"
        || (words[4] != "%h" && words[4] != hostname)
    {
        return None;
    }
    Some(words.remove(0))
}

pub fn parse_ssh_config(content: &str) -> Vec<SshConfigCandidate> {
    let mut results = Vec::new();
    let mut aliases = Vec::<String>::new();
    let mut values = std::collections::HashMap::<String, String>::new();
    let mut complex_config = false;
    let flush = |aliases: &mut Vec<String>,
                 values: &mut std::collections::HashMap<String, String>,
                 out: &mut Vec<SshConfigCandidate>,
                 complex: &mut bool| {
        if (aliases.is_empty()
            || aliases
                .iter()
                .any(|a| a.contains('*') || a.contains('?') || a.starts_with('!')))
            && (values.contains_key("proxycommand") || values.contains_key("proxyjump"))
        {
            *complex = true;
        }
        for alias in aliases.drain(..) {
            if alias.contains('*') || alias.contains('?') || alias.starts_with('!') {
                continue;
            }
            let host = values
                .get("hostname")
                .cloned()
                .unwrap_or_else(|| alias.clone());
            let proxy = values
                .get("proxycommand")
                .filter(|p| !p.eq_ignore_ascii_case("none"));
            let cloudflared_path = proxy.and_then(|p| cloudflare_proxy(p, &host));
            let unsupported_proxy = (proxy.is_some() && cloudflared_path.is_none())
                || values
                    .get("proxyjump")
                    .is_some_and(|p| !p.eq_ignore_ascii_case("none"));
            let identity_file = values
                .get("identityfile")
                .filter(|p| !p.eq_ignore_ascii_case("none"))
                .cloned();
            out.push(SshConfigCandidate {
                name: alias,
                host,
                port: values
                    .get("port")
                    .and_then(|p| p.parse::<u16>().ok())
                    .filter(|p| *p > 0)
                    .unwrap_or(22),
                username: values.get("user").cloned().unwrap_or_else(|| "root".into()),
                has_identity_content: identity_file
                    .as_deref()
                    .is_some_and(|p| expand_tilde(p).is_file()),
                identity_file,
                cloudflare_tunnel: cloudflared_path.is_some(),
                cloudflared_path,
                unsupported_proxy,
            });
        }
        values.clear();
    };
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once(|c: char| c.is_whitespace() || c == '=') else {
            continue;
        };
        let key = key.to_ascii_lowercase();
        let value = value.trim().trim_start_matches('=').trim();
        if key == "include" {
            // Common tools (Docker Desktop, OrbStack, Colima) prepend `Include ~/.ssh/config.d/*`.
            // Do not block unrelated explicit Host blocks in the main config.
            continue;
        }
        if key == "match" {
            flush(&mut aliases, &mut values, &mut results, &mut complex_config);
            aliases.clear();
            continue;
        }
        if key == "host" {
            flush(&mut aliases, &mut values, &mut results, &mut complex_config);
            aliases = value
                .split('#')
                .next()
                .unwrap_or("")
                .split_whitespace()
                .map(str::to_string)
                .collect();
        } else {
            let value = if key == "proxycommand" {
                value
            } else {
                value
                    .split('#')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .trim_matches('"')
            };
            if !value.is_empty() {
                values.entry(key).or_insert_with(|| value.to_string());
            }
        }
    }
    flush(&mut aliases, &mut values, &mut results, &mut complex_config);
    if complex_config {
        for candidate in &mut results {
            candidate.unsupported_proxy = true;
        }
    }
    results
}

/// Build the exact input used by the import command, preserving encrypted key text.
pub fn prepare_import(
    entry: SshConfigCandidate,
    group: &str,
) -> AppResult<crate::models::UpsertServerInput> {
    if entry.unsupported_proxy {
        return Err(AppError::InvalidInput(format!("Server '{}' uses an unsupported proxy or complex SSH config (Include/Match/wildcard proxy). Configure its connection manually.", entry.name)));
    }
    let private_key = if let Some(path) = entry.identity_file.as_deref() {
        let path = expand_tilde(path);
        if std::fs::metadata(&path)?.len() > 1024 * 1024 {
            return Err(AppError::InvalidInput(
                "Private key file must be 1 MB or smaller.".into(),
            ));
        }
        let content = std::fs::read_to_string(path)?;
        let content = content.trim_start_matches('\u{feff}').trim();
        let pem = ["OPENSSH ", "RSA ", "EC ", "DSA ", "ENCRYPTED ", ""]
            .iter()
            .any(|kind| content.starts_with(&format!("-----BEGIN {kind}PRIVATE KEY-----")));
        if !pem
            && !content.starts_with("PuTTY-User-Key-File-2:")
            && !content.starts_with("PuTTY-User-Key-File-3:")
        {
            return Err(AppError::InvalidInput(format!(
                "IdentityFile for '{}' is not an OpenSSH, PEM or PuTTY private key.",
                entry.name
            )));
        }
        Some(content.to_string())
    } else {
        None
    };
    let input = crate::models::UpsertServerInput {
        id: None, name: entry.name, group_name: group.into(), tags: vec!["ssh-config".into()],
        host: entry.host, port: entry.port, username: entry.username,
        auth_type: if private_key.is_some() { "key".into() } else { "password".into() },
        password: None, private_key, passphrase: None, ssh_key_id: None, jump_server_id: None,
        cloudflare_tunnel: entry.cloudflare_tunnel, cloudflared_path: entry.cloudflared_path,
        notes: entry.identity_file.map(|p| format!("Imported from ~/.ssh/config ({p}). Enter the passphrase in Edit Server if this key is encrypted."))
            .unwrap_or_else(|| "Imported from ~/.ssh/config".into()),
    };
    crate::ssh::cloudflare::validate_config(input.cloudflare_tunnel, &input.host, None)?;
    Ok(input)
}

/// Parse a pasted SSH command string such as `ssh -i ~/.ssh/id_ed25519 -p 2222 root@1.2.3.4`
pub fn parse_ssh_command(raw: &str) -> AppResult<SshConfigCandidate> {
    let owned = ssh_words(raw)?;
    let tokens: Vec<&str> = owned.iter().map(String::as_str).collect();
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
            t if t.starts_with("-o") || t.starts_with("-J") || t.starts_with("-F") => return Err(AppError::InvalidInput(
                "SSH transport options (-o/-J/-F) must be configured in the server form or imported from SSH config.".into(),
            )),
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

    let final_host = host.filter(|h| !h.trim().is_empty()).ok_or_else(|| {
        AppError::InvalidInput("Could not find hostname or IP in SSH command.".into())
    })?;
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
        cloudflare_tunnel: false,
        cloudflared_path: None,
        unsupported_proxy: false,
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
    fn does_not_silently_ignore_inherited_or_external_proxy_settings() {
        for config in [
            "Host *\n ProxyCommand cloudflared access ssh --hostname %h\nHost actual\n HostName ssh.example.com",
            "Host actual\n HostName ssh.example.com\nMatch user root\n ProxyJump bastion",
        ] {
            let candidates = parse_ssh_config(config);
            assert_eq!(candidates.len(), 1);
            assert!(candidates[0].unsupported_proxy);
            assert!(prepare_import(candidates[0].clone(), "Imported").is_err());
        }
        // Unrelated Include lines (e.g. Docker Desktop / OrbStack) must not block normal hosts.
        let with_include = parse_ssh_config(
            "Include ~/.ssh/config.d/*\nHost actual\n HostName ssh.example.com\n User ubuntu",
        );
        assert_eq!(with_include.len(), 1);
        assert!(!with_include[0].unsupported_proxy);
        assert!(prepare_import(with_include[0].clone(), "Imported").is_ok());

        assert!(parse_ssh_command("ssh -Jbastion root@host").is_err());
        assert!(parse_ssh_command("ssh -oProxyCommand=other root@host").is_err());
        assert!(parse_ssh_command("ssh -Fother-config root@host").is_err());
    }

    #[test]
    fn imports_cloudflare_proxy_without_executing_arbitrary_proxy_commands() {
        let candidates = parse_ssh_config(
            r#"
Host cf-vps
  HostName ssh.example.com
  User ubuntu
  ProxyCommand "C:\Program Files\cloudflared\cloudflared.exe" access ssh --hostname %h
Host unsupported
  HostName jump.example.com
  ProxyCommand arbitrary-command --target %h
Host direct
  HostName 203.0.113.1
"#,
        );
        assert_eq!(candidates.len(), 3);
        assert!(candidates[0].cloudflare_tunnel);
        assert_eq!(
            candidates[0].cloudflared_path.as_deref(),
            Some(r"C:\Program Files\cloudflared\cloudflared.exe")
        );
        let input = prepare_import(candidates[0].clone(), "Imported").unwrap();
        assert!(input.cloudflare_tunnel);
        assert!(candidates[1].unsupported_proxy);
        assert!(prepare_import(candidates[1].clone(), "Imported").is_err());
        assert!(!candidates[2].cloudflare_tunnel);
        assert!(!candidates[2].unsupported_proxy);
    }

    #[test]
    fn imports_ppk_files_with_key_auth_and_preserves_encrypted_contents() {
        for filename in [
            "id_rsa_3072.ppk",
            "id_rsa_3072_enc.ppk",
            "id_rsa_3072.ppk2",
            "id_rsa_3072_enc.ppk2",
        ] {
            let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures")
                .join(filename);
            let config = format!(
                "Host key-test\n  HostName ssh.example.com\n  IdentityFile \"{}\"\n",
                path.display()
            );
            let candidate = parse_ssh_config(&config).remove(0);
            assert!(candidate.has_identity_content);
            let input = prepare_import(candidate, "Imported").unwrap();
            assert_eq!(input.auth_type, "key");
            assert_eq!(
                input.private_key.as_deref(),
                Some(std::fs::read_to_string(path).unwrap().trim())
            );
            let db = crate::db::Database::open(std::path::Path::new(":memory:")).unwrap();
            let id = db.upsert_server(&input, &[42; 32]).unwrap();
            assert!(db.list_servers(&std::collections::HashMap::new()).unwrap()[0].has_private_key);
            assert_eq!(db.get_server_secrets(&id).unwrap().auth_type, "key");
        }
    }

    #[test]
    fn pasted_commands_preserve_quoted_paths_and_reject_ignored_transport_options() {
        let candidate =
            parse_ssh_command(r#"ssh -i "C:\Keys With Spaces\my-key.ppk" root@ssh.example.com"#)
                .unwrap();
        assert_eq!(
            candidate.identity_file.as_deref(),
            Some(r"C:\Keys With Spaces\my-key.ppk")
        );
        assert!(parse_ssh_command("ssh -J jump root@host").is_err());
        assert!(parse_ssh_command(
            r#"ssh -o "ProxyCommand=cloudflared access ssh --hostname %h" root@host"#
        )
        .is_err());
    }

    #[test]
    fn host_comments_do_not_become_server_aliases() {
        let config = "Host prod prod-alt # máy chủ chính\n  HostName ssh.example.com\n\
                      Host db # database\n  HostName 203.0.113.2\n";
        let candidates = parse_ssh_config(config);
        let names: Vec<&str> = candidates.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, ["prod", "prod-alt", "db"]);
        assert_eq!(candidates[0].host, "ssh.example.com");
        assert_eq!(candidates[1].host, "ssh.example.com");
        assert_eq!(candidates[2].host, "203.0.113.2");
    }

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
