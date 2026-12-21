use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::modules::shell_quote;
use crate::ssh::pool::SshPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkReport {
    pub cpu_model: String,
    pub cpu_cores: u32,
    pub virtualization: String,
    pub aes_ni: bool,
    pub disk_write_mbps: f64,
    pub disk_read_mbps: f64,
    pub cpu_hash_ms: u64,
    pub ping_cloudflare_ms: Option<f64>,
    pub ping_google_ms: Option<f64>,
    pub public_ip: String,
    pub raw_summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticOutput {
    pub tool: String,
    pub target: String,
    pub ok: bool,
    pub duration_ms: u64,
    pub output: String,
}

pub fn validate_host_or_url(target: &str) -> AppResult<&str> {
    let t = target.trim();
    if t.is_empty() || t.len() > 256 {
        return Err(AppError::InvalidInput("Target host/URL is required.".into()));
    }
    if !t
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '/' | '_' | '?' | '=' | '&'))
    {
        return Err(AppError::InvalidInput(format!(
            "Unsafe characters in target: {t}"
        )));
    }
    Ok(t)
}

pub const BENCHMARK_CMD: &str = r#"echo "===CPU==="
(grep -m1 'model name' /proc/cpuinfo 2>/dev/null | cut -d: -f2 || lscpu 2>/dev/null | grep -m1 'Model name' | cut -d: -f2 || echo "Linux CPU")
echo "===CORES==="
nproc 2>/dev/null || echo 1
echo "===VIRT==="
systemd-detect-virt 2>/dev/null || echo "unknown"
echo "===AES==="
(grep -qm1 ' aes ' /proc/cpuinfo 2>/dev/null && echo "yes") || echo "no"
echo "===IP==="
(curl -4 -fsS --max-time 4 https://api.ipify.org 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || echo "N/A")
# api.ipify.org replies without a trailing newline; without this echo the next
# section marker is glued onto the IP line and DISK_W is lost.
echo
echo "===DISK_W==="
(dd if=/dev/zero of=/var/tmp/.np_bench_test bs=1M count=64 conv=fdatasync 2>&1 | tail -n1) || true
echo "===DISK_R==="
# iflag=direct bypasses the page cache (the file was just written, so a cached
# read measures RAM); fall back to a plain read where O_DIRECT is unsupported.
((dd if=/var/tmp/.np_bench_test of=/dev/null bs=1M iflag=direct 2>&1 || dd if=/var/tmp/.np_bench_test of=/dev/null bs=1M 2>&1) | tail -n1) || true
rm -f /var/tmp/.np_bench_test
echo "===CPU_HASH==="
T0=$(date +%s%3N 2>/dev/null || echo 0)
dd if=/dev/zero bs=1M count=128 2>/dev/null | sha256sum >/dev/null 2>&1
T1=$(date +%s%3N 2>/dev/null || echo 0)
echo "$((T1 - T0))"
echo "===PING_CF==="
(ping -c 3 -W 2 1.1.1.1 2>/dev/null | tail -n1) || echo "N/A"
echo "===PING_GG==="
(ping -c 3 -W 2 8.8.8.8 2>/dev/null | tail -n1) || echo "N/A""#;

pub async fn run_benchmark(pool: &SshPool, server_id: &str) -> AppResult<BenchmarkReport> {
    let out = pool.exec_command(server_id, BENCHMARK_CMD, 60).await?;
    Ok(parse_benchmark_output(&out.stdout))
}

pub async fn run_network_diagnostic(
    pool: &SshPool,
    server_id: &str,
    tool: &str, // "ping" | "dns" | "ssl" | "http"
    target: &str,
) -> AppResult<DiagnosticOutput> {
    let safe_target = validate_host_or_url(target)?;
    let start = std::time::Instant::now();

    let cmd = match tool {
        "ping" => format!("ping -c 4 -W 2 -- {} 2>&1", shell_quote(safe_target)),
        "dns" => format!(
            "(dig +noall +answer {} 2>&1 || nslookup {} 2>&1 || getent ahosts {} 2>&1)",
            shell_quote(safe_target),
            shell_quote(safe_target),
            shell_quote(safe_target)
        ),
        "ssl" => {
            let host = safe_target
                .trim_start_matches("https://")
                .trim_start_matches("http://")
                .split('/')
                .next()
                .unwrap_or(safe_target);
            let host_port = if host.contains(':') {
                host.to_string()
            } else {
                format!("{host}:443")
            };
            let sni = host.split(':').next().unwrap_or(host);
            format!(
                "echo | openssl s_client -servername {sni} -connect {hp} 2>/dev/null | openssl x509 -noout -subject -issuer -dates -fingerprint 2>&1",
                sni = shell_quote(sni),
                hp = shell_quote(&host_port)
            )
        }
        "http" => {
            let url = if safe_target.starts_with("http://") || safe_target.starts_with("https://") {
                safe_target.to_string()
            } else {
                format!("https://{safe_target}")
            };
            format!(
                "curl -sS -o /dev/null --max-time 12 -w 'HTTP Status: %{{http_code}}\\nRemote IP:   %{{remote_ip}}\\nDNS Lookup:  %{{time_namelookup}}s\\nTCP Connect: %{{time_connect}}s\\nTLS Handshake: %{{time_appconnect}}s\\nTTFB:        %{{time_starttransfer}}s\\nTotal Time:  %{{time_total}}s\\n' {} 2>&1",
                shell_quote(&url)
            )
        }
        other => return Err(AppError::InvalidInput(format!("Unsupported diagnostic tool: {other}"))),
    };

    let out = pool.exec_command(server_id, &cmd, 25).await?;
    let combined = format!(
        "{}{}",
        out.stdout,
        if out.stderr.is_empty() {
            String::new()
        } else {
            format!("\n{}", out.stderr)
        }
    );
    Ok(DiagnosticOutput {
        tool: tool.to_string(),
        target: safe_target.to_string(),
        ok: out.exit_code == 0,
        duration_ms: start.elapsed().as_millis() as u64,
        output: combined.trim().to_string(),
    })
}

pub fn parse_benchmark_output(raw: &str) -> BenchmarkReport {
    let mut secs: HashMap<String, String> = HashMap::new();
    let mut cur: Option<String> = None;
    let mut buf = String::new();
    // A command whose output lacks a trailing newline glues the next marker onto
    // its last line ("1.2.3.4===DISK_W==="): split such a marker onto its own line.
    let mut lines: Vec<&str> = Vec::new();
    for line in raw.lines() {
        let t = line.trim_end();
        match t.find("===") {
            Some(i) if i > 0 && t.ends_with("===") && t.len() - i > 6 => {
                lines.push(&t[..i]);
                lines.push(&t[i..]);
            }
            _ => lines.push(line),
        }
    }
    for line in lines {
        let t = line.trim();
        if t.starts_with("===") && t.ends_with("===") && t.len() > 6 {
            if let Some(k) = cur.take() {
                secs.insert(k, std::mem::take(&mut buf));
            }
            cur = Some(t.trim_matches('=').to_string());
        } else if cur.is_some() {
            buf.push_str(line);
            buf.push('\n');
        }
    }
    if let Some(k) = cur {
        secs.insert(k, buf);
    }

    let get = |k: &str| secs.get(k).map(|s| s.trim().to_string()).unwrap_or_default();

    let cpu_model = get("CPU");
    let cpu_cores = get("CORES").parse::<u32>().unwrap_or(1);
    let virtualization = get("VIRT");
    let aes_ni = get("AES").eq_ignore_ascii_case("yes");
    let public_ip = get("IP").split_whitespace().next().unwrap_or("").to_string();
    let disk_write_mbps = parse_dd_mbps(&get("DISK_W"));
    let disk_read_mbps = parse_dd_mbps(&get("DISK_R"));
    let cpu_hash_ms = get("CPU_HASH").parse::<u64>().unwrap_or(0);
    let ping_cloudflare_ms = parse_ping_avg_ms(&get("PING_CF"));
    let ping_google_ms = parse_ping_avg_ms(&get("PING_GG"));

    let raw_summary = format!(
        "CPU: {} ({} cores, AES-NI: {}, Virt: {})\nDisk Write: {:.1} MB/s | Disk Read: {:.1} MB/s\nSHA-256 (128MB): {} ms | Public IP: {}",
        cpu_model,
        cpu_cores,
        if aes_ni { "Yes" } else { "No" },
        virtualization,
        disk_write_mbps,
        disk_read_mbps,
        cpu_hash_ms,
        public_ip
    );

    BenchmarkReport {
        cpu_model,
        cpu_cores,
        virtualization,
        aes_ni,
        disk_write_mbps,
        disk_read_mbps,
        cpu_hash_ms,
        ping_cloudflare_ms,
        ping_google_ms,
        public_ip,
        raw_summary,
    }
}

fn parse_dd_mbps(line: &str) -> f64 {
    // e.g. "67108864 bytes (67 MB, 64 MiB) copied, 0.142 s, 472 MB/s" or "1.2 GB/s"
    let parts: Vec<&str> = line.split(',').collect();
    let Some(last) = parts.last() else { return 0.0 };
    let tokens: Vec<&str> = last.split_whitespace().collect();
    if tokens.len() < 2 {
        return 0.0;
    }
    let val = tokens[0].parse::<f64>().unwrap_or(0.0);
    let unit = tokens[1].to_lowercase();
    if unit.starts_with("gb/s") {
        (val * 1024.0 * 10.0).round() / 10.0
    } else if unit.starts_with("kb/s") {
        (val / 1024.0 * 10.0).round() / 10.0
    } else {
        (val * 10.0).round() / 10.0
    }
}

fn parse_ping_avg_ms(line: &str) -> Option<f64> {
    // e.g. "rtt min/avg/max/mdev = 1.420/1.812/2.310/0.312 ms"
    let after_eq = line.split('=').nth(1)?;
    let stats = after_eq.split_whitespace().next()?;
    let avg = stats.split('/').nth(1)?.parse::<f64>().ok()?;
    Some((avg * 100.0).round() / 100.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn benchmark_parses_marker_glued_to_ip_line() {
        // api.ipify.org prints no trailing newline, gluing the next marker on.
        let raw = "===CPU===\n QEMU Virtual CPU version 2.5+\n===CORES===\n5\n===VIRT===\nkvm\n===AES===\nyes\n\
===IP===\n203.0.113.7===DISK_W===\n67108864 bytes (67 MB, 64 MiB) copied, 0.222652 s, 301 MB/s\n\
===DISK_R===\n67108864 bytes (67 MB, 64 MiB) copied, 0.05 s, 1.2 GB/s\n===CPU_HASH===\n570\n\
===PING_CF===\nrtt min/avg/max/mdev = 30.1/32.47/35.0/1.0 ms\n===PING_GG===\nrtt min/avg/max/mdev = 27.0/28.31/30.0/1.0 ms\n";
        let r = parse_benchmark_output(raw);
        assert_eq!(r.public_ip, "203.0.113.7");
        assert_eq!(r.disk_write_mbps, 301.0);
        assert_eq!(r.disk_read_mbps, 1228.8);
        assert_eq!(r.cpu_cores, 5);
        assert_eq!(r.cpu_hash_ms, 570);
        assert_eq!(r.ping_google_ms, Some(28.31));
    }

    #[test]
    fn benchmark_script_ends_ip_section_with_newline() {
        let ip = BENCHMARK_CMD.find("api.ipify.org").unwrap();
        let disk = BENCHMARK_CMD.find("echo \"===DISK_W===\"").unwrap();
        assert!(BENCHMARK_CMD[ip..disk].contains("\necho\n"));
    }
}
