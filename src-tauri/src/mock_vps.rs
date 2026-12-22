use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use rand::RngCore;
use russh::keys::ssh_key::private::{Ed25519Keypair, KeypairData};
use russh::keys::PrivateKey;
use russh::server::{self, Auth, ChannelOpenHandle, Msg, Server as _, Session};
use russh::{Channel, ChannelId, Pty};
use russh_sftp::protocol::{
    Attrs, Data, File, FileAttributes, FileMode, Handle, Name, OpenFlags, SftpHandle, SftpString,
    Status, StatusCode, Version,
};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex};

use crate::error::{AppError, AppResult};
use crate::models::DemoVpsStatus;

#[derive(Clone)]
struct VfsNode {
    is_dir: bool,
    mode: u32,
    content: Vec<u8>,
    mtime: u32,
}

#[derive(Clone)]
struct MockService {
    unit: String,
    active: String,
    sub: String,
    enabled: String,
    description: String,
}

#[derive(Clone)]
struct MockUfwRule {
    to: String,
    action: String,
    from: String,
    comment: String,
}

#[derive(Clone)]
struct MockContainer {
    id: String,
    name: String,
    image: String,
    state: String,
    status: String,
    ports: String,
    cpu: String,
    mem: String,
}

#[derive(Clone)]
struct MockCert {
    name: String,
    domains: Vec<String>,
    expiry: String,
    days_left: i32,
}

#[derive(Clone)]
struct MockSysState {
    hostname: String,
    timezone: String,
    swap_total_mb: u64,
    swap_used_mb: u64,
    swap_files: Vec<String>,
    services: Vec<MockService>,
    ufw_active: bool,
    ufw_rules: Vec<MockUfwRule>,
    f2b_banned: BTreeMap<String, Vec<String>>,
    crontab: String,
    upgradable_pkgs: Vec<(String, String, String, bool)>,
    containers: Vec<MockContainer>,
    images: Vec<(String, String, String, String, String)>,
    stacks: Vec<(String, String, String)>,
    nginx_enabled: HashSet<String>,
    ssl_certs: Vec<MockCert>,
    agent_installed: bool,
}

#[derive(Clone)]
struct MockVpsState {
    started_at: Instant,
    vfs: Arc<StdMutex<BTreeMap<String, VfsNode>>>,
    cpu_ticks: Arc<StdMutex<[u64; 4]>>,
    net_bytes: Arc<StdMutex<(u64, u64)>>,
    sys: Arc<StdMutex<MockSysState>>,
}

impl MockVpsState {
    fn new() -> Self {
        let now = Utc::now().timestamp() as u32;
        let mut map = BTreeMap::new();

        let dirs = [
            "/",
            "/etc",
            "/etc/nginx",
            "/etc/nginx/sites-available",
            "/etc/nginx/sites-enabled",
            "/etc/ssh",
            "/opt",
            "/opt/nodepilot-demo",
            "/opt/stacks",
            "/var",
            "/var/backups",
            "/var/backups/nodepilot",
            "/var/log",
            "/var/log/nginx",
            "/root",
            "/home",
            "/tmp",
        ];
        for d in dirs {
            map.insert(
                d.to_string(),
                VfsNode {
                    is_dir: true,
                    mode: 0o755,
                    content: Vec::new(),
                    mtime: now,
                },
            );
        }

        let files: &[(&str, u32, &str)] = &[
            (
                "/etc/nginx/nginx.conf",
                0o644,
                "user www-data;\nworker_processes auto;\npid /run/nginx.pid;\n\nevents {\n    worker_connections 2048;\n    multi_accept on;\n}\n\nhttp {\n    sendfile on;\n    tcp_nopush on;\n    keepalive_timeout 65;\n    gzip on;\n    gzip_types text/plain application/json text/css application/javascript;\n\n    include /etc/nginx/sites-available/*.conf;\n}\n",
            ),
            (
                "/etc/nginx/sites-available/api.conf",
                0o644,
                "server {\n    listen 80;\n    server_name api.demo.nodepilot.local;\n\n    location / {\n        proxy_pass http://127.0.0.1:8080;\n        proxy_http_version 1.1;\n        proxy_set_header Upgrade $http_upgrade;\n        proxy_set_header Connection \"upgrade\";\n        proxy_set_header Host $host;\n        proxy_set_header X-Real-IP $remote_addr;\n    }\n}\n",
            ),
            (
                "/etc/ssh/sshd_config",
                0o600,
                "# OpenSSH Server Configuration (Demo VPS)\nPort 22\nProtocol 2\nPermitRootLogin prohibit-password\nPubkeyAuthentication yes\nPasswordAuthentication no\nX11Forwarding no\nClientAliveInterval 60\nClientAliveCountMax 3\nSubsystem sftp /usr/lib/openssh/sftp-server\n",
            ),
            (
                "/opt/nodepilot-demo/docker-compose.yml",
                0o644,
                "services:\n  api:\n    image: ghcr.io/nodepilot/demo-api:latest\n    restart: unless-stopped\n    ports:\n      - \"127.0.0.1:8080:8080\"\n    env_file: .env\n\n  postgres:\n    image: postgres:16-alpine\n    restart: unless-stopped\n    volumes:\n      - pgdata:/var/lib/postgresql/data\n    environment:\n      POSTGRES_DB: app\n      POSTGRES_USER: app\n\n  redis:\n    image: redis:7-alpine\n    restart: unless-stopped\n\nvolumes:\n  pgdata:\n",
            ),
            (
                "/opt/nodepilot-demo/.env",
                0o600,
                "NODE_ENV=production\nPORT=8080\nDATABASE_URL=postgres://app:changeme@postgres:5432/app\nREDIS_URL=redis://redis:6379\nLOG_LEVEL=info\n",
            ),
            (
                "/var/log/syslog",
                0o640,
                "2026-12-19T11:01:12Z demo-ubuntu-sg01 systemd[1]: Started OpenBSD Secure Shell server.\n2026-12-19T11:04:40Z demo-ubuntu-sg01 nginx[1204]: worker processes started successfully\n2026-12-19T11:12:08Z demo-ubuntu-sg01 dockerd[912]: Container demo-api healthy (latency 4ms)\n2026-12-19T11:20:51Z demo-ubuntu-sg01 kernel: [148201.44] UFW BLOCK IN=eth0 SRC=185.220.101.14 DPT=23 PROTO=TCP\n",
            ),
            (
                "/var/log/nginx/access.log",
                0o640,
                "10.0.0.12 - - [19/Dec/2026:11:22:01 +0000] \"GET /health HTTP/1.1\" 200 19 \"-\" \"NodePilot-Probe/0.1\"\n10.0.0.12 - - [19/Dec/2026:11:22:31 +0000] \"GET /api/v1/nodes HTTP/1.1\" 200 1842 \"-\" \"Mozilla/5.0\"\n",
            ),
            (
                "/root/README.md",
                0o644,
                "# NodePilot Local Demo VPS\n\nThis is a built-in simulated Ubuntu 24.04.2 LTS server speaking real SSH-2.0 and SFTP v3 over localhost.\n\nTry editing `/etc/nginx/nginx.conf` in the Monaco Editor to test Config Time-Machine snapshots and rollback!\n",
            ),
        ];

        for (path, mode, body) in files {
            map.insert(
                (*path).to_string(),
                VfsNode {
                    is_dir: false,
                    mode: *mode,
                    content: body.as_bytes().to_vec(),
                    mtime: now,
                },
            );
        }

        let mut f2b_banned = BTreeMap::new();
        f2b_banned.insert(
            "sshd".to_string(),
            vec!["185.220.101.14".into(), "45.155.205.88".into()],
        );
        f2b_banned.insert("nginx-http-auth".to_string(), vec!["91.240.118.172".into()]);

        let sys = MockSysState {
            hostname: "demo-ubuntu-sg01".into(),
            timezone: "Asia/Ho_Chi_Minh".into(),
            swap_total_mb: 2048,
            swap_used_mb: 184,
            swap_files: vec!["/swapfile 2G 184M".into()],
            services: vec![
                MockService { unit: "ssh.service".into(), active: "active".into(), sub: "running".into(), enabled: "enabled".into(), description: "OpenBSD Secure Shell server".into() },
                MockService { unit: "nginx.service".into(), active: "active".into(), sub: "running".into(), enabled: "enabled".into(), description: "A high performance web server and reverse proxy".into() },
                MockService { unit: "docker.service".into(), active: "active".into(), sub: "running".into(), enabled: "enabled".into(), description: "Docker Application Container Engine".into() },
                MockService { unit: "postgresql.service".into(), active: "active".into(), sub: "running".into(), enabled: "enabled".into(), description: "PostgreSQL RDBMS".into() },
                MockService { unit: "redis-server.service".into(), active: "active".into(), sub: "running".into(), enabled: "enabled".into(), description: "Advanced key-value store".into() },
                MockService { unit: "fail2ban.service".into(), active: "active".into(), sub: "running".into(), enabled: "enabled".into(), description: "Fail2Ban Intrusion Prevention Service".into() },
                MockService { unit: "ufw.service".into(), active: "active".into(), sub: "exited".into(), enabled: "enabled".into(), description: "Uncomplicated firewall".into() },
                MockService { unit: "unattended-upgrades.service".into(), active: "active".into(), sub: "running".into(), enabled: "enabled".into(), description: "Unattended Upgrades Shutdown".into() },
                MockService { unit: "demo-worker.service".into(), active: "failed".into(), sub: "failed".into(), enabled: "enabled".into(), description: "Demo Background Queue Worker (simulated crash)".into() },
                MockService { unit: "certbot.service".into(), active: "inactive".into(), sub: "dead".into(), enabled: "static".into(), description: "Certbot SSL Renewal".into() },
            ],
            ufw_active: true,
            ufw_rules: vec![
                MockUfwRule { to: "22/tcp".into(), action: "LIMIT IN".into(), from: "Anywhere".into(), comment: "SSH rate limit".into() },
                MockUfwRule { to: "80/tcp".into(), action: "ALLOW IN".into(), from: "Anywhere".into(), comment: "HTTP".into() },
                MockUfwRule { to: "443/tcp".into(), action: "ALLOW IN".into(), from: "Anywhere".into(), comment: "HTTPS".into() },
            ],
            f2b_banned,
            crontab: "# Managed by NodePilot\n# np: Nightly PostgreSQL backup\n0 2 * * * /usr/local/bin/pg-backup.sh >> /var/log/pg-backup.log 2>&1\n# np: Renew Let's Encrypt certificates\n30 3 * * 1 certbot renew --quiet\n# np: Prune old Docker build cache\n#disabled# 0 4 * * 0 docker system prune -f\n".into(),
            upgradable_pkgs: vec![
                ("openssl".into(), "3.0.13-0ubuntu3.1".into(), "3.0.13-0ubuntu3.4".into(), true),
                ("openssh-server".into(), "1:9.6p1-3ubuntu13.4".into(), "1:9.6p1-3ubuntu13.6".into(), true),
                ("nginx".into(), "1.24.0-2ubuntu7.1".into(), "1.24.0-2ubuntu7.2".into(), false),
                ("curl".into(), "8.5.0-2ubuntu10.3".into(), "8.5.0-2ubuntu10.5".into(), true),
                ("ca-certificates".into(), "20240203".into(), "20241201".into(), false),
            ],
            containers: vec![
                MockContainer {
                    id: "c9a12f48e10b".into(),
                    name: "demo-api".into(),
                    image: "ghcr.io/nodepilot/demo-api:latest".into(),
                    state: "running".into(),
                    status: "Up 5 days (healthy)".into(),
                    ports: "127.0.0.1:8080->8080/tcp".into(),
                    cpu: "2.40%".into(),
                    mem: "184MiB / 7.8GiB".into(),
                },
                MockContainer {
                    id: "a4b8821d9e03".into(),
                    name: "demo-postgres".into(),
                    image: "postgres:16-alpine".into(),
                    state: "running".into(),
                    status: "Up 5 days (healthy)".into(),
                    ports: "127.0.0.1:5432->5432/tcp".into(),
                    cpu: "3.15%".into(),
                    mem: "412MiB / 7.8GiB".into(),
                },
                MockContainer {
                    id: "f12d8c77a321".into(),
                    name: "demo-redis".into(),
                    image: "redis:7-alpine".into(),
                    state: "running".into(),
                    status: "Up 5 days".into(),
                    ports: "127.0.0.1:6379->6379/tcp".into(),
                    cpu: "0.85%".into(),
                    mem: "48MiB / 7.8GiB".into(),
                },
                MockContainer {
                    id: "e77109c3b812".into(),
                    name: "demo-worker-old".into(),
                    image: "ghcr.io/nodepilot/worker:1.4".into(),
                    state: "exited".into(),
                    status: "Exited (0) 2 days ago".into(),
                    ports: String::new(),
                    cpu: "0.00%".into(),
                    mem: "0B / 0B".into(),
                },
            ],
            images: vec![
                ("sha256:9f82a1".into(), "ghcr.io/nodepilot/demo-api".into(), "latest".into(), "142MB".into(), "5 days ago".into()),
                ("sha256:4c12b9".into(), "postgres".into(), "16-alpine".into(), "245MB".into(), "2 weeks ago".into()),
                ("sha256:1b77d2".into(), "redis".into(), "7-alpine".into(), "41MB".into(), "3 weeks ago".into()),
            ],
            stacks: vec![(
                "nodepilot-demo".into(),
                "running(3)".into(),
                "/opt/nodepilot-demo/docker-compose.yml".into(),
            )],
            nginx_enabled: HashSet::from(["api.conf".to_string()]),
            ssl_certs: vec![MockCert {
                name: "api.demo.nodepilot.local".into(),
                domains: vec!["api.demo.nodepilot.local".into()],
                expiry: "2027-02-18 10:00:00+00:00".into(),
                days_left: 61,
            }],
            agent_installed: false,
        };

        Self {
            started_at: Instant::now(),
            vfs: Arc::new(StdMutex::new(map)),
            cpu_ticks: Arc::new(StdMutex::new([12000, 11000, 9500, 10200])),
            net_bytes: Arc::new(StdMutex::new((1_420_000_000, 890_000_000))),
            sys: Arc::new(StdMutex::new(sys)),
        }
    }

    fn normalize_path(path: &str) -> String {
        let mut parts: Vec<&str> = Vec::new();
        for seg in path.split('/') {
            match seg {
                "" | "." => {}
                ".." => {
                    parts.pop();
                }
                s => parts.push(s),
            }
        }
        if parts.is_empty() {
            "/".to_string()
        } else {
            format!("/{}", parts.join("/"))
        }
    }

    fn generate_metrics_output(&self) -> String {
        let elapsed = self.started_at.elapsed().as_secs_f64();
        let uptime = 432_810.0 + elapsed;
        let phase = (elapsed * 0.45).sin();
        let phase2 = (elapsed * 0.8).cos();

        let mut ticks = self.cpu_ticks.lock().unwrap_or_else(|e| e.into_inner());
        let mut core_lines = String::new();
        let mut sum_user = 0u64;
        let mut sum_sys = 0u64;
        let mut sum_idle = 0u64;
        for (i, t) in ticks.iter_mut().enumerate() {
            let busy_delta = (18.0 + 16.0 * (elapsed * 0.5 + i as f64 * 1.1).sin().abs()) as u64;
            let sys_delta = 5 + (i as u64 % 3);
            let idle_delta = 100u64.saturating_sub(busy_delta + sys_delta);
            *t += busy_delta + sys_delta + idle_delta;
            let user_v = (*t * (busy_delta + 15)) / 100;
            let sys_v = (*t * (sys_delta + 5)) / 100;
            let idle_v = t.saturating_sub(user_v + sys_v);
            sum_user += user_v;
            sum_sys += sys_v;
            sum_idle += idle_v;
            core_lines.push_str(&format!("cpu{i} {user_v} 120 {sys_v} {idle_v} 45 0 12 0 0 0\n"));
        }

        let mut net = self.net_bytes.lock().unwrap_or_else(|e| e.into_inner());
        net.0 += (48_000.0 + 36_000.0 * phase.abs()) as u64;
        net.1 += (24_000.0 + 21_000.0 * phase2.abs()) as u64;
        let (rx, tx) = *net;

        let mem_avail_kb = (4_210_000.0 + 180_000.0 * phase) as u64;
        let load1 = (0.48 + 0.35 * phase.abs()).clamp(0.05, 4.0);
        let load5 = (0.42 + 0.20 * phase2.abs()).clamp(0.05, 4.0);
        let load15 = 0.36;

        let docker_cpu = 6.2 + 4.5 * phase.abs();
        let pg_cpu = 4.1 + 3.2 * phase2.abs();
        let nginx_cpu = 1.9 + 1.4 * (phase + phase2).abs();

        format!(
            "===HOSTNAME===\ndemo-ubuntu-sg01\n\
===UNAME===\n6.8.0-49-generic\nx86_64\n\
===OS===\nPRETTY_NAME=\"Ubuntu 24.04.2 LTS (NodePilot Demo)\"\n\
===UPTIME===\n{uptime:.2} {:.2}\n\
===LOAD===\n{load1:.2} {load5:.2} {load15:.2} 2/248 6142\n\
===STAT===\ncpu  {sum_user} 480 {sum_sys} {sum_idle} 180 0 48 0 0 0\n{core_lines}\
===MEM===\nMemTotal:        8192000 kB\nMemFree:         1420000 kB\nMemAvailable:    {mem_avail_kb} kB\nBuffers:          245000 kB\nCached:          2545000 kB\nSReclaimable:     180000 kB\nSwapTotal:       2097152 kB\nSwapFree:        1910000 kB\n\
===NET===\nInter-|   Receive |  Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\n    lo: 18420000 42100 0 0 0 0 0 0 18420000 42100 0 0 0 0 0 0\n  eth0: {rx} 982104 0 0 0 0 0 0 {tx} 741902 0 0 0 0 0 0\n  wg0: 84210000 61200 0 0 0 0 0 0 51900000 48100 0 0 0 0 0 0\n\
===DF===\nFilesystem     1-blocks        Used   Available Capacity Mounted on\n/dev/vda1    85899345920 29412802560 56486543360      35% /\n/dev/vdb1   214748364800 71403831296 143344533504      34% /var/lib/docker\n\
===PS===\n  PID  PPID USER     %CPU %MEM STAT COMMAND\n  912     1 root     {docker_cpu:.1}  5.4 Ssl  dockerd\n 1482   912 postgres {pg_cpu:.1} 12.8 Ss   postgres\n 1204     1 www-data {nginx_cpu:.1}  1.6 S    nginx\n 1690   912 node      2.4  6.1 Ssl  node\n  814     1 redis     1.1  2.3 Ssl  redis-server\n  540     1 root      0.4  0.8 Ss   sshd\n  412     1 root      0.3  1.1 Ss   systemd-journald\n 2104     1 root      0.1  0.4 S    fail2ban-server\n",
            uptime * 3.1
        )
    }

    fn render_ufw_blocks(&self) -> String {
        let sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
        let mut out = String::from("===UFW===\n");
        if sys.ufw_active {
            out.push_str("Status: active\nLogging: on (low)\nDefault: deny (incoming), allow (outgoing), disabled (routed)\n");
        } else {
            out.push_str("Status: inactive\n");
        }
        out.push_str("===UFW_NUM===\n");
        if sys.ufw_active {
            out.push_str("Status: active\n\n     To                         Action      From\n     --                         ------      ----\n");
            for (idx, r) in sys.ufw_rules.iter().enumerate() {
                let cmt = if r.comment.is_empty() {
                    String::new()
                } else {
                    format!(" # {}", r.comment)
                };
                out.push_str(&format!(
                    "[ {:>2}] {:<26} {:<11} {}{}\n",
                    idx + 1,
                    r.to,
                    r.action,
                    r.from,
                    cmt
                ));
            }
        }
        out
    }

    fn render_ports_block(&self) -> String {
        "tcp   LISTEN 0      128    0.0.0.0:22          0.0.0.0:*         users:((\"sshd\",pid=540,fd=3))\n\
tcp   LISTEN 0      511    0.0.0.0:80          0.0.0.0:*         users:((\"nginx\",pid=1204,fd=6))\n\
tcp   LISTEN 0      511    0.0.0.0:443         0.0.0.0:*         users:((\"nginx\",pid=1204,fd=7))\n\
tcp   LISTEN 0      128    0.0.0.0:9090        0.0.0.0:*         users:((\"prometheus\",pid=1920,fd=8))\n\
tcp   LISTEN 0      128    127.0.0.1:8080      0.0.0.0:*         users:((\"node\",pid=1690,fd=19))\n\
tcp   LISTEN 0      128    127.0.0.1:5432      0.0.0.0:*         users:((\"postgres\",pid=1482,fd=5))\n\
tcp   LISTEN 0      511    127.0.0.1:6379      0.0.0.0:*         users:((\"redis-server\",pid=814,fd=6))\n\
udp   UNCONN 0      0      0.0.0.0:51820       0.0.0.0:*         users:((\"wireguard\",pid=310,fd=4))\n".to_string()
    }

    fn execute_shell_cmd(&self, cmd: &str, cwd: &mut String) -> (String, u32) {
        let trimmed = cmd.trim();
        if trimmed.is_empty() {
            return (String::new(), 0);
        }
        if trimmed.contains("===HOSTNAME===") && trimmed.contains("===STAT===") {
            return (self.generate_metrics_output(), 0);
        }
        if trimmed.contains("PRETTY_NAME") && trimmed.contains("/etc/os-release") {
            return ("Ubuntu 24.04.2 LTS (NodePilot Demo)\n".into(), 0);
        }

        // --- Phase 4 Probes & Actions ---
        if trimmed.contains("===CPU===") && trimmed.contains("===DISK_W===") {
            return (
                "===CPU===\nAMD EPYC 7763 64-Core Processor (Virtual)\n===CORES===\n4\n===VIRT===\nkvm\n===AES===\nyes\n===IP===\n203.0.113.42\n===DISK_W===\n67108864 bytes (67 MB, 64 MiB) copied, 0.086 s, 780 MB/s\n===DISK_R===\n67108864 bytes (67 MB, 64 MiB) copied, 0.031 s, 2.1 GB/s\n===CPU_HASH===\n194\n===PING_CF===\nrtt min/avg/max/mdev = 1.120/1.480/1.890/0.240 ms\n===PING_GG===\nrtt min/avg/max/mdev = 1.650/2.140/2.720/0.310 ms\n".into(),
                0,
            );
        }

        if trimmed.contains("=== FAILED SERVICES ===") && trimmed.contains("RECENT ERRORS") {
            return (
                "=== FAILED SERVICES ===\ndemo-worker.service loaded failed failed Demo Background Queue Worker\n=== RECENT ERRORS (journalctl -p err) ===\n2026-12-19T18:22:19+0700 demo-ubuntu-sg01 nginx[1205]: [error] upstream timed out (110: Connection timed out) while reading response header from 127.0.0.1:8080\n2026-12-19T18:19:55+0700 demo-ubuntu-sg01 demo-worker[3011]: FATAL: Redis connection refused at 127.0.0.1:6379 (exit code 1)\n".into(),
                0,
            );
        }

        if trimmed.contains("===SVC===") && trimmed.contains("nodepilot-agent") {
            let sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            if sys.agent_installed {
                return (
                    format!(
                        "===SVC===\nactive\n===BIN===\nyes\n===RSS===\n3840\n===HEALTH===\n{{\"status\":\"ok\",\"agent\":\"nodepilot-agent\",\"version\":\"0.1.0\"}}\n===METRICS===\n{{\"ts\":{},\"uptimeSecs\":432910.4,\"load\":[0.54,0.43,0.36],\"memTotalKb\":8192000,\"memAvailKb\":4218000}}\n",
                        Utc::now().timestamp()
                    ),
                    0,
                );
            }
            return (
                "===SVC===\ninactive\n===BIN===\nno\n===RSS===\n0\n===HEALTH===\nUNREACHABLE\n===METRICS===\n".into(),
                0,
            );
        }

        if trimmed.contains("/etc/systemd/system/nodepilot-agent.service") {
            let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            if trimmed.contains("disable --now nodepilot-agent") {
                sys.agent_installed = false;
                return ("Removed nodepilot-agent.\n".into(), 0);
            } else {
                sys.agent_installed = true;
                return ("Created symlink /etc/systemd/system/multi-user.target.wants/nodepilot-agent.service.\n".into(), 0);
            }
        }

        // Network Diagnostics (ping, dig/nslookup, openssl s_client, curl timing)
        if trimmed.starts_with("ping -c ") {
            let target = trimmed.split(" -- '").nth(1).and_then(|s| s.split('\'').next()).unwrap_or("1.1.1.1");
            return (
                format!(
                    "PING {target} ({target}) 56(84) bytes of data.\n64 bytes from {target}: icmp_seq=1 ttl=57 time=1.42 ms\n64 bytes from {target}: icmp_seq=2 ttl=57 time=1.51 ms\n64 bytes from {target}: icmp_seq=3 ttl=57 time=1.39 ms\n64 bytes from {target}: icmp_seq=4 ttl=57 time=1.48 ms\n--- {target} ping statistics ---\n4 packets transmitted, 4 received, 0% packet loss\nrtt min/avg/max/mdev = 1.390/1.450/1.510/0.047 ms\n"
                ),
                0,
            );
        }
        if trimmed.starts_with("(dig +noall") {
            let target = trimmed.split("answer '").nth(1).and_then(|s| s.split('\'').next()).unwrap_or("example.com");
            return (
                format!("{target}.\t\t300\tIN\tA\t93.184.216.34\n{target}.\t\t300\tIN\tAAAA\t2606:2800:220:1:248:1893:25c8:1946\n"),
                0,
            );
        }
        if trimmed.contains("openssl s_client") {
            let host = trimmed.split("-servername '").nth(1).and_then(|s| s.split('\'').next()).unwrap_or("example.com");
            return (
                format!(
                    "subject=CN = {host}\nissuer=C = US, O = Let's Encrypt, CN = R11\nnotBefore=Dec  1 00:00:00 2026 GMT\nnotAfter=Mar  1 23:59:59 2027 GMT\nsha256 Fingerprint=AA:BB:CC:11:22:33:44:55:66:77:88:99:00:FE:DC:BA\n"
                ),
                0,
            );
        }
        if trimmed.starts_with("curl -sS -o /dev/null") {
            return (
                "HTTP Status: 200\nRemote IP:   93.184.216.34\nDNS Lookup:  0.008s\nTCP Connect: 0.014s\nTLS Handshake: 0.039s\nTTFB:        0.062s\nTotal Time:  0.068s\n".into(),
                0,
            );
        }

        // --- Phase 3 Batched Probes & Actions ---
        if trimmed.contains("DOCKER_NOT_INSTALLED") && trimmed.contains("===CONTAINERS===") {
            let sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            let mut out = String::from("===VER===\n27.3.1\n===COMPOSE_VER===\n2.30.3\n===CONTAINERS===\n");
            for c in &sys.containers {
                out.push_str(&format!(
                    "{}|{}|{}|{}|{}|{}\n",
                    c.id, c.name, c.image, c.state, c.status, c.ports
                ));
            }
            out.push_str("===STATS===\n");
            for c in &sys.containers {
                if c.state == "running" {
                    out.push_str(&format!("{}|{}|{}\n", c.name, c.cpu, c.mem));
                }
            }
            out.push_str("===IMAGES===\n");
            for (id, repo, tag, size, created) in &sys.images {
                out.push_str(&format!("{id}|{repo}|{tag}|{size}|{created}\n"));
            }
            out.push_str("===VOLUMES===\nnodepilot-demo_pgdata|local|/var/lib/docker/volumes/nodepilot-demo_pgdata/_data\nredis_cache|local|/var/lib/docker/volumes/redis_cache/_data\n");
            out.push_str("===NETWORKS===\n9a2b1c3d4e5f|bridge|bridge|local\n7f8e9d0c1b2a|nodepilot-demo_default|bridge|local\n");
            out.push_str("===STACKS===\n");
            for (name, status, cfg) in &sys.stacks {
                out.push_str(&format!("{name}|{status}|{cfg}\n"));
            }
            return (out, 0);
        }

        if trimmed.contains("===NGINX_VER===") && trimmed.contains("===SITES===") {
            let sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            let vfs = self.vfs.lock().unwrap_or_else(|e| e.into_inner());
            let mut out = String::from("===NGINX_VER===\nnginx version: nginx/1.24.0 (Ubuntu)\n===NGINX_ACTIVE===\nactive\n===CERTBOT===\nyes\n===ENABLED===\n");
            for e in &sys.nginx_enabled {
                out.push_str(e);
                out.push('\n');
            }
            out.push_str("===SITES===\n");
            for (path, node) in vfs.iter() {
                if !node.is_dir && path.starts_with("/etc/nginx/sites-available/") {
                    let fname = path.trim_start_matches("/etc/nginx/sites-available/");
                    out.push_str(&format!("---SITE:{fname}---\n"));
                    out.push_str(&String::from_utf8_lossy(&node.content));
                    if !out.ends_with('\n') {
                        out.push('\n');
                    }
                }
            }
            out.push_str("===CERTS===\nFound the following certs:\n");
            for c in &sys.ssl_certs {
                out.push_str(&format!(
                    "  Certificate Name: {}\n    Domains: {}\n    Expiry Date: {} (VALID: {} days)\n    Certificate Path: /etc/letsencrypt/live/{}/fullchain.pem\n",
                    c.name,
                    c.domains.join(" "),
                    c.expiry,
                    c.days_left,
                    c.name
                ));
            }
            return (out, 0);
        }

        // Compose stack deploy
        if trimmed.contains("docker-compose.yml") && trimmed.contains("docker compose -p ") {
            let stack_name = trimmed
                .split("docker compose -p '")
                .nth(1)
                .and_then(|s| s.split('\'').next())
                .unwrap_or("custom-stack")
                .to_string();
            let dir = trimmed
                .split("mkdir -p '")
                .nth(1)
                .and_then(|s| s.split('\'').next())
                .unwrap_or("/opt/stacks/custom")
                .to_string();
            let cfg_path = format!("{dir}/docker-compose.yml");
            {
                let mut vfs = self.vfs.lock().unwrap_or_else(|e| e.into_inner());
                let now = Utc::now().timestamp() as u32;
                vfs.insert(dir.clone(), VfsNode { is_dir: true, mode: 0o755, content: Vec::new(), mtime: now });
                if let Some(yaml_part) = trimmed.split("printf '%s' '").nth(1) {
                    if let Some(yaml_body) = yaml_part.split("' > ").next() {
                        vfs.insert(
                            cfg_path.clone(),
                            VfsNode {
                                is_dir: false,
                                mode: 0o644,
                                content: yaml_body.replace("'\"'\"'", "'").into_bytes(),
                                mtime: now,
                            },
                        );
                    }
                }
            }
            let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            if !sys.stacks.iter().any(|(n, _, _)| n == &stack_name) {
                sys.stacks.push((stack_name.clone(), "running(1)".into(), cfg_path));
                sys.containers.push(MockContainer {
                    id: format!("st{:010x}", Utc::now().timestamp() as u64 & 0xFFFFFFFFFF),
                    name: format!("{stack_name}-app-1"),
                    image: format!("{stack_name}:latest"),
                    state: "running".into(),
                    status: "Up 2 seconds".into(),
                    ports: String::new(),
                    cpu: "0.60%".into(),
                    mem: "64MiB / 7.8GiB".into(),
                });
            }
            return (format!("[+] Running 1/1\n ✔ Container {stack_name}-app-1  Started\n"), 0);
        }

        // Compose stack up/down/restart
        if trimmed.contains("&& docker compose -p ") {
            let stack_name = trimmed
                .split("docker compose -p '")
                .nth(1)
                .and_then(|s| s.split('\'').next())
                .unwrap_or("stack");
            let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(st) = sys.stacks.iter_mut().find(|(n, _, _)| n == stack_name) {
                if trimmed.contains(" down") {
                    st.1 = "exited(0)".into();
                } else {
                    st.1 = "running(3)".into();
                }
            }
            return (format!("Compose action completed for stack '{stack_name}'.\n"), 0);
        }

        // Nginx site create/update (safe atomic deploy)
        if trimmed.contains("/etc/nginx/sites-available/") && trimmed.contains("nginx -t") {
            let site_path = trimmed
                .split("printf '%s' '")
                .nth(1)
                .and_then(|s| s.split("' > '").nth(1))
                .and_then(|s| s.split('\'').next())
                .map(str::to_string);
            let cfg_body = trimmed
                .split("printf '%s' '")
                .nth(1)
                .and_then(|s| s.split("' > '").next())
                .map(|s| s.replace("'\"'\"'", "'"));
            if let (Some(path), Some(body)) = (site_path, cfg_body) {
                let fname = path
                    .trim_start_matches("/etc/nginx/sites-available/")
                    .to_string();
                let now = Utc::now().timestamp() as u32;
                {
                    let mut vfs = self.vfs.lock().unwrap_or_else(|e| e.into_inner());
                    vfs.insert(
                        path,
                        VfsNode {
                            is_dir: false,
                            mode: 0o644,
                            content: body.into_bytes(),
                            mtime: now,
                        },
                    );
                }
                let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
                if trimmed.contains("ln -sf ") {
                    sys.nginx_enabled.insert(fname);
                } else {
                    sys.nginx_enabled.remove(&fname);
                }
            }
            return (
                "nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful\n".into(),
                0,
            );
        }

        // Nginx site toggle / delete
        if (trimmed.starts_with("ln -sf '/etc/nginx/sites-available/")
            || trimmed.starts_with("rm -f '/etc/nginx/sites-enabled/"))
            && trimmed.contains("nginx -t")
        {
            let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(fname) = trimmed
                .split("/etc/nginx/sites-enabled/")
                .nth(1)
                .and_then(|s| s.split('\'').next())
                .map(str::to_string)
            {
                if trimmed.starts_with("ln -sf") {
                    sys.nginx_enabled.insert(fname);
                } else {
                    sys.nginx_enabled.remove(&fname);
                    if trimmed.contains("/etc/nginx/sites-available/") {
                        let mut vfs = self.vfs.lock().unwrap_or_else(|e| e.into_inner());
                        vfs.remove(&format!("/etc/nginx/sites-available/{fname}"));
                    }
                }
            }
            return ("nginx: configuration file /etc/nginx/nginx.conf test is successful\n".into(), 0);
        }

        // Certbot issue / renew
        if trimmed.starts_with("certbot ") {
            if trimmed.contains("renew") {
                return ("Processing /etc/letsencrypt/renewal/api.demo.nodepilot.local.conf\nCertificate not yet due for renewal; no action taken.\n".into(), 0);
            }
            if let Some(domain) = trimmed
                .split(" -d '")
                .nth(1)
                .and_then(|s| s.split('\'').next())
                .map(str::to_string)
            {
                let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
                if !sys.ssl_certs.iter().any(|c| c.name == domain) {
                    sys.ssl_certs.push(MockCert {
                        name: domain.clone(),
                        domains: vec![domain.clone()],
                        expiry: "2027-03-19 12:00:00+00:00".into(),
                        days_left: 90,
                    });
                }
                return (format!("Successfully received certificate for {domain}!\nDeploying certificate to Nginx... Done.\n"), 0);
            }
        }

        // Backup job execution (`mkdir -p ... && (tar / pg_dump / mysqldump / mongodump) ... stat -c '%s'`)
        if trimmed.contains("stat -c '%s'")
            && (trimmed.contains("tar -czf")
                || trimmed.contains("pg_dump")
                || trimmed.contains("mysqldump")
                || trimmed.contains("mongodump"))
        {
            let arch_path = trimmed
                .split("stat -c '%s' '")
                .nth(1)
                .and_then(|s| s.split('\'').next())
                .unwrap_or("/var/backups/nodepilot/demo_backup.tar.gz")
                .to_string();
            let content = format!(
                "# Simulated NodePilot Backup Archive\n# Path: {arch_path}\n# Created: {}\n",
                Utc::now().to_rfc3339()
            )
            .into_bytes();
            let size = content.len() as u64 + 148_200;
            {
                let mut vfs = self.vfs.lock().unwrap_or_else(|e| e.into_inner());
                vfs.insert(
                    arch_path,
                    VfsNode {
                        is_dir: false,
                        mode: 0o600,
                        content,
                        mtime: Utc::now().timestamp() as u32,
                    },
                );
            }
            return (format!("Backup completed cleanly.\n{size}\n"), 0);
        }

        // Backup restore
        if trimmed.starts_with("tar -xzf ")
            || trimmed.contains("\ngunzip -c ")
            || trimmed.contains("mongorestore ")
        {
            return ("Restore completed successfully.\n".into(), 0);
        }

        // --- Phase 2 Batched Probes ---
        if trimmed.contains("===UNITS===") && trimmed.contains("===FILES===") {
            let sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            let mut out = String::from("===UNITS===\n");
            for s in &sys.services {
                out.push_str(&format!(
                    "{} loaded {} {} {}\n",
                    s.unit, s.active, s.sub, s.description
                ));
            }
            out.push_str("===FILES===\n");
            for s in &sys.services {
                out.push_str(&format!("{} {}\n", s.unit, s.enabled));
            }
            return (out, 0);
        }

        if trimmed.contains("===PORTS===") && trimmed.contains("===UFW===") {
            let mut out = String::from("===PORTS===\n");
            out.push_str(&self.render_ports_block());
            out.push_str(&self.render_ufw_blocks());
            return (out, 0);
        }

        if trimmed.contains("===UFW===") && trimmed.contains("===UFW_NUM===") {
            return (self.render_ufw_blocks(), 0);
        }

        if trimmed.contains("F2B_NOT_INSTALLED") && trimmed.contains("fail2ban-client") {
            let sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            let mut out = String::from("F2B_RUNNING\n");
            for (jail, ips) in &sys.f2b_banned {
                out.push_str(&format!(
                    "===JAIL:{jail}===\nStatus for the jail: {jail}\n|- Filter\n|  |- Currently failed:\t2\n|  |- Total failed:\t47\n`- Actions\n   |- Currently banned:\t{}\n   |- Total banned:\t{}\n   `- Banned IP list:\t{}\n",
                    ips.len(),
                    ips.len() + 14,
                    ips.join(" ")
                ));
            }
            return (out, 0);
        }

        if trimmed.contains("===SSHD===") && trimmed.contains("===FAILED_SSH===") {
            let sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            let sshd_txt = {
                let vfs = self.vfs.lock().unwrap_or_else(|e| e.into_inner());
                vfs.get("/etc/ssh/sshd_config")
                    .map(|n| String::from_utf8_lossy(&n.content).to_string())
                    .unwrap_or_default()
            };
            let ufw_str = if sys.ufw_active {
                "Status: active\n"
            } else {
                "Status: inactive\n"
            };
            let f2b_up = sys
                .services
                .iter()
                .find(|s| s.unit == "fail2ban.service")
                .is_some_and(|s| s.active == "active");
            let unatt = sys
                .services
                .iter()
                .find(|s| s.unit == "unattended-upgrades.service")
                .is_some_and(|s| s.active == "active");
            let out = format!(
                "===SSHD===\n{sshd_txt}\n===UFW===\n{ufw_str}===F2B===\n{}\n===PORTS===\n{}===FAILED_SSH===\n23\n===UPDATES===\n{}\n===UNATTENDED===\n{}\n",
                if f2b_up { "Server replied: pong" } else { "F2B_DOWN" },
                self.render_ports_block(),
                sys.upgradable_pkgs.len(),
                if unatt { "active" } else { "inactive" }
            );
            return (out, 0);
        }

        if trimmed.contains("===MGR===") && trimmed.contains("===LIST===") {
            let sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            let mut out = String::from("===MGR===\napt\n===REBOOT===\nno\n===LIST===\n");
            for (name, cur, new_v, is_sec) in &sys.upgradable_pkgs {
                let repo = if *is_sec {
                    "noble-security"
                } else {
                    "noble-updates"
                };
                out.push_str(&format!(
                    "{name}/{repo} {new_v} amd64 [upgradable from: {cur}]\n"
                ));
            }
            return (out, 0);
        }

        if trimmed.contains("===HOST===") && trimmed.contains("===SWAPFILES===") {
            let sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            let mut out = format!(
                "===HOST===\n{}\n===TZ===\n{}\n===SWAP===\n{} {}\n===SWAPFILES===\n",
                sys.hostname, sys.timezone, sys.swap_total_mb, sys.swap_used_mb
            );
            for sf in &sys.swap_files {
                out.push_str(sf);
                out.push('\n');
            }
            out.push_str("===REBOOT===\nno\n");
            return (out, 0);
        }

        // Anti-lockout scheduler & confirm token (no-op success in demo)
        if trimmed.starts_with("rm -f /tmp/nodepilot_fw_ok_")
            || trimmed.starts_with("touch /tmp/nodepilot_fw_ok_")
        {
            return (String::new(), 0);
        }

        // Save crontab via `printf '%s' '...' | crontab -`
        if trimmed.starts_with("printf '%s'") && trimmed.contains("| crontab -") {
            if let Some(start) = trimmed.find("printf '%s' '") {
                let rest = &trimmed[start + 13..];
                if let Some(end) = rest.rfind("' | crontab -") {
                    let payload = rest[..end].replace("'\"'\"'", "'");
                    let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
                    sys.crontab = payload;
                    return (String::new(), 0);
                }
            }
            return (String::new(), 0);
        }

        // Upgrade packages
        if trimmed.contains("apt-get upgrade -y") {
            let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            let count = sys.upgradable_pkgs.len();
            sys.upgradable_pkgs.clear();
            return (
                format!(
                    "Hit:1 http://archive.ubuntu.com/ubuntu noble InRelease\nReading package lists... Done\nUpgraded {count} package(s) successfully (0 newly installed, 0 to remove).\n"
                ),
                0,
            );
        }
        if trimmed.contains("apt-get update") {
            return (
                "Hit:1 http://archive.ubuntu.com/ubuntu noble InRelease\nHit:2 http://security.ubuntu.com/ubuntu noble-security InRelease\nReading package lists... Done\n".into(),
                0,
            );
        }

        // Create swapfile
        if trimmed.contains("mkswap /swapfile") && trimmed.contains("swapon /swapfile") {
            let gb: u64 = trimmed
                .split("fallocate -l ")
                .nth(1)
                .and_then(|s| s.split('G').next())
                .and_then(|n| n.parse().ok())
                .unwrap_or(2);
            let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
            sys.swap_total_mb = gb * 1024;
            sys.swap_files = vec![format!("/swapfile {gb}G {}M", sys.swap_used_mb)];
            return (format!("Setting up swapspace version 1, size = {gb} GiB\n"), 0);
        }

        let parts: Vec<&str> = trimmed.split_whitespace().collect();
        let bin = parts[0];
        let args = &parts[1..];

        match bin {
            "help" => (
                "NodePilot Demo Ubuntu Shell — Available commands:\n  ls [path], cd [path], pwd, cat <file>, uname [-a], uptime, free [-h],\n  df [-h], ps, ss, systemctl, journalctl, ufw, fail2ban-client, crontab,\n  whoami, hostname, date, echo <text>, clear, exit\n"
                    .into(),
                0,
            ),
            "whoami" => ("root\n".into(), 0),
            "hostname" => {
                let sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
                (format!("{}\n", sys.hostname), 0)
            }
            "hostnamectl" => {
                if args.first() == Some(&"set-hostname") {
                    if let Some(new_h) = args.get(1) {
                        let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
                        sys.hostname = (*new_h).to_string();
                        return (String::new(), 0);
                    }
                }
                ("Static hostname: demo-ubuntu-sg01\n".into(), 0)
            }
            "timedatectl" => {
                if args.first() == Some(&"set-timezone") {
                    if let Some(new_tz) = args.get(1) {
                        let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
                        sys.timezone = (*new_tz).to_string();
                        return (String::new(), 0);
                    }
                }
                let sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
                (format!("Time zone: {}\n", sys.timezone), 0)
            }
            "crontab" => {
                let sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
                (sys.crontab.clone(), 0)
            }
            "du" => {
                let target = trimmed
                    .split(" -- ")
                    .nth(1)
                    .and_then(|s| s.split_whitespace().next())
                    .map(|s| s.trim_matches('\''))
                    .unwrap_or("/");
                let out = match target {
                    "/var" => "18420000000\t/var\n12800000000\t/var/lib\n3420000000\t/var/log\n1800000000\t/var/cache\n400000000\t/var/www\n",
                    "/var/lib" => "12800000000\t/var/lib\n9600000000\t/var/lib/docker\n2450000000\t/var/lib/postgresql\n480000000\t/var/lib/apt\n270000000\t/var/lib/redis\n",
                    "/opt" => "2850000000\t/opt\n1950000000\t/opt/nodepilot-demo\n900000000\t/opt/backups\n",
                    "/usr" => "5120000000\t/usr\n2900000000\t/usr/lib\n1450000000\t/usr/share\n770000000\t/usr/bin\n",
                    _ => "29412802560\t/\n18420000000\t/var\n5120000000\t/usr\n2850000000\t/opt\n1620000000\t/home\n920000000\t/root\n482802560\t/etc\n",
                };
                (out.into(), 0)
            }
            "ufw" => {
                let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
                let joined = args.join(" ");
                if joined.contains("enable") {
                    sys.ufw_active = true;
                    return ("Firewall is active and enabled on system startup\n".into(), 0);
                }
                if joined.contains("disable") {
                    sys.ufw_active = false;
                    return ("Firewall stopped and disabled on system startup\n".into(), 0);
                }
                if joined.contains("delete") {
                    if let Some(num) = args.iter().filter_map(|a| a.parse::<usize>().ok()).next() {
                        if num >= 1 && num <= sys.ufw_rules.len() {
                            sys.ufw_rules.remove(num - 1);
                            return ("Rule deleted\n".into(), 0);
                        }
                    }
                    return ("Rule deleted\n".into(), 0);
                }
                let action_str = if args.first() == Some(&"deny") {
                    "DENY IN"
                } else if args.first() == Some(&"limit") {
                    "LIMIT IN"
                } else {
                    "ALLOW IN"
                };
                let (before_cmt, comment) = match joined.split_once("comment '") {
                    Some((b, c)) => (b.trim(), c.trim_end_matches("2>&1").trim().trim_end_matches('\'').to_string()),
                    None => (joined.as_str(), String::new()),
                };
                let tokens: Vec<&str> = before_cmt.split_whitespace().collect();
                let (to, from) = if let Some(from_idx) = tokens.iter().position(|t| *t == "from") {
                    let from_ip = tokens.get(from_idx + 1).copied().unwrap_or("Anywhere").to_string();
                    let port_val = tokens
                        .iter()
                        .position(|t| *t == "port")
                        .and_then(|i| tokens.get(i + 1))
                        .copied()
                        .unwrap_or("any");
                    let proto_val = tokens
                        .iter()
                        .position(|t| *t == "proto")
                        .and_then(|i| tokens.get(i + 1))
                        .copied();
                    let target = match proto_val {
                        Some(p) => format!("{port_val}/{p}"),
                        None => port_val.to_string(),
                    };
                    (target, from_ip)
                } else {
                    let target = tokens.get(1).copied().unwrap_or("any").to_string();
                    (target, "Anywhere".to_string())
                };
                sys.ufw_rules.push(MockUfwRule {
                    to,
                    action: action_str.into(),
                    from,
                    comment,
                });
                ("Rule added\n".into(), 0)
            }
            "fail2ban-client" => {
                let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
                if args.first() == Some(&"set") && args.len() >= 4 {
                    let jail = args[1].to_string();
                    let sub = args[2];
                    let ip = args[3].trim_end_matches("2>&1").to_string();
                    let list = sys.f2b_banned.entry(jail).or_default();
                    if sub == "banip" {
                        if !list.contains(&ip) {
                            list.push(ip);
                        }
                        return ("1\n".into(), 0);
                    } else if sub == "unbanip" {
                        list.retain(|x| x != &ip);
                        return ("1\n".into(), 0);
                    }
                }
                ("Server replied: pong\n".into(), 0)
            }
            "journalctl" => {
                let unit_filter = args
                    .windows(2)
                    .find(|w| w[0] == "-u")
                    .map(|w| w[1].trim_end_matches(".service"));
                let prio_err = args
                    .windows(2)
                    .find(|w| w[0] == "-p")
                    .is_some_and(|w| matches!(w[1], "err" | "crit" | "alert" | "emerg"));
                let grep_term = trimmed
                    .split("grep -i -F -- '")
                    .nth(1)
                    .and_then(|s| s.split('\'').next())
                    .map(|s| s.to_lowercase());

                let all_logs = [
                    ("ssh", "info", "2026-12-19T18:10:02+0700 demo-ubuntu-sg01 sshd[540]: Server listening on 0.0.0.0 port 22."),
                    ("ssh", "warning", "2026-12-19T18:14:21+0700 demo-ubuntu-sg01 sshd[4102]: Failed password for invalid user admin from 185.220.101.14 port 54312 ssh2"),
                    ("ssh", "info", "2026-12-19T18:18:45+0700 demo-ubuntu-sg01 sshd[4291]: Accepted publickey for root from 10.0.0.5 port 51902 ssh2: ED25519"),
                    ("nginx", "info", "2026-12-19T18:12:04+0700 demo-ubuntu-sg01 nginx[1204]: signal process started; worker_processes=4"),
                    ("nginx", "err", "2026-12-19T18:22:19+0700 demo-ubuntu-sg01 nginx[1205]: [error] upstream timed out (110: Connection timed out) while reading response header from 127.0.0.1:8080"),
                    ("docker", "info", "2026-12-19T18:15:30+0700 demo-ubuntu-sg01 dockerd[912]: Container demo-api health check passed (4ms)"),
                    ("postgresql", "info", "2026-12-19T18:16:00+0700 demo-ubuntu-sg01 postgres[1482]: checkpoint complete: wrote 42 buffers (0.3%); 0 WAL file(s) added"),
                    ("fail2ban", "warning", "2026-12-19T18:14:26+0700 demo-ubuntu-sg01 fail2ban-server[2104]: [sshd] Ban 185.220.101.14"),
                    ("demo-worker", "err", "2026-12-19T18:19:55+0700 demo-ubuntu-sg01 demo-worker[3011]: FATAL: Redis connection refused at 127.0.0.1:6379 (exit code 1)"),
                    ("demo-worker", "err", "2026-12-19T18:19:55+0700 demo-ubuntu-sg01 systemd[1]: demo-worker.service: Main process exited, code=exited, status=1/FAILURE"),
                ];

                let mut lines = Vec::new();
                for (svc, sev, msg) in all_logs {
                    if let Some(u) = unit_filter {
                        if svc != u {
                            continue;
                        }
                    }
                    if prio_err && sev != "err" {
                        continue;
                    }
                    if let Some(ref g) = grep_term {
                        if !msg.to_lowercase().contains(g) {
                            continue;
                        }
                    }
                    lines.push(msg);
                }
                (format!("{}\n", lines.join("\n")), 0)
            }
            "tail" => {
                let path_raw = trimmed
                    .split(" -- ")
                    .nth(1)
                    .and_then(|s| s.split_whitespace().next())
                    .map(|s| s.trim_matches('\''))
                    .unwrap_or("/var/log/syslog");
                let grep_term = trimmed
                    .split("grep -i -F -- '")
                    .nth(1)
                    .and_then(|s| s.split('\'').next())
                    .map(|s| s.to_lowercase());
                let vfs = self.vfs.lock().unwrap_or_else(|e| e.into_inner());
                let text = vfs
                    .get(path_raw)
                    .map(|n| String::from_utf8_lossy(&n.content).to_string())
                    .unwrap_or_else(|| format!("tail: cannot open '{path_raw}': No such file\n"));
                if let Some(g) = grep_term {
                    let filtered: Vec<&str> = text
                        .lines()
                        .filter(|l| l.to_lowercase().contains(&g))
                        .collect();
                    (format!("{}\n", filtered.join("\n")), 0)
                } else {
                    (text, 0)
                }
            }
            "pwd" => (format!("{cwd}\n"), 0),
            "date" => (format!("{}\n", Utc::now().to_rfc2822()), 0),
            "uname" => {
                if args.contains(&"-a") {
                    ("Linux demo-ubuntu-sg01 6.8.0-49-generic #49-Ubuntu SMP PREEMPT_DYNAMIC x86_64 GNU/Linux\n".into(), 0)
                } else {
                    ("Linux\n".into(), 0)
                }
            }
            "uptime" => {
                let mins = (self.started_at.elapsed().as_secs() / 60) + 14;
                (
                    format!(
                        " {:02}:{:02}:00 up 5 days, 0:{:02},  1 user,  load average: 0.52, 0.44, 0.36\n",
                        Utc::now().format("%H"),
                        Utc::now().format("%M"),
                        mins % 60
                    ),
                    0,
                )
            }
            "free" => (
                "               total        used        free      shared  buff/cache   available\nMem:           7.8Gi       3.6Gi       1.4Gi       128Mi       2.8Gi       4.2Gi\nSwap:          2.0Gi       182Mi       1.8Gi\n"
                    .into(),
                0,
            ),
            "df" => (
                "Filesystem      Size  Used Avail Use% Mounted on\n/dev/vda1        80G   28G   52G  35% /\n/dev/vdb1       200G   67G  133G  34% /var/lib/docker\n"
                    .into(),
                0,
            ),
            "ps" => (
                "  PID TTY          TIME CMD\n  540 ?        00:00:12 sshd\n  912 ?        00:14:02 dockerd\n 1204 ?        00:03:41 nginx\n 1482 ?        00:09:18 postgres\n 1690 ?        00:04:55 node\n"
                    .into(),
                0,
            ),
            "ss" | "netstat" => (
                format!(
                    "Netid State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process\n{}",
                    self.render_ports_block()
                ),
                0,
            ),
            "echo" => (format!("{}\n", args.join(" ")), 0),
            "cd" => {
                let target = args.first().copied().unwrap_or("/root");
                let resolved = if target.starts_with('/') {
                    Self::normalize_path(target)
                } else if target == "~" {
                    "/root".to_string()
                } else {
                    Self::normalize_path(&format!("{cwd}/{target}"))
                };
                let vfs = self.vfs.lock().unwrap_or_else(|e| e.into_inner());
                if vfs.get(&resolved).is_some_and(|n| n.is_dir) {
                    *cwd = resolved;
                    (String::new(), 0)
                } else {
                    (format!("bash: cd: {target}: No such directory\n"), 1)
                }
            }
            "ls" => {
                let target_arg = args.iter().find(|a| !a.starts_with('-')).copied();
                let dir = match target_arg {
                    Some(p) if p.starts_with('/') => Self::normalize_path(p),
                    Some(p) => Self::normalize_path(&format!("{cwd}/{p}")),
                    None => cwd.clone(),
                };
                let vfs = self.vfs.lock().unwrap_or_else(|e| e.into_inner());
                if !vfs.get(&dir).is_some_and(|n| n.is_dir) {
                    return (format!("ls: cannot access '{dir}': No such directory\n"), 2);
                }
                let mut entries = Vec::new();
                for (path, node) in vfs.iter() {
                    if path == &dir {
                        continue;
                    }
                    let parent = parent_dir(path);
                    if parent == dir {
                        let name = path.rsplit('/').next().unwrap_or(path);
                        if node.is_dir {
                            entries.push(format!("\x1b[1;36m{name}/\x1b[0m"));
                        } else {
                            entries.push(name.to_string());
                        }
                    }
                }
                if entries.is_empty() {
                    (String::new(), 0)
                } else {
                    (format!("{}\n", entries.join("  ")), 0)
                }
            }
            "cat" => {
                let Some(file_arg) = args.first() else {
                    return ("usage: cat <file>\n".into(), 1);
                };
                let path = if file_arg.starts_with('/') {
                    Self::normalize_path(file_arg)
                } else {
                    Self::normalize_path(&format!("{cwd}/{file_arg}"))
                };
                let vfs = self.vfs.lock().unwrap_or_else(|e| e.into_inner());
                match vfs.get(&path) {
                    Some(node) if !node.is_dir => {
                        let mut text = String::from_utf8_lossy(&node.content).to_string();
                        if !text.ends_with('\n') {
                            text.push('\n');
                        }
                        (text, 0)
                    }
                    Some(_) => (format!("cat: {file_arg}: Is a directory\n"), 1),
                    None => (format!("cat: {file_arg}: No such file or directory\n"), 1),
                }
            }
            "docker" => {
                let sub = args.first().copied().unwrap_or("");
                let target = args
                    .iter()
                    .rev()
                    .find(|a| !a.starts_with('-') && *a != &"2>&1")
                    .copied()
                    .unwrap_or("");
                let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
                match sub {
                    "start" | "restart" => {
                        if let Some(c) = sys.containers.iter_mut().find(|c| c.id == target || c.name == target) {
                            c.state = "running".into();
                            c.status = "Up 1 second".into();
                        }
                        (format!("{target}\n"), 0)
                    }
                    "stop" => {
                        if let Some(c) = sys.containers.iter_mut().find(|c| c.id == target || c.name == target) {
                            c.state = "exited".into();
                            c.status = "Exited (0) just now".into();
                        }
                        (format!("{target}\n"), 0)
                    }
                    "rm" => {
                        sys.containers.retain(|c| c.id != target && c.name != target);
                        (format!("{target}\n"), 0)
                    }
                    "logs" => (
                        format!(
                            "2026-12-19T19:01:02Z [{target}] Listening on configured port\n2026-12-19T19:04:15Z [{target}] Health check passed (200 OK)\n2026-12-19T19:10:44Z [{target}] Processed 128 requests (avg 3.2ms)\n"
                        ),
                        0,
                    ),
                    "pull" => {
                        let (repo, tag) = target.split_once(':').unwrap_or((target, "latest"));
                        if !sys.images.iter().any(|(_, r, t, _, _)| r == repo && t == tag) {
                            sys.images.push((
                                format!("sha256:{:06x}", Utc::now().timestamp() as u32 & 0xFFFFFF),
                                repo.to_string(),
                                tag.to_string(),
                                "96MB".into(),
                                "Just now".into(),
                            ));
                        }
                        (format!("Pulling {target}... Status: Downloaded newer image for {target}\n"), 0)
                    }
                    "rmi" => {
                        sys.images.retain(|(id, repo, tag, _, _)| {
                            id != target && format!("{repo}:{tag}") != target
                        });
                        (format!("Deleted: {target}\n"), 0)
                    }
                    "system" => {
                        sys.containers.retain(|c| c.state == "running");
                        ("Total reclaimed space: 412.6MB\n".into(), 0)
                    }
                    _ => (
                        "NAMES               IMAGE                              STATUS                 PORTS\ndemo-api            ghcr.io/nodepilot/demo-api:latest  Up 5 days (healthy)    127.0.0.1:8080->8080/tcp\ndemo-postgres       postgres:16-alpine                 Up 5 days (healthy)    127.0.0.1:5432->5432/tcp\ndemo-redis          redis:7-alpine                     Up 5 days              127.0.0.1:6379->6379/tcp\n"
                            .into(),
                        0,
                    ),
                }
            }
            "nginx" => (
                "nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful\n"
                    .into(),
                0,
            ),
            "systemctl" => {
                let action = args.first().copied().unwrap_or("");
                let unit = args.get(1).copied().unwrap_or("").trim_end_matches("2>&1");
                if action == "cat" && !unit.is_empty() {
                    return (
                        format!(
                            "# /lib/systemd/system/{unit}\n[Unit]\nDescription=Simulated {unit}\nAfter=network-online.target\n\n[Service]\nType=simple\nExecStart=/usr/sbin/{}\nRestart=on-failure\nRestartSec=5s\n\n[Install]\nWantedBy=multi-user.target\n",
                            unit.trim_end_matches(".service")
                        ),
                        0,
                    );
                }
                let mut sys = self.sys.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(svc) = sys.services.iter_mut().find(|s| s.unit == unit) {
                    match action {
                        "start" | "restart" | "reload" => {
                            svc.active = "active".into();
                            svc.sub = "running".into();
                            return (String::new(), 0);
                        }
                        "stop" => {
                            svc.active = "inactive".into();
                            svc.sub = "dead".into();
                            return (String::new(), 0);
                        }
                        "enable" => {
                            svc.enabled = "enabled".into();
                            return (String::new(), 0);
                        }
                        "disable" => {
                            svc.enabled = "disabled".into();
                            return (String::new(), 0);
                        }
                        _ => {}
                    }
                }
                let mut out = String::from("  UNIT                   LOAD   ACTIVE   SUB     DESCRIPTION\n");
                for s in &sys.services {
                    out.push_str(&format!(
                        "  {:<22} loaded {:<8} {:<7} {}\n",
                        s.unit, s.active, s.sub, s.description
                    ));
                }
                (out, 0)
            }
            _ => {
                if trimmed.contains("&&") {
                    let mut combined = String::new();
                    for part in trimmed.split("&&") {
                        let (out, code) = self.execute_shell_cmd(part, cwd);
                        combined.push_str(&out);
                        if code != 0 {
                            return (combined, code);
                        }
                    }
                    return (combined, 0);
                }
                (
                    format!("bash: {bin}: command not simulated in Demo VPS (type 'help' for commands)\n"),
                    127,
                )
            }
        }
    }
}

fn parent_dir(path: &str) -> String {
    if path == "/" {
        return "/".to_string();
    }
    match path.rsplit_once('/') {
        Some(("", _)) => "/".to_string(),
        Some((p, _)) => p.to_string(),
        None => "/".to_string(),
    }
}

// --- SFTP Server Handler backed by MockVpsState VFS ---

struct MockSftpHandler {
    state: MockVpsState,
    next_handle: u64,
    dir_handles: HashMap<Vec<u8>, (String, bool)>,
    file_handles: HashMap<Vec<u8>, String>,
}

impl MockSftpHandler {
    fn new(state: MockVpsState) -> Self {
        Self {
            state,
            next_handle: 1,
            dir_handles: HashMap::new(),
            file_handles: HashMap::new(),
        }
    }

    fn alloc_handle(&mut self) -> SftpHandle {
        let id = self.next_handle;
        self.next_handle += 1;
        SftpHandle::from(format!("h{id}"))
    }

    fn node_attrs(node: &VfsNode) -> FileAttributes {
        let ftype = if node.is_dir {
            FileMode::DIR.bits()
        } else {
            FileMode::REG.bits()
        };
        FileAttributes {
            size: Some(node.content.len() as u64),
            uid: Some(0),
            user: Some("root".into()),
            gid: Some(0),
            group: Some("root".into()),
            permissions: Some(ftype | (node.mode & 0o777)),
            atime: Some(node.mtime),
            mtime: Some(node.mtime),
        }
    }
}

impl russh_sftp::server::Handler for MockSftpHandler {
    type Error = StatusCode;

    fn unimplemented(&self) -> Self::Error {
        StatusCode::OpUnsupported
    }

    async fn init(
        &mut self,
        _version: u32,
        _extensions: HashMap<String, String>,
    ) -> Result<Version, Self::Error> {
        Ok(Version::new())
    }

    async fn realpath(&mut self, id: u32, path: SftpString) -> Result<Name, Self::Error> {
        let resolved = if path.is_empty() || path == "." {
            "/root".to_string()
        } else {
            MockVpsState::normalize_path(&path)
        };
        Ok(Name {
            id,
            files: vec![File::dummy(resolved)],
        })
    }

    async fn stat(&mut self, id: u32, path: SftpString) -> Result<Attrs, Self::Error> {
        let norm = MockVpsState::normalize_path(&path);
        let vfs = self.state.vfs.lock().unwrap_or_else(|e| e.into_inner());
        let node = vfs.get(&norm).ok_or(StatusCode::NoSuchFile)?;
        Ok(Attrs {
            id,
            attrs: Self::node_attrs(node),
        })
    }

    async fn lstat(&mut self, id: u32, path: SftpString) -> Result<Attrs, Self::Error> {
        self.stat(id, path).await
    }

    async fn fstat(&mut self, id: u32, handle: SftpHandle) -> Result<Attrs, Self::Error> {
        let path = self
            .file_handles
            .get(handle.as_bytes())
            .cloned()
            .ok_or(StatusCode::NoSuchFile)?;
        self.stat(id, path).await
    }

    async fn setstat(
        &mut self,
        id: u32,
        path: SftpString,
        attrs: FileAttributes,
    ) -> Result<Status, Self::Error> {
        let norm = MockVpsState::normalize_path(&path);
        let mut vfs = self.state.vfs.lock().unwrap_or_else(|e| e.into_inner());
        let node = vfs.get_mut(&norm).ok_or(StatusCode::NoSuchFile)?;
        if let Some(perms) = attrs.permissions {
            node.mode = perms & 0o777;
        }
        node.mtime = Utc::now().timestamp() as u32;
        Ok(ok_status(id))
    }

    async fn opendir(&mut self, id: u32, path: SftpString) -> Result<Handle, Self::Error> {
        let norm = MockVpsState::normalize_path(&path);
        {
            let vfs = self.state.vfs.lock().unwrap_or_else(|e| e.into_inner());
            if !vfs.get(&norm).is_some_and(|n| n.is_dir) {
                return Err(StatusCode::NoSuchFile);
            }
        }
        let handle = self.alloc_handle();
        self.dir_handles
            .insert(handle.as_bytes().to_vec(), (norm, false));
        Ok(Handle { id, handle })
    }

    async fn readdir(&mut self, id: u32, handle: SftpHandle) -> Result<Name, Self::Error> {
        let entry = self
            .dir_handles
            .get_mut(handle.as_bytes())
            .ok_or(StatusCode::Failure)?;
        if entry.1 {
            return Err(StatusCode::Eof);
        }
        entry.1 = true;
        let dir = entry.0.clone();

        let vfs = self.state.vfs.lock().unwrap_or_else(|e| e.into_inner());
        let mut files = Vec::new();
        for (p, node) in vfs.iter() {
            if p == &dir {
                continue;
            }
            if parent_dir(p) == dir {
                let name = p.rsplit('/').next().unwrap_or(p).to_string();
                files.push(File::new(name, Self::node_attrs(node)));
            }
        }
        Ok(Name { id, files })
    }

    async fn open(
        &mut self,
        id: u32,
        filename: SftpString,
        pflags: OpenFlags,
        _attrs: FileAttributes,
    ) -> Result<Handle, Self::Error> {
        let norm = MockVpsState::normalize_path(&filename);
        {
            let mut vfs = self.state.vfs.lock().unwrap_or_else(|e| e.into_inner());
            if pflags.contains(OpenFlags::CREATE) {
                let exists = vfs.contains_key(&norm);
                if !exists || pflags.contains(OpenFlags::TRUNCATE) {
                    let prev_mode = vfs.get(&norm).map(|n| n.mode).unwrap_or(0o644);
                    vfs.insert(
                        norm.clone(),
                        VfsNode {
                            is_dir: false,
                            mode: prev_mode,
                            content: Vec::new(),
                            mtime: Utc::now().timestamp() as u32,
                        },
                    );
                }
            } else if !vfs.contains_key(&norm) {
                return Err(StatusCode::NoSuchFile);
            }
        }
        let handle = self.alloc_handle();
        self.file_handles.insert(handle.as_bytes().to_vec(), norm);
        Ok(Handle { id, handle })
    }

    async fn read(
        &mut self,
        id: u32,
        handle: SftpHandle,
        offset: u64,
        len: u32,
    ) -> Result<Data, Self::Error> {
        let path = self
            .file_handles
            .get(handle.as_bytes())
            .cloned()
            .ok_or(StatusCode::Failure)?;
        let vfs = self.state.vfs.lock().unwrap_or_else(|e| e.into_inner());
        let node = vfs.get(&path).ok_or(StatusCode::NoSuchFile)?;
        let start = offset as usize;
        if start >= node.content.len() {
            return Err(StatusCode::Eof);
        }
        let end = (start + len as usize).min(node.content.len());
        Ok(Data {
            id,
            data: node.content[start..end].to_vec(),
        })
    }

    async fn write(
        &mut self,
        id: u32,
        handle: SftpHandle,
        offset: u64,
        data: Vec<u8>,
    ) -> Result<Status, Self::Error> {
        let path = self
            .file_handles
            .get(handle.as_bytes())
            .cloned()
            .ok_or(StatusCode::Failure)?;
        let mut vfs = self.state.vfs.lock().unwrap_or_else(|e| e.into_inner());
        let node = vfs.get_mut(&path).ok_or(StatusCode::NoSuchFile)?;
        let start = offset as usize;
        let end = start + data.len();
        if node.content.len() < end {
            node.content.resize(end, 0);
        }
        node.content[start..end].copy_from_slice(&data);
        node.mtime = Utc::now().timestamp() as u32;
        Ok(ok_status(id))
    }

    async fn close(&mut self, id: u32, handle: SftpHandle) -> Result<Status, Self::Error> {
        self.dir_handles.remove(handle.as_bytes());
        self.file_handles.remove(handle.as_bytes());
        Ok(ok_status(id))
    }

    async fn mkdir(
        &mut self,
        id: u32,
        path: SftpString,
        _attrs: FileAttributes,
    ) -> Result<Status, Self::Error> {
        let norm = MockVpsState::normalize_path(&path);
        let mut vfs = self.state.vfs.lock().unwrap_or_else(|e| e.into_inner());
        if vfs.contains_key(&norm) {
            return Err(StatusCode::Failure);
        }
        vfs.insert(
            norm,
            VfsNode {
                is_dir: true,
                mode: 0o755,
                content: Vec::new(),
                mtime: Utc::now().timestamp() as u32,
            },
        );
        Ok(ok_status(id))
    }

    async fn remove(&mut self, id: u32, filename: SftpString) -> Result<Status, Self::Error> {
        let norm = MockVpsState::normalize_path(&filename);
        let mut vfs = self.state.vfs.lock().unwrap_or_else(|e| e.into_inner());
        vfs.remove(&norm).ok_or(StatusCode::NoSuchFile)?;
        Ok(ok_status(id))
    }

    async fn rmdir(&mut self, id: u32, path: SftpString) -> Result<Status, Self::Error> {
        let norm = MockVpsState::normalize_path(&path);
        let mut vfs = self.state.vfs.lock().unwrap_or_else(|e| e.into_inner());
        vfs.remove(&norm).ok_or(StatusCode::NoSuchFile)?;
        Ok(ok_status(id))
    }

    async fn rename(
        &mut self,
        id: u32,
        oldpath: SftpString,
        newpath: SftpString,
    ) -> Result<Status, Self::Error> {
        let old_norm = MockVpsState::normalize_path(&oldpath);
        let new_norm = MockVpsState::normalize_path(&newpath);
        let mut vfs = self.state.vfs.lock().unwrap_or_else(|e| e.into_inner());
        let node = vfs.remove(&old_norm).ok_or(StatusCode::NoSuchFile)?;
        vfs.insert(new_norm, node);
        Ok(ok_status(id))
    }
}

fn ok_status(id: u32) -> Status {
    Status {
        id,
        status_code: StatusCode::Ok,
        error_message: "Ok".into(),
        language_tag: "en-US".into(),
    }
}

// --- SSH Server Handler ---

#[derive(Default)]
struct MockLineEditor {
    chars: Vec<char>,
    cursor: usize,
    history: Vec<String>,
    history_idx: Option<usize>,
    draft: String,
    esc_buf: String,
    in_esc: bool,
}

impl MockLineEditor {
    fn line_string(&self) -> String {
        self.chars.iter().collect()
    }

    fn set_line(&mut self, s: &str) {
        self.chars = s.chars().collect();
        self.cursor = self.chars.len();
    }

    fn render_line(&self, prompt: &str) -> String {
        let line = self.line_string();
        let tail = self.chars.len().saturating_sub(self.cursor);
        let mut out = format!("\r{prompt}{line}\x1b[K");
        if tail > 0 {
            out.push_str(&format!("\x1b[{tail}D"));
        }
        out
    }

    fn record_command(&mut self, cmd: &str) {
        let t = cmd.trim();
        if t.is_empty() {
            return;
        }
        if self.history.last().map(String::as_str) != Some(t) {
            self.history.push(t.to_string());
            if self.history.len() > 200 {
                self.history.remove(0);
            }
        }
        self.history_idx = None;
        self.draft.clear();
    }

    fn navigate_up(&mut self, prompt: &str) -> String {
        if self.history.is_empty() {
            return String::new();
        }
        let next = match self.history_idx {
            None => {
                self.draft = self.line_string();
                self.history.len() - 1
            }
            Some(0) => 0,
            Some(i) => i - 1,
        };
        self.history_idx = Some(next);
        let cmd = self.history[next].clone();
        self.set_line(&cmd);
        self.render_line(prompt)
    }

    fn navigate_down(&mut self, prompt: &str) -> String {
        let Some(cur) = self.history_idx else {
            return String::new();
        };
        if cur + 1 < self.history.len() {
            let next = cur + 1;
            self.history_idx = Some(next);
            let cmd = self.history[next].clone();
            self.set_line(&cmd);
        } else {
            self.history_idx = None;
            let draft = std::mem::take(&mut self.draft);
            self.set_line(&draft);
        }
        self.render_line(prompt)
    }

    /// Consumes an escape sequence after `\x1b`. Returns `(finished, terminal_output)`.
    fn push_esc_char(&mut self, ch: char, prompt: &str) -> (bool, String) {
        self.esc_buf.push(ch);
        // CSI sequence: `[...<final byte 0x40..=0x7E>`
        if self.esc_buf.starts_with('[') {
            if self.esc_buf.len() > 1 && ('@'..='~').contains(&ch) {
                let seq = std::mem::take(&mut self.esc_buf);
                self.in_esc = false;
                let out = match seq.as_str() {
                    "[A" => self.navigate_up(prompt),
                    "[B" => self.navigate_down(prompt),
                    "[D" => {
                        if self.cursor > 0 {
                            self.cursor -= 1;
                            "\x1b[D".to_string()
                        } else {
                            String::new()
                        }
                    }
                    "[C" => {
                        if self.cursor < self.chars.len() {
                            self.cursor += 1;
                            "\x1b[C".to_string()
                        } else {
                            String::new()
                        }
                    }
                    "[H" | "[1~" => {
                        self.cursor = 0;
                        self.render_line(prompt)
                    }
                    "[F" | "[4~" => {
                        self.cursor = self.chars.len();
                        self.render_line(prompt)
                    }
                    "[3~" => {
                        if self.cursor < self.chars.len() {
                            self.chars.remove(self.cursor);
                            self.render_line(prompt)
                        } else {
                            String::new()
                        }
                    }
                    // Ignore bracketed paste markers `[200~` / `[201~` and other CSI sequences cleanly
                    _ => String::new(),
                };
                return (true, out);
            }
            if self.esc_buf.len() > 16 {
                self.esc_buf.clear();
                self.in_esc = false;
                return (true, String::new());
            }
            return (false, String::new());
        }
        // SS3 sequence: `OA`, `OB`, `OC`, `OD`, `OH`, `OF`
        if self.esc_buf.starts_with('O') {
            if self.esc_buf.len() == 2 {
                let seq = std::mem::take(&mut self.esc_buf);
                self.in_esc = false;
                let out = match seq.as_str() {
                    "OA" => self.navigate_up(prompt),
                    "OB" => self.navigate_down(prompt),
                    "OD" if self.cursor > 0 => {
                        self.cursor -= 1;
                        "\x1b[D".to_string()
                    }
                    "OC" if self.cursor < self.chars.len() => {
                        self.cursor += 1;
                        "\x1b[C".to_string()
                    }
                    "OH" => {
                        self.cursor = 0;
                        self.render_line(prompt)
                    }
                    "OF" => {
                        self.cursor = self.chars.len();
                        self.render_line(prompt)
                    }
                    _ => String::new(),
                };
                return (true, out);
            }
            return (false, String::new());
        }
        // Unknown short escape sequence
        self.esc_buf.clear();
        self.in_esc = false;
        (true, String::new())
    }
}

struct MockSshServer {
    state: MockVpsState,
    password: String,
}

impl server::Server for MockSshServer {
    type Handler = MockSshSessionHandler;

    fn new_client(&mut self, _peer_addr: Option<SocketAddr>) -> Self::Handler {
        MockSshSessionHandler {
            state: self.state.clone(),
            password: self.password.clone(),
            channels: HashMap::new(),
            sftp_channels: HashSet::new(),
            editors: HashMap::new(),
            cwds: HashMap::new(),
        }
    }
}

struct MockSshSessionHandler {
    state: MockVpsState,
    password: String,
    channels: HashMap<ChannelId, Channel<Msg>>,
    sftp_channels: HashSet<ChannelId>,
    editors: HashMap<ChannelId, MockLineEditor>,
    cwds: HashMap<ChannelId, String>,
}

impl MockSshSessionHandler {
    fn prompt(cwd: &str) -> String {
        let display = if cwd == "/root" { "~" } else { cwd };
        format!("\x1b[1;32mroot@demo-ubuntu-sg01\x1b[0m:\x1b[1;34m{display}\x1b[0m# ")
    }
}

impl server::Handler for MockSshSessionHandler {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        if user == "root" && password == self.password {
            Ok(Auth::Accept)
        } else {
            Ok(Auth::reject())
        }
    }

    async fn auth_publickey(
        &mut self,
        user: &str,
        _key: server::VerifiedPublicKey<'_>,
    ) -> Result<Auth, Self::Error> {
        if user == "root" {
            Ok(Auth::Accept)
        } else {
            Ok(Auth::reject())
        }
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<Msg>,
        reply: ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        let id = channel.id();
        self.channels.insert(id, channel);
        self.editors.insert(id, MockLineEditor::default());
        self.cwds.insert(id, "/root".to_string());
        reply.accept().await;
        Ok(())
    }

    async fn pty_request(
        &mut self,
        channel: ChannelId,
        _term: &str,
        _col_width: u32,
        _row_height: u32,
        _pix_width: u32,
        _pix_height: u32,
        _modes: &[(Pty, u32)],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)?;
        Ok(())
    }

    async fn window_change_request(
        &mut self,
        channel: ChannelId,
        _col_width: u32,
        _row_height: u32,
        _pix_width: u32,
        _pix_height: u32,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let _ = session.channel_success(channel);
        Ok(())
    }

    async fn shell_request(
        &mut self,
        channel: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)?;
        let banner = "\r\n\x1b[1;36mWelcome to Ubuntu 24.04.2 LTS (NodePilot Built-in Demo VPS)\x1b[0m\r\n\
\x1b[90m * Real encrypted SSH-2.0 & SFTP v3 session over localhost\x1b[0m\r\n\
\x1b[90m * Type 'help' to see available commands, or browse /etc/nginx in SFTP\x1b[0m\r\n\r\n";
        let cwd = self.cwds.get(&channel).map(String::as_str).unwrap_or("/root");
        let full = format!("{banner}{}", Self::prompt(cwd));
        session.data(channel, full.into_bytes())?;
        Ok(())
    }

    async fn exec_request(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)?;
        let cmd = String::from_utf8_lossy(data).to_string();
        let mut cwd = "/root".to_string();
        let (out, exit_code) = self.state.execute_shell_cmd(&cmd, &mut cwd);
        if !out.is_empty() {
            session.data(channel, out.into_bytes())?;
        }
        session.exit_status_request(channel, exit_code)?;
        session.eof(channel)?;
        session.close(channel)?;
        self.channels.remove(&channel);
        Ok(())
    }

    async fn subsystem_request(
        &mut self,
        channel: ChannelId,
        name: &str,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if name == "sftp" {
            if let Some(ch) = self.channels.remove(&channel) {
                self.sftp_channels.insert(channel);
                session.channel_success(channel)?;
                let handler = MockSftpHandler::new(self.state.clone());
                russh_sftp::server::run(ch.into_stream(), handler).await;
                return Ok(());
            }
        }
        session.channel_failure(channel)?;
        Ok(())
    }

    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if self.sftp_channels.contains(&channel) {
            return Ok(());
        }
        let input = String::from_utf8_lossy(data);
        let mut chars_iter = input.chars().peekable();
        while let Some(ch) = chars_iter.next() {
            let prompt = {
                let cwd = self.cwds.get(&channel).map(String::as_str).unwrap_or("/root");
                Self::prompt(cwd)
            };
            let editor = self.editors.entry(channel).or_default();

            if editor.in_esc {
                let (_, out) = editor.push_esc_char(ch, &prompt);
                if !out.is_empty() {
                    session.data(channel, out.into_bytes())?;
                }
                continue;
            }

            match ch {
                '\x1b' => {
                    editor.in_esc = true;
                    editor.esc_buf.clear();
                }
                '\r' | '\n' => {
                    // Collapse CRLF from pasted multi-line blocks into a single submit
                    if ch == '\r' && chars_iter.peek() == Some(&'\n') {
                        chars_iter.next();
                    }
                    let cmd = editor.line_string();
                    editor.chars.clear();
                    editor.cursor = 0;
                    editor.history_idx = None;
                    editor.draft.clear();
                    let trimmed = cmd.trim().to_string();
                    if !trimmed.is_empty() {
                        editor.record_command(&trimmed);
                    }
                    let history_snapshot = editor.history.clone();

                    session.data(channel, b"\r\n".to_vec())?;
                    if trimmed == "exit" || trimmed == "logout" {
                        session.data(channel, b"logout\r\n".to_vec())?;
                        session.exit_status_request(channel, 0)?;
                        session.eof(channel)?;
                        session.close(channel)?;
                        return Ok(());
                    } else if trimmed == "clear" {
                        session.data(channel, b"\x1b[2J\x1b[H".to_vec())?;
                    } else if trimmed == "history" {
                        let mut listing = String::new();
                        for (idx, item) in history_snapshot.iter().enumerate() {
                            listing.push_str(&format!("{:>5}  {item}\r\n", idx + 1));
                        }
                        if !listing.is_empty() {
                            session.data(channel, listing.into_bytes())?;
                        }
                    } else if !trimmed.is_empty() {
                        let cwd = self
                            .cwds
                            .entry(channel)
                            .or_insert_with(|| "/root".to_string());
                        let (out, _) = self.state.execute_shell_cmd(&trimmed, cwd);
                        if !out.is_empty() {
                            let crlf = out.replace('\n', "\r\n");
                            session.data(channel, crlf.into_bytes())?;
                        }
                    }
                    let cwd = self.cwds.get(&channel).map(String::as_str).unwrap_or("/root");
                    session.data(channel, Self::prompt(cwd).into_bytes())?;
                }
                '\x7f' | '\x08' => {
                    if editor.cursor > 0 {
                        editor.cursor -= 1;
                        editor.chars.remove(editor.cursor);
                        let rendered = editor.render_line(&prompt);
                        session.data(channel, rendered.into_bytes())?;
                    }
                }
                '\x01' => {
                    // Ctrl+A: beginning of line
                    editor.cursor = 0;
                    let rendered = editor.render_line(&prompt);
                    session.data(channel, rendered.into_bytes())?;
                }
                '\x05' => {
                    // Ctrl+E: end of line
                    editor.cursor = editor.chars.len();
                    let rendered = editor.render_line(&prompt);
                    session.data(channel, rendered.into_bytes())?;
                }
                '\x15' => {
                    // Ctrl+U: clear current line
                    editor.chars.clear();
                    editor.cursor = 0;
                    let rendered = editor.render_line(&prompt);
                    session.data(channel, rendered.into_bytes())?;
                }
                '\x0c' => {
                    // Ctrl+L: clear screen and redraw prompt + buffer
                    let rendered = format!("\x1b[2J\x1b[H{}", editor.render_line(&prompt));
                    session.data(channel, rendered.into_bytes())?;
                }
                '\x03' => {
                    // Ctrl+C
                    editor.chars.clear();
                    editor.cursor = 0;
                    editor.history_idx = None;
                    editor.draft.clear();
                    let msg = format!("^C\r\n{prompt}");
                    session.data(channel, msg.into_bytes())?;
                }
                c if !c.is_control() => {
                    let at_end = editor.cursor == editor.chars.len();
                    editor.chars.insert(editor.cursor, c);
                    editor.cursor += 1;
                    if at_end {
                        let mut b = [0u8; 4];
                        let s = c.encode_utf8(&mut b);
                        session.data(channel, s.as_bytes().to_vec())?;
                    } else {
                        let rendered = editor.render_line(&prompt);
                        session.data(channel, rendered.into_bytes())?;
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }
}

// --- Lifecycle Manager ---

struct RunningDemoVps {
    port: u16,
    password: String,
    server_id: Option<String>,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

#[derive(Default)]
pub struct DemoVpsManager {
    inner: Mutex<Option<RunningDemoVps>>,
}

impl DemoVpsManager {
    pub async fn status(&self) -> DemoVpsStatus {
        let guard = self.inner.lock().await;
        match guard.as_ref() {
            Some(r) => DemoVpsStatus {
                running: true,
                host: "127.0.0.1".into(),
                port: r.port,
                username: "root".into(),
                password: r.password.clone(),
                server_id: r.server_id.clone(),
            },
            None => DemoVpsStatus {
                running: false,
                host: "127.0.0.1".into(),
                port: 0,
                username: "root".into(),
                password: String::new(),
                server_id: None,
            },
        }
    }

    pub async fn start(&self, server_id_provider: impl FnOnce(u16, &str) -> AppResult<String>) -> AppResult<DemoVpsStatus> {
        let mut guard = self.inner.lock().await;
        if let Some(existing) = guard.as_ref() {
            return Ok(DemoVpsStatus {
                running: true,
                host: "127.0.0.1".into(),
                port: existing.port,
                username: "root".into(),
                password: existing.password.clone(),
                server_id: existing.server_id.clone(),
            });
        }

        let mut seed = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut seed);
        let kp = Ed25519Keypair::from_seed(&seed);
        let host_key = PrivateKey::new(KeypairData::Ed25519(kp), "nodepilot-demo-host")
            .map_err(|e| AppError::Crypto(format!("Failed to generate demo host key: {e}")))?;

        let mut config = server::Config::default();
        config.auth_rejection_time = Duration::from_millis(50);
        config.auth_rejection_time_initial = Some(Duration::from_millis(10));
        config.keys.push(host_key);
        let config = Arc::new(config);

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| AppError::Io(format!("Failed to bind demo SSH server: {e}")))?;
        let port = listener.local_addr()?.port();
        let password = "nodepilot-demo".to_string();

        let server_id = server_id_provider(port, &password)?;

        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let mut mock_server = MockSshServer {
            state: MockVpsState::new(),
            password: password.clone(),
        };

        tokio::spawn(async move {
            let running = mock_server.run_on_socket(config, &listener);
            let handle = running.handle();
            tokio::spawn(async move {
                let _ = shutdown_rx.await;
                handle.shutdown("Demo VPS stopped".into());
            });
            let _ = running.await;
        });

        *guard = Some(RunningDemoVps {
            port,
            password: password.clone(),
            server_id: Some(server_id.clone()),
            shutdown_tx: Some(shutdown_tx),
        });

        Ok(DemoVpsStatus {
            running: true,
            host: "127.0.0.1".into(),
            port,
            username: "root".into(),
            password,
            server_id: Some(server_id),
        })
    }

    pub async fn stop(&self) -> Option<String> {
        let mut guard = self.inner.lock().await;
        if let Some(mut running) = guard.take() {
            if let Some(tx) = running.shutdown_tx.take() {
                let _ = tx.send(());
            }
            return running.server_id;
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mock_line_editor_navigates_history_with_up_down_and_preserves_draft() {
        let mut ed = MockLineEditor::default();
        ed.record_command("ls -la");
        ed.record_command("docker ps");
        ed.set_line("cat /etc/");

        // Up -> "docker ps" (draft saved)
        ed.in_esc = true;
        ed.push_esc_char('[', "# ");
        let (done, _) = ed.push_esc_char('A', "# ");
        assert!(done);
        assert_eq!(ed.line_string(), "docker ps");

        // Up -> "ls -la"
        ed.in_esc = true;
        ed.push_esc_char('[', "# ");
        ed.push_esc_char('A', "# ");
        assert_eq!(ed.line_string(), "ls -la");

        // Down -> "docker ps"
        ed.in_esc = true;
        ed.push_esc_char('[', "# ");
        ed.push_esc_char('B', "# ");
        assert_eq!(ed.line_string(), "docker ps");

        // Down -> restores unsent draft
        ed.in_esc = true;
        ed.push_esc_char('[', "# ");
        ed.push_esc_char('B', "# ");
        assert_eq!(ed.line_string(), "cat /etc/");
    }

    #[test]
    fn mock_line_editor_ignores_bracketed_paste_markers() {
        let mut ed = MockLineEditor::default();
        ed.in_esc = true;
        for ch in ['[', '2', '0', '0', '~'] {
            ed.push_esc_char(ch, "# ");
        }
        assert!(!ed.in_esc);
        assert_eq!(ed.line_string(), "");
    }
}
