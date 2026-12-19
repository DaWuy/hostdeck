use chrono::Utc;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

use crate::models::{DiskPartition, NetInterfaceStat, ProcessItem, ServerMetrics};

pub const METRICS_BATCH_COMMAND: &str = r#"echo "===HOSTNAME==="; hostname 2>/dev/null || cat /etc/hostname 2>/dev/null
echo "===UNAME==="; uname -r; uname -m
echo "===OS==="; grep -E '^PRETTY_NAME=' /etc/os-release 2>/dev/null | head -n1
echo "===UPTIME==="; cat /proc/uptime 2>/dev/null
echo "===LOAD==="; cat /proc/loadavg 2>/dev/null
echo "===STAT==="; grep '^cpu' /proc/stat 2>/dev/null
echo "===MEM==="; cat /proc/meminfo 2>/dev/null
echo "===NET==="; cat /proc/net/dev 2>/dev/null
echo "===DF==="; df -B1 -P -x tmpfs -x devtmpfs -x squashfs 2>/dev/null || df -B1 -P 2>/dev/null
echo "===PS==="; ps -eo pid,ppid,user,pcpu,pmem,stat,comm --sort=-%cpu 2>/dev/null | head -n 26 || ps -eo pid,ppid,user,pcpu,pmem,stat,comm 2>/dev/null | head -n 26"#;

#[derive(Debug, Clone, Copy)]
struct CpuTimes {
    total: u64,
    idle: u64,
}

#[derive(Debug, Clone)]
struct PrevSample {
    at: Instant,
    cpu_total: Option<CpuTimes>,
    cpu_cores: Vec<CpuTimes>,
    net: HashMap<String, (u64, u64)>,
}

#[derive(Default)]
pub struct MonitorCache {
    samples: Mutex<HashMap<String, PrevSample>>,
}

impl MonitorCache {
    pub fn parse_and_update(&self, server_id: &str, raw_output: &str) -> ServerMetrics {
        let sections = split_sections(raw_output);
        let now_instant = Instant::now();
        let now_ts = Utc::now().timestamp();

        let hostname = sections
            .get("HOSTNAME")
            .and_then(|s| s.lines().next())
            .unwrap_or("linux-vps")
            .trim()
            .to_string();

        let uname_lines: Vec<&str> = sections
            .get("UNAME")
            .map(|s| s.lines().map(str::trim).filter(|l| !l.is_empty()).collect())
            .unwrap_or_default();
        let kernel = uname_lines.first().copied().unwrap_or("unknown").to_string();
        let arch = uname_lines.get(1).copied().unwrap_or("x86_64").to_string();

        let os_pretty = sections
            .get("OS")
            .and_then(|s| s.lines().next())
            .map(|line| {
                line.trim()
                    .trim_start_matches("PRETTY_NAME=")
                    .trim_matches('"')
                    .to_string()
            })
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Linux".to_string());

        let uptime_secs = sections
            .get("UPTIME")
            .and_then(|s| s.split_whitespace().next())
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or(0.0);

        let (load1, load5, load15) = parse_loadavg(sections.get("LOAD").map(String::as_str).unwrap_or(""));

        let (cur_total_cpu, cur_core_cpus) =
            parse_proc_stat(sections.get("STAT").map(String::as_str).unwrap_or(""));

        let mem = parse_meminfo(sections.get("MEM").map(String::as_str).unwrap_or(""));
        let raw_nets = parse_net_dev(sections.get("NET").map(String::as_str).unwrap_or(""));
        let disks = parse_df(sections.get("DF").map(String::as_str).unwrap_or(""));
        let processes = parse_ps(sections.get("PS").map(String::as_str).unwrap_or(""));

        let mut prev_map = self.samples.lock().unwrap_or_else(|e| e.into_inner());
        let prev = prev_map.get(server_id);

        let cpu_pct = match (prev.and_then(|p| p.cpu_total), cur_total_cpu) {
            (Some(p), Some(c)) => calc_cpu_pct(p, c),
            (None, Some(c)) => {
                if c.total > 0 {
                    ((c.total.saturating_sub(c.idle)) as f64 / c.total as f64 * 100.0).clamp(0.0, 100.0)
                } else {
                    0.0
                }
            }
            _ => 0.0,
        };

        let cpu_per_core: Vec<f64> = cur_core_cpus
            .iter()
            .enumerate()
            .map(|(idx, cur)| {
                if let Some(p_core) = prev.and_then(|p| p.cpu_cores.get(idx)) {
                    calc_cpu_pct(*p_core, *cur)
                } else if cur.total > 0 {
                    ((cur.total.saturating_sub(cur.idle)) as f64 / cur.total as f64 * 100.0)
                        .clamp(0.0, 100.0)
                } else {
                    0.0
                }
            })
            .collect();

        let elapsed = prev
            .map(|p| now_instant.duration_since(p.at).as_secs_f64().max(0.1))
            .unwrap_or(1.0);

        let mut total_rx_bps = 0.0;
        let mut total_tx_bps = 0.0;
        let mut net_interfaces = Vec::new();
        let mut cur_net_map = HashMap::new();

        for (iface, rx, tx) in raw_nets {
            cur_net_map.insert(iface.clone(), (rx, tx));
            let (rx_bps, tx_bps) = if let Some((prx, ptx)) = prev.and_then(|p| p.net.get(&iface)) {
                (
                    rx.saturating_sub(*prx) as f64 / elapsed,
                    tx.saturating_sub(*ptx) as f64 / elapsed,
                )
            } else {
                (0.0, 0.0)
            };
            if iface != "lo" {
                total_rx_bps += rx_bps;
                total_tx_bps += tx_bps;
            }
            net_interfaces.push(NetInterfaceStat {
                name: iface,
                rx_bytes: rx,
                tx_bytes: tx,
                rx_bps,
                tx_bps,
            });
        }

        let cpu_cores = cpu_per_core.len().max(1);

        prev_map.insert(
            server_id.to_string(),
            PrevSample {
                at: now_instant,
                cpu_total: cur_total_cpu,
                cpu_cores: cur_core_cpus,
                net: cur_net_map,
            },
        );

        ServerMetrics {
            server_id: server_id.to_string(),
            timestamp: now_ts,
            hostname,
            os_pretty,
            kernel,
            arch,
            uptime_secs,
            cpu_pct: round1(cpu_pct),
            cpu_per_core: cpu_per_core.into_iter().map(round1).collect(),
            cpu_cores,
            load1,
            load5,
            load15,
            mem_used_mb: round1(mem.used_mb),
            mem_total_mb: round1(mem.total_mb),
            mem_cached_mb: round1(mem.cached_mb),
            mem_available_mb: round1(mem.available_mb),
            swap_used_mb: round1(mem.swap_used_mb),
            swap_total_mb: round1(mem.swap_total_mb),
            disks,
            net_interfaces,
            total_rx_bps: round1(total_rx_bps),
            total_tx_bps: round1(total_tx_bps),
            processes,
        }
    }

    pub fn clear_server(&self, server_id: &str) {
        if let Ok(mut map) = self.samples.lock() {
            map.remove(server_id);
        }
    }
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn split_sections(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let mut current_key: Option<String> = None;
    let mut buf = String::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("===") && trimmed.ends_with("===") && trimmed.len() > 6 {
            if let Some(key) = current_key.take() {
                map.insert(key, buf.clone());
                buf.clear();
            }
            current_key = Some(trimmed.trim_matches('=').to_string());
        } else if current_key.is_some() {
            buf.push_str(line);
            buf.push('\n');
        }
    }
    if let Some(key) = current_key {
        map.insert(key, buf);
    }
    map
}

fn parse_loadavg(s: &str) -> (f64, f64, f64) {
    let parts: Vec<f64> = s
        .split_whitespace()
        .take(3)
        .filter_map(|p| p.parse::<f64>().ok())
        .collect();
    (
        parts.first().copied().unwrap_or(0.0),
        parts.get(1).copied().unwrap_or(0.0),
        parts.get(2).copied().unwrap_or(0.0),
    )
}

fn parse_proc_stat(s: &str) -> (Option<CpuTimes>, Vec<CpuTimes>) {
    let mut total = None;
    let mut cores = Vec::new();
    for line in s.lines() {
        let mut parts = line.split_whitespace();
        let Some(label) = parts.next() else { continue };
        if !label.starts_with("cpu") {
            continue;
        }
        let nums: Vec<u64> = parts.filter_map(|v| v.parse::<u64>().ok()).collect();
        if nums.len() < 4 {
            continue;
        }
        let idle = nums[3] + nums.get(4).copied().unwrap_or(0);
        let sum: u64 = nums.iter().sum();
        let ct = CpuTimes { total: sum, idle };
        if label == "cpu" {
            total = Some(ct);
        } else {
            cores.push(ct);
        }
    }
    (total, cores)
}

fn calc_cpu_pct(prev: CpuTimes, cur: CpuTimes) -> f64 {
    let dt = cur.total.saturating_sub(prev.total);
    let di = cur.idle.saturating_sub(prev.idle);
    if dt == 0 {
        return 0.0;
    }
    ((dt.saturating_sub(di)) as f64 / dt as f64 * 100.0).clamp(0.0, 100.0)
}

struct MemStats {
    total_mb: f64,
    used_mb: f64,
    cached_mb: f64,
    available_mb: f64,
    swap_total_mb: f64,
    swap_used_mb: f64,
}

fn parse_meminfo(s: &str) -> MemStats {
    let mut vals: HashMap<&str, u64> = HashMap::new();
    for line in s.lines() {
        if let Some((k, rest)) = line.split_once(':') {
            if let Some(num) = rest.split_whitespace().next().and_then(|v| v.parse::<u64>().ok()) {
                vals.insert(k.trim(), num);
            }
        }
    }
    let total_kb = vals.get("MemTotal").copied().unwrap_or(0);
    let free_kb = vals.get("MemFree").copied().unwrap_or(0);
    let buffers_kb = vals.get("Buffers").copied().unwrap_or(0);
    let cached_kb = vals.get("Cached").copied().unwrap_or(0)
        + vals.get("SReclaimable").copied().unwrap_or(0);
    let avail_kb = vals
        .get("MemAvailable")
        .copied()
        .unwrap_or_else(|| free_kb + buffers_kb + cached_kb);
    let used_kb = total_kb.saturating_sub(avail_kb);

    let swap_total_kb = vals.get("SwapTotal").copied().unwrap_or(0);
    let swap_free_kb = vals.get("SwapFree").copied().unwrap_or(0);
    let swap_used_kb = swap_total_kb.saturating_sub(swap_free_kb);

    MemStats {
        total_mb: total_kb as f64 / 1024.0,
        used_mb: used_kb as f64 / 1024.0,
        cached_mb: (cached_kb + buffers_kb) as f64 / 1024.0,
        available_mb: avail_kb as f64 / 1024.0,
        swap_total_mb: swap_total_kb as f64 / 1024.0,
        swap_used_mb: swap_used_kb as f64 / 1024.0,
    }
}

fn parse_net_dev(s: &str) -> Vec<(String, u64, u64)> {
    let mut out = Vec::new();
    for line in s.lines().skip(2) {
        let Some((iface, rest)) = line.split_once(':') else {
            continue;
        };
        let nums: Vec<u64> = rest
            .split_whitespace()
            .filter_map(|v| v.parse::<u64>().ok())
            .collect();
        if nums.len() >= 9 {
            out.push((iface.trim().to_string(), nums[0], nums[8]));
        }
    }
    out
}

fn parse_df(s: &str) -> Vec<DiskPartition> {
    let mut out = Vec::new();
    for line in s.lines().skip(1) {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 6 {
            continue;
        }
        let filesystem = parts[0].to_string();
        if filesystem.starts_with("tmpfs")
            || filesystem.starts_with("devtmpfs")
            || filesystem == "udev"
            || filesystem == "overlay"
        {
            continue;
        }
        let total_bytes = parts[1].parse::<u64>().unwrap_or(0);
        let used_bytes = parts[2].parse::<u64>().unwrap_or(0);
        let avail_bytes = parts[3].parse::<u64>().unwrap_or(0);
        let mount_point = parts[5..].join(" ");
        if total_bytes == 0 {
            continue;
        }
        let used_pct = round1((used_bytes as f64 / total_bytes as f64 * 100.0).clamp(0.0, 100.0));
        out.push(DiskPartition {
            filesystem,
            mount_point,
            used_bytes,
            total_bytes,
            avail_bytes,
            used_pct,
        });
    }
    out
}

fn parse_ps(s: &str) -> Vec<ProcessItem> {
    let mut out = Vec::new();
    for line in s.lines().skip(1) {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 7 {
            continue;
        }
        let Ok(pid) = parts[0].parse::<u32>() else {
            continue;
        };
        let ppid = parts[1].parse::<u32>().unwrap_or(0);
        let user = parts[2].to_string();
        let cpu_pct = parts[3].parse::<f64>().unwrap_or(0.0);
        let mem_pct = parts[4].parse::<f64>().unwrap_or(0.0);
        let state = parts[5].to_string();
        let command = parts[6..].join(" ");
        out.push(ProcessItem {
            pid,
            ppid,
            user,
            cpu_pct,
            mem_pct,
            state,
            command,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_linux_metrics_batch() {
        let sample = r#"===HOSTNAME===
prod-sg-01
===UNAME===
6.8.0-45-generic
x86_64
===OS===
PRETTY_NAME="Ubuntu 24.04.1 LTS"
===UPTIME===
123456.78 234567.89
===LOAD===
0.42 0.31 0.25 1/192 5432
===STAT===
cpu  1000 100 500 8400 100 0 0 0 0 0
cpu0 500 50 250 4200 50 0 0 0 0 0
cpu1 500 50 250 4200 50 0 0 0 0 0
===MEM===
MemTotal:        4096000 kB
MemFree:         1024000 kB
MemAvailable:    2048000 kB
Buffers:          102400 kB
Cached:           921600 kB
SwapTotal:       2048000 kB
SwapFree:        1536000 kB
===NET===
Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 1000 10 0 0 0 0 0 0 1000 10 0 0 0 0 0 0
  eth0: 500000 500 0 0 0 0 0 0 250000 250 0 0 0 0 0 0
===DF===
Filesystem     1-blocks        Used   Available Capacity Mounted on
/dev/vda1    85899345920 21474836480 64424509440      25% /
===PS===
  PID  PPID USER     %CPU %MEM STAT COMMAND
  912     1 root     12.4  4.1 Ssl  dockerd
 1204     1 www-data  3.2  1.5 S    nginx
"#;
        let cache = MonitorCache::default();
        let m = cache.parse_and_update("srv-1", sample);
        assert_eq!(m.hostname, "prod-sg-01");
        assert_eq!(m.os_pretty, "Ubuntu 24.04.1 LTS");
        assert_eq!(m.cpu_cores, 2);
        assert_eq!(m.mem_total_mb, 4000.0);
        assert_eq!(m.mem_used_mb, 2000.0);
        assert_eq!(m.disks.len(), 1);
        assert_eq!(m.disks[0].mount_point, "/");
        assert_eq!(m.processes.len(), 2);
        assert_eq!(m.processes[0].command, "dockerd");
    }
}
