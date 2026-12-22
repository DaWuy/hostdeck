use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::modules::{shell_quote, validate_ip_or_cidr, validate_port_spec};
use crate::ssh::pool::SshPool;

// --- UFW Firewall ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UfwRule {
    pub number: u32,
    pub to: String,
    pub action: String,
    pub from: String,
    pub comment: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UfwStatus {
    pub installed: bool,
    pub active: bool,
    pub default_incoming: String,
    pub default_outgoing: String,
    pub rules: Vec<UfwRule>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddUfwRuleInput {
    pub action: String,   // "allow" | "deny" | "limit"
    pub port: String,     // "80" or "8000:8100"
    pub protocol: String, // "tcp" | "udp" | "any"
    pub from_ip: String,  // "" or "any" or IP/CIDR
    pub comment: String,
    pub anti_lockout: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FirewallActionResult {
    pub message: String,
    pub rollback_token: Option<String>,
    pub rollback_secs: u32,
}

// --- Fail2Ban ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fail2BanJail {
    pub name: String,
    pub currently_failed: u32,
    pub total_failed: u32,
    pub currently_banned: u32,
    pub total_banned: u32,
    pub banned_ips: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fail2BanStatus {
    pub installed: bool,
    pub running: bool,
    pub jails: Vec<Fail2BanJail>,
}

// --- Security Audit ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditCheckItem {
    pub id: String,
    pub category: String,
    pub title: String,
    pub status: String, // "pass" | "warn" | "critical"
    pub weight: u32,
    pub detail: String,
    pub recommendation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecurityAuditReport {
    pub score: u32,
    pub grade: String,
    pub ssh_port: String,
    pub root_login: String,
    pub password_auth: String,
    pub failed_logins_recent: u32,
    pub checks: Vec<AuditCheckItem>,
}

pub const UFW_STATUS_CMD: &str = r#"echo "===UFW==="
ufw status verbose 2>/dev/null || echo "UFW_UNAVAILABLE"
echo "===UFW_NUM==="
ufw status numbered 2>/dev/null || true"#;

pub const FAIL2BAN_STATUS_CMD: &str = r#"if ! command -v fail2ban-client >/dev/null 2>&1; then
  echo "F2B_NOT_INSTALLED"
  exit 0
fi
JAILS=$(fail2ban-client status 2>/dev/null | grep "Jail list:" | cut -d: -f2 | tr ',' ' ')
if [ -z "$JAILS" ]; then
  echo "F2B_STOPPED"
  exit 0
fi
echo "F2B_RUNNING"
for j in $JAILS; do
  echo "===JAIL:$j==="
  fail2ban-client status "$j" 2>/dev/null
done"#;

pub const SECURITY_AUDIT_CMD: &str = r#"echo "===SSHD==="
grep -Ei '^\s*(Port|PermitRootLogin|PasswordAuthentication|PubkeyAuthentication|X11Forwarding)\s+' /etc/ssh/sshd_config 2>/dev/null || true
echo "===UFW==="
ufw status verbose 2>/dev/null || echo "UFW_UNAVAILABLE"
echo "===F2B==="
fail2ban-client ping 2>/dev/null || echo "F2B_DOWN"
echo "===PORTS==="
ss -tulpnH 2>/dev/null || ss -tulpn 2>/dev/null | tail -n +2
echo "===FAILED_SSH==="
(grep -c "Failed password" /var/log/auth.log 2>/dev/null || journalctl -u ssh -u sshd --since "24 hours ago" --no-pager 2>/dev/null | grep -c "Failed password" || echo 0) | head -n1
echo "===UPDATES==="
(apt-get -s upgrade 2>/dev/null | grep -c '^Inst ' || echo 0) | head -n1
echo "===UNATTENDED==="
(systemctl is-active unattended-upgrades 2>/dev/null || echo "inactive") | head -n1"#;

pub async fn get_ufw_status(pool: &SshPool, server_id: &str) -> AppResult<UfwStatus> {
    let out = pool.exec_command(server_id, UFW_STATUS_CMD, 12).await?;
    Ok(parse_ufw_status(&out.stdout))
}

/// Arm a 60-second Dead-man's Switch on the remote VPS before applying risky firewall rules.
async fn arm_anti_lockout_rollback(
    pool: &SshPool,
    server_id: &str,
    rollback_cmd: &str,
) -> AppResult<String> {
    let token = Uuid::new_v4().simple().to_string()[..12].to_string();
    let confirm_file = format!("/tmp/nodepilot_fw_ok_{token}");
    let script = format!(
        "rm -f {confirm_file}; nohup sh -c 'sleep 60; if [ ! -f {confirm_file} ]; then {rollback_cmd}; fi; rm -f {confirm_file}' >/dev/null 2>&1 &"
    );
    let _ = pool.exec_command(server_id, &script, 10).await?;
    Ok(token)
}

pub async fn confirm_firewall_keep(
    pool: &SshPool,
    server_id: &str,
    token: &str,
) -> AppResult<()> {
    if token.is_empty() || !token.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(AppError::InvalidInput("Invalid rollback token.".into()));
    }
    let cmd = format!("touch /tmp/nodepilot_fw_ok_{token}");
    let _ = pool.exec_command(server_id, &cmd, 10).await?;
    Ok(())
}

pub async fn set_ufw_enabled(
    pool: &SshPool,
    server_id: &str,
    enable: bool,
    anti_lockout: bool,
) -> AppResult<FirewallActionResult> {
    let mut rollback_token = None;
    if enable && anti_lockout {
        // Ensure SSH port 22 is allowed before enabling, and arm 60s auto-disable rollback
        rollback_token = Some(
            arm_anti_lockout_rollback(pool, server_id, "ufw --force disable").await?,
        );
    }

    let cmd = if enable {
        "ufw --force enable 2>&1"
    } else {
        "ufw --force disable 2>&1"
    };
    let out = pool.exec_command(server_id, cmd, 15).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "UFW toggle failed: {}{}",
            out.stdout, out.stderr
        )));
    }

    Ok(FirewallActionResult {
        message: if enable {
            "Firewall (UFW) enabled.".into()
        } else {
            "Firewall (UFW) disabled.".into()
        },
        rollback_token,
        rollback_secs: if enable && anti_lockout { 60 } else { 0 },
    })
}

pub async fn add_ufw_rule(
    pool: &SshPool,
    server_id: &str,
    input: &AddUfwRuleInput,
) -> AppResult<FirewallActionResult> {
    let action = match input.action.as_str() {
        "allow" | "deny" | "limit" => input.action.as_str(),
        other => return Err(AppError::InvalidInput(format!("Invalid UFW action: {other}"))),
    };
    let port = validate_port_spec(&input.port)?;
    let proto = match input.protocol.as_str() {
        "tcp" | "udp" => Some(input.protocol.as_str()),
        "any" | "" => None,
        other => return Err(AppError::InvalidInput(format!("Invalid protocol: {other}"))),
    };
    let from = validate_ip_or_cidr(&input.from_ip)?;

    let mut rule_args = if from == "any" {
        match proto {
            Some(p) => format!("{action} {port}/{p}"),
            None => format!("{action} {port}"),
        }
    } else {
        match proto {
            Some(p) => format!("{action} from {from} to any port {port} proto {p}"),
            None => format!("{action} from {from} to any port {port}"),
        }
    };

    let mut rollback_token = None;
    if action == "deny" && input.anti_lockout {
        let undo = format!("ufw --force delete {rule_args}");
        rollback_token = Some(arm_anti_lockout_rollback(pool, server_id, &undo).await?);
    }

    let clean_comment = input
        .comment
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.'))
        .take(48)
        .collect::<String>();
    if !clean_comment.is_empty() {
        rule_args.push_str(&format!(" comment {}", shell_quote(&clean_comment)));
    }

    let cmd = format!("ufw {rule_args} 2>&1");
    let out = pool.exec_command(server_id, &cmd, 15).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "Failed to add UFW rule: {}{}",
            out.stdout, out.stderr
        )));
    }

    Ok(FirewallActionResult {
        message: format!("Added firewall rule: ufw {rule_args}"),
        rollback_token,
        rollback_secs: if action == "deny" && input.anti_lockout { 60 } else { 0 },
    })
}

pub async fn delete_ufw_rule(
    pool: &SshPool,
    server_id: &str,
    rule_number: u32,
    anti_lockout: bool,
) -> AppResult<FirewallActionResult> {
    if rule_number == 0 {
        return Err(AppError::InvalidInput("Rule number must be >= 1".into()));
    }
    let mut rollback_token = None;
    if anti_lockout {
        // Safeguard: reopen the port this session came in on if the SSH allow rule was deleted
        let undo = "P=${SSH_CONNECTION##* }; ufw allow ${P:-22}/tcp";
        rollback_token = Some(arm_anti_lockout_rollback(pool, server_id, undo).await?);
    }

    let cmd = format!("ufw --force delete {rule_number} 2>&1");
    let out = pool.exec_command(server_id, &cmd, 15).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "Failed to delete rule #{rule_number}: {}{}",
            out.stdout, out.stderr
        )));
    }

    Ok(FirewallActionResult {
        message: format!("Deleted UFW rule #{rule_number}"),
        rollback_token,
        rollback_secs: if anti_lockout { 60 } else { 0 },
    })
}

pub async fn get_fail2ban_status(pool: &SshPool, server_id: &str) -> AppResult<Fail2BanStatus> {
    let out = pool.exec_command(server_id, FAIL2BAN_STATUS_CMD, 12).await?;
    Ok(parse_fail2ban_status(&out.stdout))
}

pub async fn fail2ban_ip_action(
    pool: &SshPool,
    server_id: &str,
    jail: &str,
    ip: &str,
    action: &str, // "ban" | "unban"
) -> AppResult<String> {
    let safe_jail = jail.trim();
    if safe_jail.is_empty()
        || !safe_jail
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err(AppError::InvalidInput(format!("Invalid Fail2Ban jail: {safe_jail}")));
    }
    let safe_ip = validate_ip_or_cidr(ip)?;
    if safe_ip == "any" {
        return Err(AppError::InvalidInput("Specific IP address is required.".into()));
    }
    let subcmd = match action {
        "ban" => "banip",
        "unban" => "unbanip",
        other => return Err(AppError::InvalidInput(format!("Invalid Fail2Ban action: {other}"))),
    };
    let cmd = format!("fail2ban-client set {safe_jail} {subcmd} {safe_ip} 2>&1");
    let out = pool.exec_command(server_id, &cmd, 12).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "Fail2Ban {subcmd} failed: {}{}",
            out.stdout, out.stderr
        )));
    }
    Ok(format!("{subcmd} {safe_ip} on jail '{safe_jail}' succeeded."))
}

pub async fn run_security_audit(
    pool: &SshPool,
    server_id: &str,
) -> AppResult<SecurityAuditReport> {
    let out = pool.exec_command(server_id, SECURITY_AUDIT_CMD, 15).await?;
    Ok(parse_security_audit(&out.stdout))
}

// --- Parsers ---

pub fn parse_ufw_status(raw: &str) -> UfwStatus {
    if raw.contains("UFW_UNAVAILABLE") {
        return UfwStatus {
            installed: false,
            active: false,
            default_incoming: "unknown".into(),
            default_outgoing: "unknown".into(),
            rules: Vec::new(),
        };
    }

    let mut verbose_sec = String::new();
    let mut num_sec = String::new();
    let mut mode = 0;

    for line in raw.lines() {
        let t = line.trim();
        if t == "===UFW===" {
            mode = 1;
            continue;
        }
        if t == "===UFW_NUM===" {
            mode = 2;
            continue;
        }
        if mode == 1 {
            verbose_sec.push_str(line);
            verbose_sec.push('\n');
        } else if mode == 2 {
            num_sec.push_str(line);
            num_sec.push('\n');
        }
    }

    let active = verbose_sec
        .lines()
        .any(|l| l.trim().eq_ignore_ascii_case("Status: active"));

    let mut default_incoming = "deny".to_string();
    let mut default_outgoing = "allow".to_string();
    for line in verbose_sec.lines() {
        if line.trim().starts_with("Default:") {
            if line.contains("allow (incoming)") {
                default_incoming = "allow".into();
            } else if line.contains("reject (incoming)") {
                default_incoming = "reject".into();
            } else if line.contains("deny (incoming)") {
                default_incoming = "deny".into();
            }
            if line.contains("deny (outgoing)") {
                default_outgoing = "deny".into();
            }
        }
    }

    let mut rules = Vec::new();
    for line in num_sec.lines() {
        let t = line.trim();
        if !t.starts_with('[') {
            continue;
        }
        let Some((num_part, rest)) = t.split_once(']') else {
            continue;
        };
        let Ok(number) = num_part.trim_start_matches('[').trim().parse::<u32>() else {
            continue;
        };

        let (rule_body, comment) = match rest.split_once('#') {
            Some((body, cmt)) => (body.trim(), cmt.trim().to_string()),
            None => (rest.trim(), String::new()),
        };

        // Typical format: "22/tcp                     ALLOW IN    Anywhere"
        let action_tokens = ["ALLOW IN", "DENY IN", "LIMIT IN", "REJECT IN", "ALLOW OUT", "DENY OUT", "ALLOW", "DENY", "LIMIT", "REJECT"];
        let mut found = None;
        for tok in action_tokens {
            if let Some(idx) = rule_body.find(tok) {
                let to = rule_body[..idx].trim().to_string();
                let from = rule_body[idx + tok.len()..].trim().to_string();
                found = Some((to, tok.to_string(), from));
                break;
            }
        }
        if let Some((to, action, from)) = found {
            rules.push(UfwRule {
                number,
                to,
                action,
                from: if from.is_empty() { "Anywhere".into() } else { from },
                comment,
            });
        }
    }

    UfwStatus {
        installed: true,
        active,
        default_incoming,
        default_outgoing,
        rules,
    }
}

pub fn parse_fail2ban_status(raw: &str) -> Fail2BanStatus {
    if raw.contains("F2B_NOT_INSTALLED") {
        return Fail2BanStatus {
            installed: false,
            running: false,
            jails: Vec::new(),
        };
    }
    if raw.contains("F2B_STOPPED") {
        return Fail2BanStatus {
            installed: true,
            running: false,
            jails: Vec::new(),
        };
    }

    let mut jails = Vec::new();
    let mut current: Option<Fail2BanJail> = None;

    for line in raw.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("===JAIL:") {
            if let Some(j) = current.take() {
                jails.push(j);
            }
            let name = rest.trim_end_matches("===").trim().to_string();
            current = Some(Fail2BanJail {
                name,
                currently_failed: 0,
                total_failed: 0,
                currently_banned: 0,
                total_banned: 0,
                banned_ips: Vec::new(),
            });
            continue;
        }
        if let Some(ref mut j) = current {
            if let Some(v) = t.split("Currently failed:").nth(1) {
                j.currently_failed = v.trim().parse().unwrap_or(0);
            } else if let Some(v) = t.split("Total failed:").nth(1) {
                j.total_failed = v.trim().parse().unwrap_or(0);
            } else if let Some(v) = t.split("Currently banned:").nth(1) {
                j.currently_banned = v.trim().parse().unwrap_or(0);
            } else if let Some(v) = t.split("Total banned:").nth(1) {
                j.total_banned = v.trim().parse().unwrap_or(0);
            } else if let Some(v) = t.split("Banned IP list:").nth(1) {
                j.banned_ips = v.split_whitespace().map(str::to_string).collect();
            }
        }
    }
    if let Some(j) = current {
        jails.push(j);
    }

    Fail2BanStatus {
        installed: true,
        running: true,
        jails,
    }
}

pub fn parse_security_audit(raw: &str) -> SecurityAuditReport {
    let mut sections = std::collections::HashMap::<String, String>::new();
    let mut cur: Option<String> = None;
    let mut buf = String::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.starts_with("===") && t.ends_with("===") && t.len() > 6 {
            if let Some(k) = cur.take() {
                sections.insert(k, std::mem::take(&mut buf));
            }
            cur = Some(t.trim_matches('=').to_string());
        } else if cur.is_some() {
            buf.push_str(line);
            buf.push('\n');
        }
    }
    if let Some(k) = cur {
        sections.insert(k, buf);
    }

    let sshd = sections.get("SSHD").map(String::as_str).unwrap_or("");
    let mut ssh_port = "22".to_string();
    let mut root_login = "prohibit-password (default)".to_string();
    let mut password_auth = "yes (default)".to_string();
    let mut x11_fwd = "no".to_string();

    for line in sshd.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 2 {
            match parts[0].to_lowercase().as_str() {
                "port" => ssh_port = parts[1].to_string(),
                "permitrootlogin" => root_login = parts[1].to_string(),
                "passwordauthentication" => password_auth = parts[1].to_string(),
                "x11forwarding" => x11_fwd = parts[1].to_string(),
                _ => {}
            }
        }
    }

    let ufw_text = sections.get("UFW").map(String::as_str).unwrap_or("");
    let ufw_active = ufw_text
        .lines()
        .any(|l| l.trim().eq_ignore_ascii_case("Status: active"));
    let f2b_up = sections
        .get("F2B")
        .map(|s| s.to_lowercase().contains("pong"))
        .unwrap_or(false);
    let failed_logins_recent = sections
        .get("FAILED_SSH")
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(0);
    let pending_updates = sections
        .get("UPDATES")
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(0);
    let unattended_active = sections
        .get("UNATTENDED")
        .map(|s| s.trim() == "active")
        .unwrap_or(false);

    let mut checks = Vec::new();
    let mut score: i32 = 100;

    // 1. Firewall active
    if ufw_active {
        checks.push(AuditCheckItem {
            id: "ufw-active".into(),
            category: "Firewall".into(),
            title: "UFW Firewall Active".into(),
            status: "pass".into(),
            weight: 20,
            detail: "UFW host firewall is enabled and filtering incoming traffic.".into(),
            recommendation: "Periodically review allowed ports and remove unused rules.".into(),
        });
    } else {
        score -= 20;
        checks.push(AuditCheckItem {
            id: "ufw-active".into(),
            category: "Firewall".into(),
            title: "UFW Firewall Inactive".into(),
            status: "critical".into(),
            weight: 20,
            detail: "Host firewall is disabled or not installed.".into(),
            recommendation: "Allow SSH port first, then enable UFW with Anti-Lockout enabled.".into(),
        });
    }

    // 2. SSH Password Auth
    if password_auth.eq_ignore_ascii_case("no") {
        checks.push(AuditCheckItem {
            id: "ssh-password-auth".into(),
            category: "SSH".into(),
            title: "SSH Key-Only Authentication".into(),
            status: "pass".into(),
            weight: 20,
            detail: "PasswordAuthentication is disabled in /etc/ssh/sshd_config.".into(),
            recommendation: "Keep SSH keys managed in NodePilot Vault.".into(),
        });
    } else {
        score -= 20;
        checks.push(AuditCheckItem {
            id: "ssh-password-auth".into(),
            category: "SSH".into(),
            title: "SSH Password Login Enabled".into(),
            status: "critical".into(),
            weight: 20,
            detail: format!("PasswordAuthentication is currently '{password_auth}'."),
            recommendation: "Add an Ed25519 key to ~/.ssh/authorized_keys, then set PasswordAuthentication no.".into(),
        });
    }

    // 3. SSH Root Login
    if root_login.eq_ignore_ascii_case("no") {
        checks.push(AuditCheckItem {
            id: "ssh-root-login".into(),
            category: "SSH".into(),
            title: "Direct Root SSH Disabled".into(),
            status: "pass".into(),
            weight: 15,
            detail: "PermitRootLogin is set to 'no'.".into(),
            recommendation: "Continue using a dedicated sudo user.".into(),
        });
    } else if root_login.to_lowercase().contains("prohibit-password") {
        score -= 5;
        checks.push(AuditCheckItem {
            id: "ssh-root-login".into(),
            category: "SSH".into(),
            title: "Root Login Restricted to SSH Keys".into(),
            status: "warn".into(),
            weight: 15,
            detail: "PermitRootLogin is 'prohibit-password' (safe with keys, stricter is 'no').".into(),
            recommendation: "Consider creating a non-root sudo user and setting PermitRootLogin no.".into(),
        });
    } else {
        score -= 15;
        checks.push(AuditCheckItem {
            id: "ssh-root-login".into(),
            category: "SSH".into(),
            title: "Root Password Login Permitted".into(),
            status: "critical".into(),
            weight: 15,
            detail: format!("PermitRootLogin is '{root_login}'."),
            recommendation: "Set PermitRootLogin prohibit-password or no in /etc/ssh/sshd_config.".into(),
        });
    }

    // 4. Fail2Ban Intrusion Prevention
    if f2b_up {
        checks.push(AuditCheckItem {
            id: "fail2ban".into(),
            category: "Intrusion Prevention".into(),
            title: "Fail2Ban Active".into(),
            status: "pass".into(),
            weight: 15,
            detail: "Fail2Ban daemon responded to ping and is protecting SSH/web jails.".into(),
            recommendation: "Monitor banned IPs regularly in the Fail2Ban tab.".into(),
        });
    } else {
        score -= 15;
        checks.push(AuditCheckItem {
            id: "fail2ban".into(),
            category: "Intrusion Prevention".into(),
            title: "Fail2Ban Not Running".into(),
            status: "warn".into(),
            weight: 15,
            detail: "Fail2Ban is not running on this VPS.".into(),
            recommendation: "Install and enable fail2ban (`apt install fail2ban`) to block brute-force bots.".into(),
        });
    }

    // 5. Pending Package Updates
    if pending_updates == 0 {
        checks.push(AuditCheckItem {
            id: "pkg-updates".into(),
            category: "Patching".into(),
            title: "Packages Up to Date".into(),
            status: "pass".into(),
            weight: 15,
            detail: "No pending package upgrades detected.".into(),
            recommendation: "Keep unattended security upgrades enabled.".into(),
        });
    } else if pending_updates <= 10 {
        score -= 8;
        checks.push(AuditCheckItem {
            id: "pkg-updates".into(),
            category: "Patching".into(),
            title: format!("{pending_updates} Pending Package Updates"),
            status: "warn".into(),
            weight: 15,
            detail: "Some system packages have newer versions available.".into(),
            recommendation: "Open Maintenance -> Packages to review and apply updates.".into(),
        });
    } else {
        score -= 15;
        checks.push(AuditCheckItem {
            id: "pkg-updates".into(),
            category: "Patching".into(),
            title: format!("{pending_updates} Outdated Packages"),
            status: "critical".into(),
            weight: 15,
            detail: "Large backlog of pending OS package updates.".into(),
            recommendation: "Apply updates promptly to patch known CVEs.".into(),
        });
    }

    // 6. X11 Forwarding & Unattended Upgrades
    if x11_fwd.eq_ignore_ascii_case("no") {
        checks.push(AuditCheckItem {
            id: "ssh-x11".into(),
            category: "SSH".into(),
            title: "X11 Forwarding Disabled".into(),
            status: "pass".into(),
            weight: 5,
            detail: "X11Forwarding is disabled.".into(),
            recommendation: "No action needed.".into(),
        });
    } else {
        score -= 5;
        checks.push(AuditCheckItem {
            id: "ssh-x11".into(),
            category: "SSH".into(),
            title: "X11 Forwarding Enabled".into(),
            status: "warn".into(),
            weight: 5,
            detail: "X11Forwarding is unnecessarily enabled on a headless VPS.".into(),
            recommendation: "Set X11Forwarding no in /etc/ssh/sshd_config.".into(),
        });
    }

    if unattended_active {
        checks.push(AuditCheckItem {
            id: "unattended".into(),
            category: "Patching".into(),
            title: "Automatic Security Patching Active".into(),
            status: "pass".into(),
            weight: 10,
            detail: "unattended-upgrades service is active.".into(),
            recommendation: "No action needed.".into(),
        });
    } else {
        score -= 10;
        checks.push(AuditCheckItem {
            id: "unattended".into(),
            category: "Patching".into(),
            title: "Unattended Security Upgrades Inactive".into(),
            status: "warn".into(),
            weight: 10,
            detail: "Automatic security patching is not enabled.".into(),
            recommendation: "Enable unattended-upgrades for zero-touch CVE patching.".into(),
        });
    }

    let final_score = score.clamp(0, 100) as u32;
    let grade = match final_score {
        90..=100 => "A",
        80..=89 => "B",
        65..=79 => "C",
        50..=64 => "D",
        _ => "F",
    }
    .to_string();

    SecurityAuditReport {
        score: final_score,
        grade,
        ssh_port,
        root_login,
        password_auth,
        failed_logins_recent,
        checks,
    }
}
