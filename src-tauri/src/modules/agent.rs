use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::ssh::pool::SshPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    pub installed: bool,
    pub running: bool,
    pub version: String,
    pub endpoint: String,
    pub mem_rss_kb: u64,
    pub live_sample_json: Option<String>,
}

pub const AGENT_CHECK_CMD: &str = r#"echo "===SVC==="
(systemctl is-active nodepilot-agent 2>/dev/null || echo "inactive") | head -n1
echo "===BIN==="
if [ -x /usr/local/bin/nodepilot-agent ]; then echo "yes"; else echo "no"; fi
echo "===RSS==="
(ps -o rss= -C nodepilot-agent 2>/dev/null | awk '{sum+=$1} END {print sum+0}') | head -n1
echo "===HEALTH==="
(curl -fsS --max-time 2 http://127.0.0.1:9199/health 2>/dev/null || echo "UNREACHABLE")
echo "===METRICS==="
(curl -fsS --max-time 2 http://127.0.0.1:9199/metrics 2>/dev/null || echo "")"#;

pub async fn get_agent_status(pool: &SshPool, server_id: &str) -> AppResult<AgentStatus> {
    let out = pool.exec_command(server_id, AGENT_CHECK_CMD, 12).await?;
    Ok(parse_agent_status(&out.stdout))
}

/// Installs the lightweight systemd wrapper + loopback telemetry agent on the VPS (Zero public exposure: binds 127.0.0.1:9199).
pub async fn install_lightweight_agent(pool: &SshPool, server_id: &str) -> AppResult<String> {
    let script = r#"cat <<'EOF' > /usr/local/bin/nodepilot-agent
#!/usr/bin/env python3
import http.server, json, os, time

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        if self.path == '/health':
            body = json.dumps({"status": "ok", "agent": "nodepilot-agent", "version": "0.1.0"}).encode()
        elif self.path == '/metrics':
            load = open('/proc/loadavg').read().split()[:3]
            uptime = float(open('/proc/uptime').read().split()[0])
            mem = {}
            for line in open('/proc/meminfo'):
                k, v = line.split(':', 1)
                mem[k.strip()] = int(v.strip().split()[0])
            body = json.dumps({
                "ts": int(time.time()),
                "uptimeSecs": uptime,
                "load": [float(x) for x in load],
                "memTotalKb": mem.get("MemTotal", 0),
                "memAvailKb": mem.get("MemAvailable", 0),
            }).encode()
        else:
            self.send_response(404); self.end_headers(); return
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(body)

if __name__ == '__main__':
    http.server.HTTPServer(('127.0.0.1', 9199), Handler).serve_forever()
EOF
chmod +x /usr/local/bin/nodepilot-agent
cat <<'EOF' > /etc/systemd/system/nodepilot-agent.service
[Unit]
Description=NodePilot Lightweight Loopback Telemetry Agent
After=network.target

[Service]
Type=simple
ExecStart=/usr/local/bin/nodepilot-agent
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload && systemctl enable --now nodepilot-agent 2>&1"#;

    let out = pool.exec_command(server_id, script, 25).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "Agent install failed: {}{}",
            out.stdout, out.stderr
        )));
    }
    Ok("Installed & started nodepilot-agent on 127.0.0.1:9199 (loopback-only).".into())
}

pub async fn uninstall_agent(pool: &SshPool, server_id: &str) -> AppResult<String> {
    let cmd = "systemctl disable --now nodepilot-agent 2>/dev/null || true; rm -f /etc/systemd/system/nodepilot-agent.service /usr/local/bin/nodepilot-agent && systemctl daemon-reload 2>&1";
    let _ = pool.exec_command(server_id, cmd, 15).await?;
    Ok("Uninstalled nodepilot-agent cleanly from VPS.".into())
}

pub fn parse_agent_status(raw: &str) -> AgentStatus {
    let mut svc = String::new();
    let mut bin_present = false;
    let mut rss = 0u64;
    let mut health = String::new();
    let mut metrics = String::new();
    let mut mode = 0;

    for line in raw.lines() {
        let t = line.trim();
        match t {
            "===SVC===" => { mode = 1; continue; }
            "===BIN===" => { mode = 2; continue; }
            "===RSS===" => { mode = 3; continue; }
            "===HEALTH===" => { mode = 4; continue; }
            "===METRICS===" => { mode = 5; continue; }
            _ => {}
        }
        match mode {
            1 if !t.is_empty() => svc = t.to_string(),
            2 if !t.is_empty() => bin_present = t == "yes",
            3 if !t.is_empty() => rss = t.parse().unwrap_or(0),
            4 => health.push_str(t),
            5 => metrics.push_str(t),
            _ => {}
        }
    }

    let running = svc == "active" || (!health.is_empty() && !health.contains("UNREACHABLE"));
    let version = serde_json::from_str::<serde_json::Value>(&health)
        .ok()
        .and_then(|v| v["version"].as_str().map(str::to_string))
        .unwrap_or_else(|| if running { "0.1.0".into() } else { String::new() });

    AgentStatus {
        installed: bin_present || running,
        running,
        version,
        endpoint: "http://127.0.0.1:9199".into(),
        mem_rss_kb: rss,
        live_sample_json: if metrics.trim().starts_with('{') {
            Some(metrics.trim().to_string())
        } else {
            None
        },
    }
}
