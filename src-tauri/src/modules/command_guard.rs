//! Best-effort guard that stops catastrophic shell commands sent through MCP.
//!
//! This is a safety net against mistakes, not a sandbox: a shell offers endless ways to
//! hide a command (`base64 -d | sh`, scripts, variables). Human approval and an SSH user
//! with limited rights remain the real boundary.

/// Directories whose recursive removal breaks the host or destroys its data.
const CRITICAL_DIRS: &[&str] = &[
    "/bin", "/boot", "/dev", "/etc", "/home", "/lib", "/lib32", "/lib64", "/opt", "/proc",
    "/root", "/run", "/sbin", "/srv", "/sys", "/usr", "/var",
];

/// Words that may precede the real command in a segment.
const COMMAND_PREFIXES: &[&str] = &[
    "sudo", "doas", "env", "nohup", "nice", "ionice", "time", "exec", "command", "bash", "sh",
    "dash", "zsh", "then", "do", "else", "timeout", "setsid", "xargs",
];

/// Raw disks, as opposed to `/dev/null` and friends.
fn is_disk_device(path: &str) -> bool {
    ["/dev/sd", "/dev/nvme", "/dev/vd", "/dev/xvd", "/dev/mmcblk"]
        .iter()
        .any(|p| path.starts_with(p))
}

fn blocked(reason: &str) -> Result<(), String> {
    Err(format!("Blocked by Command Guard: {reason}"))
}

/// True for `/`, `/*`, a critical directory, or everything directly inside one (`/etc/*`).
fn is_critical_path(raw: &str) -> bool {
    if !raw.starts_with('/') {
        return false;
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in raw.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    if parts.last().is_some_and(|p| matches!(*p, "*" | ".*" | "{*,.*}")) {
        parts.pop();
    }
    match parts.as_slice() {
        [] => true,
        [top] => top.starts_with('{') || CRITICAL_DIRS.contains(&format!("/{top}").as_str()),
        _ => false,
    }
}

fn base_name(token: &str) -> &str {
    token.rsplit('/').next().unwrap_or(token)
}

/// Splits a shell line into simple commands. Quotes are dropped so that commands wrapped in
/// `bash -c "..."` are inspected as well.
fn segments(command: &str) -> Vec<Vec<String>> {
    let unquoted: String = command
        .chars()
        .filter(|c| !matches!(c, '\'' | '"' | '\\'))
        .collect::<String>()
        .to_ascii_lowercase();
    unquoted
        .split(['\n', '\r', ';', '&', '|', '(', ')', '`'])
        .map(|seg| {
            let mut is_option_value = false;
            seg.split_whitespace()
                .skip_while(|t| {
                    // `sudo -u root reboot`: the word after such an option is not the command
                    let was_value = std::mem::replace(&mut is_option_value, matches!(*t, "-u" | "-g"));
                    was_value
                        || COMMAND_PREFIXES.contains(&base_name(t))
                        || t.starts_with('-')
                        // `timeout 5s`, `nice -n 10`
                        || t.starts_with(|c: char| c.is_ascii_digit())
                        || (t.contains('=') && !t.starts_with('/'))
                        || matches!(*t, "{" | "}" | "!")
                })
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .filter(|tokens| !tokens.is_empty())
        .collect()
}

fn has_short_flag(tokens: &[String], flag: char) -> bool {
    tokens
        .iter()
        .any(|t| t.starts_with('-') && !t.starts_with("--") && t.contains(flag))
}

fn has_token(tokens: &[String], wanted: &[&str]) -> bool {
    tokens.iter().any(|t| wanted.contains(&t.as_str()))
}

fn check_segment(tokens: &[String]) -> Result<(), String> {
    let program = base_name(&tokens[0]);
    let args = &tokens[1..];

    // `rm` may be nested (`xargs rm -rf /etc`, `find ... -exec rm ...`), so look anywhere.
    if let Some(pos) = tokens.iter().position(|t| base_name(t) == "rm") {
        let rm_args = &tokens[pos + 1..];
        let recursive = has_short_flag(rm_args, 'r') || has_token(rm_args, &["--recursive"]);
        if has_token(rm_args, &["--no-preserve-root"])
            || (recursive && rm_args.iter().any(|t| is_critical_path(t)))
        {
            return blocked("recursive delete of '/' or a system directory is forbidden.");
        }
    }

    match program {
        "find" => {
            let deletes = has_token(args, &["-delete"]) || args.iter().any(|t| base_name(t) == "rm");
            let target = args.iter().take_while(|t| !t.starts_with('-')).any(|t| is_critical_path(t));
            if deletes && target {
                return blocked("mass delete under '/' or a system directory is forbidden.");
            }
        }
        "chmod" | "chown" => {
            let recursive = has_short_flag(args, 'r') || has_token(args, &["--recursive"]);
            if recursive && args.iter().any(|t| is_critical_path(t)) {
                return blocked("recursive permission change on a system directory is forbidden.");
            }
        }
        "dd" => {
            if args.iter().any(|t| t.starts_with("of=/dev/") && t != "of=/dev/null") {
                return blocked("raw block device write (dd of=/dev/...) is forbidden.");
            }
        }
        "tee" | "cp" => {
            if args.iter().any(|t| is_disk_device(t)) {
                return blocked("writing to a raw disk device is forbidden.");
            }
        }
        "shred" | "wipefs" | "blkdiscard" => {
            if args.iter().any(|t| t.starts_with("/dev/")) {
                return blocked("wiping a block device is forbidden.");
            }
        }
        "shutdown" | "poweroff" | "halt" | "reboot" | "kexec" => {
            return blocked("host shutdown/reboot is disabled via MCP.");
        }
        "init" | "telinit" => {
            if has_token(args, &["0", "6"]) {
                return blocked("host shutdown/reboot is disabled via MCP.");
            }
        }
        "systemctl" => {
            if has_token(args, &["poweroff", "halt", "reboot", "kexec", "soft-reboot"]) {
                return blocked("host shutdown/reboot is disabled via MCP.");
            }
        }
        p if p == "mkfs" || p.starts_with("mkfs.") => {
            return blocked("filesystem format (mkfs) is forbidden via MCP.");
        }
        _ => {}
    }
    Ok(())
}

/// Blocks catastrophic commands even when Full Exec is enabled.
pub fn check_command_guard(command: &str) -> Result<(), String> {
    let compact: String = command.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.contains(":(){:|:&};:") {
        return blocked("fork bomb pattern detected.");
    }
    if [">/dev/sd", ">/dev/nvme", ">/dev/vd", ">/dev/xvd", ">/dev/mmcblk"]
        .iter()
        .any(|p| compact.to_ascii_lowercase().contains(p))
    {
        return blocked("redirecting output to a raw disk device is forbidden.");
    }
    segments(command).iter().try_for_each(|tokens| check_segment(tokens))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_catastrophic_commands() {
        for cmd in [
            "rm -rf /",
            "sudo -u root reboot",
            "timeout 5 reboot",
            "nice -n 10 reboot",
            "rm -rf /{etc,usr}",
            "echo x | tee /dev/sda",
            "sudo rm -fr /*",
            "rm -r -f /",
            "rm --recursive --force /",
            "rm -rf /etc",
            "rm -rf /etc/",
            "rm -rf /var/*",
            "rm -rf //etc/../",
            "/bin/rm -Rf /usr",
            "rm -rf \"/\"",
            "bash -c 'rm -rf /home'",
            "echo ok\nrm -rf /boot",
            "echo $(rm -rf /root)",
            "echo /etc | xargs rm -rf /etc",
            "find / -delete",
            "find /etc -type f -exec rm {} +",
            "chmod -R 777 /",
            "chown -R nobody /etc",
            "mkfs.ext4 /dev/sda1",
            "sudo mkfs -t ext4 /dev/sda1",
            "dd if=/dev/zero of=/dev/sda bs=1M",
            "cat x > /dev/sda",
            "wipefs -a /dev/sda",
            "sudo shutdown -h now",
            "reboot",
            "sudo -n reboot",
            "/sbin/reboot",
            "true && systemctl poweroff",
            "init 6",
            ":(){ :|:& };:",
        ] {
            assert!(check_command_guard(cmd).is_err(), "should block: {cmd}");
        }
    }

    #[test]
    fn allows_ordinary_operations() {
        for cmd in [
            "rm -rf /tmp/build-cache",
            "rm -rf /var/www/app/dist",
            "rm /etc/nginx/sites-enabled/old.conf",
            "find /var/log/app -name '*.gz' -delete",
            "find /etc -name '*.conf'",
            "chmod -R 755 /var/www/app",
            "systemctl restart cloudflared",
            "systemctl status nginx",
            "pm2 reload app-web",
            "journalctl -u reboot-helper",
            "dd if=/dev/zero of=/dev/null count=1",
            "docker compose up -d && docker ps",
            "last reboot",
        ] {
            assert!(check_command_guard(cmd).is_ok(), "should allow: {cmd}");
        }
    }
}
