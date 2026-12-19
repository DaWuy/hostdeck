//! NodePilot Standalone Ultra-Lightweight Linux Telemetry Agent (< 5 MB RAM)
//!
//! Cross-compile for Linux VPS:
//!   cargo build --release --target x86_64-unknown-linux-musl --bin nodepilot-agent
//!
//! Binds strictly to 127.0.0.1:9199 (zero public internet exposure; queried via SSH tunnel).

use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::{SystemTime, UNIX_EPOCH};

fn read_metrics_json() -> String {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let uptime = fs::read_to_string("/proc/uptime")
        .ok()
        .and_then(|s| s.split_whitespace().next().and_then(|v| v.parse::<f64>().ok()))
        .unwrap_or(0.0);

    let load: Vec<f64> = fs::read_to_string("/proc/loadavg")
        .ok()
        .map(|s| {
            s.split_whitespace()
                .take(3)
                .filter_map(|v| v.parse::<f64>().ok())
                .collect()
        })
        .unwrap_or_else(|| vec![0.0, 0.0, 0.0]);

    let (mut mem_total_kb, mut mem_avail_kb) = (0u64, 0u64);
    if let Ok(meminfo) = fs::read_to_string("/proc/meminfo") {
        for line in meminfo.lines() {
            if let Some((k, rest)) = line.split_once(':') {
                let val = rest
                    .split_whitespace()
                    .next()
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(0);
                match k.trim() {
                    "MemTotal" => mem_total_kb = val,
                    "MemAvailable" => mem_avail_kb = val,
                    _ => {}
                }
            }
        }
    }

    format!(
        "{{\"ts\":{ts},\"uptimeSecs\":{uptime:.2},\"load\":[{:.2},{:.2},{:.2}],\"memTotalKb\":{mem_total_kb},\"memAvailKb\":{mem_avail_kb}}}",
        load.first().copied().unwrap_or(0.0),
        load.get(1).copied().unwrap_or(0.0),
        load.get(2).copied().unwrap_or(0.0),
    )
}

fn main() {
    let bind_addr = std::env::var("NODEPILOT_AGENT_ADDR").unwrap_or_else(|_| "127.0.0.1:9199".into());
    let listener = TcpListener::bind(&bind_addr).expect("Failed to bind nodepilot-agent listener");
    eprintln!("nodepilot-agent v0.1.0 listening on http://{bind_addr}");

    for stream in listener.incoming().flatten() {
        let mut s = stream;
        let mut buf = [0u8; 1024];
        let n = s.read(&mut buf).unwrap_or(0);
        let req = String::from_utf8_lossy(&buf[..n]);
        let path = req
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .unwrap_or("/");

        let (status, body) = match path {
            "/health" => (
                "200 OK",
                "{\"status\":\"ok\",\"agent\":\"nodepilot-agent\",\"version\":\"0.1.0\"}"
                    .to_string(),
            ),
            "/metrics" => ("200 OK", read_metrics_json()),
            _ => ("404 Not Found", "{\"error\":\"not_found\"}".to_string()),
        };

        let resp = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = s.write_all(resp.as_bytes());
        let _ = s.flush();
    }
}
