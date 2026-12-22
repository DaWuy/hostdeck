# Hostdeck

**English** | [Tiếng Việt](README.vi.md)

Desktop Linux VPS manager. Runs locally with no cloud sync and no required server agent.

![Hostdeck Overview](docs/screenshots/01-dashboard-dark.png)

<details>
<summary>Light mode preview</summary>

![Hostdeck Light Mode](docs/screenshots/02-dashboard-light.png)

</details>

## Download & Requirements

- **OS**: Windows 10 / 11 (64-bit), macOS (`.dmg`), and Linux (`.deb` / `.AppImage`).
- **Install**: Download `hostdeck-portable-x64.exe` (single portable file on Windows) or platform installers from [Releases](https://github.com/ttkienn/hostdeck/releases).
- **Supported VPS**: Any Linux server (Ubuntu, Debian, CentOS, Rocky, AlmaLinux, Alpine, etc.) accessible over SSH (Password, OpenSSH / PuTTY `.ppk` key, Ed25519, ProxyJump/Bastion, or Cloudflare Access SSH).
- **UI**: English / Vietnamese, Dark / Light theme, one-click Hide IP toggle for screenshots, and Production Safe Mode (Read-only lock).

## Features

| Feature | Status | Details |
| --- | :---: | --- |
| **SSH Vault & Import** | ✅ | Password, OpenSSH & PuTTY `.ppk`, ProxyJump/Bastion, Cloudflare Access SSH (`cloudflared`), `~/.ssh/config` import, Auto-Connect on unlock, TOFU |
| **Monitoring & History Charts** | ✅ | Live fleet CPU/RAM/Disk polling, agentless Network RX/TX and 15m / 1h / 6h / 24h history |
| **Process Manager** | ✅ | Search/filter live processes and send `SIGTERM` / `SIGKILL` |
| **Multi-Tab SSH Terminal** | ✅ | Auto-switch on server click, tab context menu, horizontal/vertical split, `{{var}}` snippets, session log recording |
| **Multi-VPS Broadcast & Batch** | ✅ | Run commands across multiple servers simultaneously |
| **Dual-Pane SFTP & Editor** | ✅ | Editable Local & VPS path bars, drag-and-drop upload, `chmod`, extract/compress, Time Machine rollback |
| **`.env` Editor, Grep, Sync & Diff** | ✅ | Masked `.env` table, remote `grep`, Local → VPS folder sync, cross-VPS file diff |
| **Database Studio** | ✅ | MySQL/MariaDB, PostgreSQL & Redis (host/Docker), auto-detect, Data Grid, inline edit, DDL, SQL Console, CSV/JSON/SQL dump |
| **Docker & Compose** | ✅ | Containers, Images, Volumes, Networks, Compose stacks, live logs, `exec` & container shell |
| **Cloudflare Tunnel** | ✅ | `cloudflared` (Token / `config.yml` / Docker), Edge POPs, ingress routes & logs |
| **Nginx, Caddy & SSL** | ✅ | Reverse proxy (`nginx -t` + rollback), Let's Encrypt Certbot, `Caddyfile` validate & reload |
| **Tailscale & WireGuard** | ✅ | Mesh peer status, interfaces & handshake inspection |
| **PM2, Systemd & Multi-Log** | ✅ | PM2 controls & logs, systemd units, side-by-side dual-pane log tail (`journalctl`/PM2/Docker/`cloudflared`) |
| **Git Deploy, Uptime & Notes** | ✅ | 1-click Git deploy, HTTP/SSL expiry monitor, encrypted per-server runbook notes |
| **Local PC Backups & Restore** | ✅ | Auto-pull MySQL/PostgreSQL/MongoDB & folder backups straight to a local PC folder + direct restore |
| **UFW Firewall & Active Connections** | ✅ | 60s anti-lockout auto-rollback, top-IP connection aggregator (DDoS) & 1-click UFW block |
| **Fail2ban, Users & SSHD Hardening** | ✅ | Ban/unban IPs, Linux users, `authorized_keys` editor, `last` login log, SSHD config (`sshd -t`) |
| **Open Ports & SSH Port Forwarding** | ✅ | Listening port scan (`ss -tulpn`) & 1-click local tunnel presets for DBs |
| **Cron, Packages & Playbooks** | ✅ | `crontab` editor, `apt`/`dnf`/`yum`/`apk` updates, disk analyzer (`du`), hostname/timezone/swap, playbooks |
| **Local MCP Server** | ✅ | 17 tools for Cursor / Antigravity / Claude (`db_query_readonly`), approval modal, wildcard Auto-Approve & Command Guard |
| **Privacy & Safety Controls** | ✅ | Production Safe Mode (Read-only lock), Hide IP toggle, auto-lock, `.npvault` export/import, System Tray, update check |

## How It Works

![How Hostdeck Works](docs/architecture.en.png)

## Feature Walkthrough

### Monitoring, Processes & SSH Terminal
- Agentless SSH metrics with local history charts (15m / 1h / 6h / 24h) and a searchable Process Manager (`SIGTERM` / `SIGKILL`).
- Multi-tab SSH terminal that automatically switches (or opens) the matching shell when you click another server, supports horizontal/vertical split, `{{var}}` snippet templates, optional session log recording, and multi-VPS broadcast / batch execution.
- Quick server import from local `~/.ssh/config` or by pasting a full `ssh -i ~/.ssh/key root@host -p 2222` command.
- Quick search (`Ctrl+K`), **Production Safe Mode** (the backend refuses server-changing actions, MCP write tools included; the interactive terminal stays usable), and optional **System Tray** mode on close to keep SSH Tunnels and the MCP server running in the background.

### Dual-Pane SFTP, `.env` Editor & Time Machine
- Side-by-side local and VPS file browsers with editable path bars on both panes, drag-and-drop file/folder uploads, downloads, `chmod`, extract (`.zip`/`.tar.gz`/`.tgz`/`.tar.xz`), and compress (`.tar.gz`).
- Inline code editor with automatic **Time Machine** snapshots before every save, **masked `.env` table editor** (`••••` toggle per value), **cross-VPS file diff**, remote **`grep`** text search, and **Local → VPS folder sync**.

![SFTP File Manager](docs/screenshots/03-sftp-files.png)

### Database Studio (MySQL / PostgreSQL / Redis)
- Auto-detects running MySQL/MariaDB, PostgreSQL, and Redis services (both host ports and Docker containers) and stores encrypted connection profiles per VPS.
- Paginated, sortable, filterable Data Grid with read-only guard, inline cell editing, Insert/Delete rows, JSON Row Inspector, Structure/Indexes/DDL viewer, SQL Console (`Ctrl+Enter` + query history), Redis key editor/CLI, and export to **CSV / JSON / SQL `INSERT` / full `.sql` dump**.

![Database Studio](docs/screenshots/11-database-studio.png)

### Docker & Docker Compose
- Manage containers (start, stop, restart, remove, CPU/RAM stats), images (pull, remove, prune), volumes, networks, and Compose stacks.
- Live log viewer with filter, inline `exec`, and interactive container shell in a terminal tab.

![Docker Manager](docs/screenshots/04-docker.png)

### Cloudflare Tunnel, Nginx, Caddy & VPN
- **Cloudflare Tunnel**: Detects `cloudflared` (Zero Trust Dashboard token mode, local `config.yml`, or Docker container), shows active Edge POPs, ingress routes, token updates, and live logs.
- **Nginx & SSL**: Create, toggle, and delete reverse proxy sites (`nginx -t` validated before reload with rollback on failure) and manage Let's Encrypt certificates via Certbot.
- **Caddy & VPN**: Edit and validate `Caddyfile` with automatic reload, plus inspect Tailscale peers and WireGuard interfaces.

![Cloudflare Tunnel](docs/screenshots/05-cloudflare-tunnel.png)

### Deploy, Uptime & Encrypted Runbook Notes
- **Git Deploy**: Save repo path, branch, and build/reload command per server; check `git status` and deploy in one click.
- **HTTP Uptime**: Track status codes, response latency, and remaining SSL certificate days.
- **Runbook Notes**: Store per-server operational notes encrypted in your local vault.

![Deploy and Uptime](docs/screenshots/12-deploy-uptime.png)

### Local PC Backups & Restore
- Configure folder (`tar.gz`) or database backups (MySQL, PostgreSQL, MongoDB — host or Docker) and automatically stream finished archives straight to a chosen folder on your PC (organized per VPS with auto-pruning).
- Browse local archives, open them directly in Explorer/Finder, or **restore directly from a local backup file** on your computer.

![Local PC Backups](docs/screenshots/13-local-backup.png)

### PM2, Systemd & Multi-Log Tail
- **PM2**: Lists Node.js / Next.js apps (status, cluster/fork mode, CPU, RAM, uptime, restarts) with `reload`, `restart`, `stop`, `start`, logs, and `flush`.
- **Systemd & Multi-Log**: Control Linux services, view unit files (`systemctl cat`), filter `journalctl`, and watch two log sources (`journalctl`, PM2, Docker, `cloudflared`) side by side.

![PM2 Manager](docs/screenshots/07-pm2.png)

### Open Ports & SSH Local Port Forwarding
- Scans listening TCP/UDP sockets (`ss -tulpn`), flags public `0.0.0.0` vs local `127.0.0.1` bindings, and checks UFW rule status.
- One-click SSH local port forwarding presets for **MySQL**, **PostgreSQL**, **Redis**, **MongoDB**, or custom ports without exposing database ports publicly.

![SSH Local Port Forwarding](docs/screenshots/08-ssh-tunnel.png)

### Firewall, DDoS Connections, Users & SSHD Hardening
- Manage UFW rules (Allow / Deny / Limit) with a **60-second auto-rollback** timer to avoid locking yourself out of SSH.
- **Active Connections**: Aggregates top remote IPs (`ss -ntu`) with 1-click UFW blocking.
- **Fail2ban, Users & SSHD**: Ban/unban Fail2ban IPs, inspect Linux users, edit `~/.ssh/authorized_keys`, review `last` logins, and apply SSHD hardening validated by `sshd -t`.

![UFW Firewall and Fail2ban](docs/screenshots/06-firewall.png)

### Cron, Packages & Playbooks
- Edit and test `crontab` entries, check `apt`/`dnf`/`yum`/`apk` updates, drill down disk usage (`du`), set hostname/timezone, create swapfiles, and run built-in setup playbooks.

![Playbooks](docs/screenshots/10-playbooks.png)

---

## Local MCP Server (Cursor / Antigravity / Claude)

Hostdeck includes a local MCP server (default port `39281`), protected by a persistent `Bearer Token` stored in your encrypted vault.

![Local MCP Server](docs/screenshots/09-mcp-server.png)

### Client Config

**Antigravity (`mcp_config.json`) / Cursor (`.cursor/mcp.json`)**:
```json
{
  "mcpServers": {
    "hostdeck": {
      "url": "http://127.0.0.1:39281/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN_FROM_APP>"
      }
    }
  }
}
```

**Claude Code**:
```bash
claude mcp add --transport http hostdeck http://127.0.0.1:39281/mcp --header "Authorization: Bearer <TOKEN_FROM_APP>"
```

**Claude Desktop (`claude_desktop_config.json`, requires Node.js)**:
```json
{
  "mcpServers": {
    "hostdeck": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://127.0.0.1:39281/mcp",
        "--header",
        "Authorization: Bearer <TOKEN_FROM_APP>"
      ]
    }
  }
}
```

### Permission Modes & Safeguards

| Mode | Tools | Behavior |
| --- | --- | --- |
| `Read-only` | 14 | Read-only access to metrics, logs, Docker, PM2, Cloudflare Tunnel, open ports, SFTP reads, and read-only SQL/Redis queries (`db_query_readonly`). |
| `Ask each` | 17 | Adds `exec_command`, `sftp_write_file`, and `pm2_action`. Prompts for approval before running, with optional wildcard **Auto-Approve Rules** (e.g. `pm2 reload *`). |
| `Full exec` | 17 | Runs write tools directly without prompting. |

- **Command Guard** (always active): blocks destructive commands (`rm -rf /`, `rm -fr /*`, `mkfs`, `dd` writing to `/dev/*`, `shutdown`/`reboot`/`poweroff`, fork bombs, recursive delete/chmod/chown of system directories). It catches accidents, it is not a sandbox: keep **Ask** mode on for agents you do not fully trust.
- **Time Machine Rollback**: every `sftp_write_file` call saves a backup first, with a `Rollback` button inside the MCP call history.

<details>
<summary>List of 17 MCP Tools</summary>

| Tool | Type | Description |
| --- | --- | --- |
| `list_servers` | Read | List saved VPS servers and connection status |
| `connect_server` | Read | Open an SSH connection (with TOFU host key verification) |
| `get_metrics` | Read | Read CPU, RAM, disk, network, and top processes |
| `read_logs` | Read | Read failed systemd units and recent `journalctl` entries |
| `list_services` | Read | List and filter systemd services |
| `pm2_list` | Read | List PM2 processes |
| `pm2_logs` | Read | Read recent logs of a PM2 app |
| `docker_overview` | Read | Inspect containers, images, volumes, and Compose stacks |
| `docker_logs` | Read | Read Docker container logs |
| `cf_tunnel_status` | Read | Inspect Cloudflare Tunnel status, Edge POPs, and routes |
| `list_ports` | Read | List open TCP/UDP ports (`ss -tulpn`) |
| `sftp_list_dir` | Read | List directory contents on a VPS |
| `sftp_read_file` | Read | Read a text or config file |
| `db_query_readonly` | Read | Run read-only SQL (`SELECT`/`SHOW`/`EXPLAIN`) or Redis read commands |
| `pm2_action` | Write | `reload` / `restart` / `stop` / `start` / `flush` a PM2 app |
| `sftp_write_file` | Write | Write a file (auto Time Machine backup before save) |
| `exec_command` | Write | Run a shell command over SSH (checked by Command Guard) |

</details>

---

## Storage & Security

- **Data file**: `%APPDATA%\com.dawuy.hostdeck\nodepilot.db`
- **Local encryption**: SSH passwords, private keys, DB connection passwords, runbook notes, Time Machine snapshots, MCP Bearer Token, and alert webhooks are encrypted with your master password and wiped from memory when locked.
- **Host key verification**: TOFU (Trust On First Use) alerts you immediately if a server's SSH fingerprint changes.
- **Auto-lock**: Locks the vault and closes active SSH sessions after inactivity (15 minutes by default, configurable in Settings).
- **Backup & transfer**: Export/import all vault data as a password-protected `.npvault` file in **Settings**.
- **Forgot master password**: There is no recovery backdoor. Delete `nodepilot.db` at the path above to reset and create a new vault.

---

## Build from Source

Requires **Node.js 20+** and **Rust stable** (MSVC or GNU `w64devkit`).

```powershell
# 1. Install frontend dependencies
npm install

# 2. Run in development mode
npm run tauri:dev

# 3. Run Rust test suite (63 tests: Vault, SSH, PPK, Cloudflare Access, DB, Backup, PM2, MCP Server, Command Guard, E2E)
cd src-tauri
cargo test

# 4. Build portable .exe (embeds frontend dist/)
cd ..
npm run build
cd src-tauri
cargo build --release --features tauri/custom-protocol --bin nodepilot
```

The compiled executable is at `src-tauri/target/release/nodepilot.exe`. For installers (`.msi` / NSIS / `.dmg` / `.deb` / `.AppImage`), run `npm run tauri:build`.

---

## Author

- **Thiệu Trung Kiên**
- GitHub: [github.com/ttkienn](https://github.com/ttkienn)
- Facebook: [facebook.com/ttkiennn](https://www.facebook.com/ttkiennn/)
