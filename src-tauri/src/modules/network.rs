use serde::{Deserialize, Serialize};

use crate::error::AppResult;
use crate::modules::security::parse_ufw_status;
use crate::ssh::pool::SshPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListeningPort {
    pub protocol: String,
    pub local_address: String,
    pub port: u16,
    pub exposure: String, // "public" | "localhost" | "private"
    pub process_name: String,
    pub pid: Option<u32>,
    pub firewall_status: String, // "allowed" | "blocked" | "ufw_inactive" | "local_only"
}

pub const PORTS_AND_UFW_CMD: &str = r#"echo "===PORTS==="
ss -tulpnH 2>/dev/null || ss -tulpn 2>/dev/null | tail -n +2
echo "===UFW==="
ufw status verbose 2>/dev/null || echo "UFW_UNAVAILABLE"
echo "===UFW_NUM==="
ufw status numbered 2>/dev/null || true"#;

pub async fn list_listening_ports(pool: &SshPool, server_id: &str) -> AppResult<Vec<ListeningPort>> {
    let out = pool.exec_command(server_id, PORTS_AND_UFW_CMD, 12).await?;
    Ok(parse_listening_ports(&out.stdout))
}

pub fn parse_listening_ports(raw: &str) -> Vec<ListeningPort> {
    let mut ports_sec = String::new();
    let mut ufw_raw = String::new();
    let mut mode = 0;

    for line in raw.lines() {
        let t = line.trim();
        if t == "===PORTS===" {
            mode = 1;
            continue;
        }
        if t == "===UFW===" || t == "===UFW_NUM===" {
            mode = 2;
            ufw_raw.push_str(line);
            ufw_raw.push('\n');
            continue;
        }
        if mode == 1 {
            ports_sec.push_str(line);
            ports_sec.push('\n');
        } else if mode == 2 {
            ufw_raw.push_str(line);
            ufw_raw.push('\n');
        }
    }

    let ufw = parse_ufw_status(&ufw_raw);
    let mut results = Vec::new();

    for line in ports_sec.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 5 {
            continue;
        }
        let protocol = parts[0].to_lowercase();
        if !protocol.starts_with("tcp") && !protocol.starts_with("udp") {
            continue;
        }
        let local_col = parts[4];
        let (addr, port_str) = split_host_port(local_col);
        let Ok(port) = port_str.parse::<u16>() else {
            continue;
        };

        let proc_col = if parts.len() >= 7 {
            parts[6..].join(" ")
        } else {
            String::new()
        };
        let (process_name, pid) = parse_ss_process(&proc_col);

        let exposure = classify_exposure(&addr);
        let firewall_status = if exposure == "localhost" {
            "local_only".to_string()
        } else if !ufw.installed || !ufw.active {
            "ufw_inactive".to_string()
        } else {
            let matching = ufw.rules.iter().find(|r| {
                let target_port = r.to.split('/').next().unwrap_or("");
                let target_proto = r.to.split('/').nth(1);
                let port_match = target_port == port.to_string()
                    || (port == 22 && target_port.eq_ignore_ascii_case("OpenSSH"));
                let proto_match = target_proto.map_or(true, |p| protocol.starts_with(p));
                port_match && proto_match
            });
            match matching {
                Some(r) if r.action.to_uppercase().contains("ALLOW") || r.action.to_uppercase().contains("LIMIT") => {
                    "allowed".to_string()
                }
                Some(_) => "blocked".to_string(),
                None => {
                    if ufw.default_incoming.to_lowercase().contains("deny")
                        || ufw.default_incoming.to_lowercase().contains("reject")
                    {
                        "blocked".to_string()
                    } else {
                        "allowed".to_string()
                    }
                }
            }
        };

        // Deduplicate identical proto + addr + port entries
        if !results.iter().any(|r: &ListeningPort| {
            r.protocol == protocol && r.local_address == addr && r.port == port
        }) {
            results.push(ListeningPort {
                protocol,
                local_address: addr,
                port,
                exposure,
                process_name,
                pid,
                firewall_status,
            });
        }
    }

    results.sort_by_key(|p| (p.exposure != "public", p.port));
    results
}

fn split_host_port(s: &str) -> (String, String) {
    if let Some((h, p)) = s.rsplit_once(':') {
        let clean_host = h.trim_matches(|c| c == '[' || c == ']').to_string();
        (clean_host, p.to_string())
    } else {
        (s.to_string(), String::new())
    }
}

fn classify_exposure(addr: &str) -> String {
    if addr == "127.0.0.1" || addr == "::1" || addr.starts_with("127.") {
        "localhost".to_string()
    } else if addr == "0.0.0.0" || addr == "*" || addr == "::" {
        "public".to_string()
    } else if addr.starts_with("10.")
        || addr.starts_with("192.168.")
        || addr.starts_with("172.")
        || addr.starts_with("fe80:")
    {
        "private".to_string()
    } else {
        "public".to_string()
    }
}

fn parse_ss_process(raw: &str) -> (String, Option<u32>) {
    // e.g. users:(("nginx",pid=1204,fd=6))
    let name = raw
        .split('"')
        .nth(1)
        .unwrap_or("unknown")
        .to_string();
    let pid = raw.split("pid=").nth(1).and_then(|rest| {
        rest.chars()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .parse::<u32>()
            .ok()
    });
    (name, pid)
}
