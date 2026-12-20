# Hostdeck

**English** | [Tiếng Việt](README.vi.md)

Desktop Linux VPS manager for Windows. Runs locally with no cloud sync and no required server agent.

![Hostdeck Overview](docs/screenshots/01-dashboard-dark.png)

<details>
<summary>Light mode preview</summary>

![Hostdeck Light Mode](docs/screenshots/02-dashboard-light.png)

</details>

## Download & Requirements

- **OS**: Windows 10 / 11 (64-bit, Microsoft Edge WebView2 included).
- **Install**: Download `hostdeck-v1.1.0-windows-x64.zip` from [Releases](https://github.com/ttkienn/hostdeck/releases), extract it, and run `hostdeck.exe` (keep `WebView2Loader.dll` in the same folder).
- **Supported VPS**: Any Linux server (Ubuntu, Debian, CentOS, Rocky, AlmaLinux, Alpine, etc.) accessible over SSH (Password, Private Key, Ed25519, or ProxyJump/Bastion).
- **UI**: English / Vietnamese, Dark / Light theme, one-click Hide IP toggle for screenshots.

## How It Works

![How Hostdeck Works](docs/architecture.en.png)

## Features

### Monitoring & SSH Terminal
- Agentless SSH metrics: total & per-core CPU, RAM/Cache/Swap, disk usage, network RX/TX, top processes, and local history charts (15m / 1h / 6h / 24h).
- Multi-tab SSH terminal with horizontal/vertical split, search, saved command snippets, and multi-VPS broadcast / batch execution.
- Quick server import from local `~/.ssh/config` or by pasting a full `ssh -i ~/.ssh/key root@host -p 2222` command.
- Quick search (`Ctrl+K`) and optional **System Tray** mode on close to keep SSH Tunnels and the MCP server running in the background.

### Dual-Pane SFTP, Inline Editor & Time Machine
- Side-by-side Windows and VPS file browsers, drag-and-drop file/folder uploads from Explorer, downloads, `chmod`, and hidden file toggle.
- Click config files to edit them directly inside the app.
- Automatically snapshots the previous version before every save so you can diff and roll back in one click.

![SFTP File Manager](docs/screenshots/03-sftp-files.png)

### Docker & Docker Compose
- Manage containers (start, stop, restart, remove, CPU/RAM stats), images (pull, remove, prune), volumes, networks, and Compose stacks.
- Live log viewer with filter, inline `exec`, and interactive container shell in a terminal tab.

![Docker Manager](docs/screenshots/04-docker.png)

### Cloudflare Tunnel & Nginx
- **Cloudflare Tunnel**: Detects `cloudflared` (Zero Trust Dashboard token mode, local `config.yml`, or Docker container), shows active Edge POPs, ingress routes, token updates, and live logs.
- **Nginx & SSL**: Create, toggle, and delete reverse proxy sites (`nginx -t` validated before reload with rollback on failure) and manage Let's Encrypt certificates via Certbot.

![Cloudflare Tunnel](docs/screenshots/05-cloudflare-tunnel.png)

### PM2 & Systemd Services
- **PM2**: Lists Node.js / Next.js apps (status, cluster/fork mode, CPU, RAM, uptime, restarts) with `reload`, `restart`, `stop`, `start`, logs, and `flush`.
- **Systemd & Logs**: Control Linux services, view unit files (`systemctl cat`), and query/filter `journalctl` logs.

![PM2 Manager](docs/screenshots/07-pm2.png)

### Open Ports & SSH Local Port Forwarding
- Scans listening TCP/UDP sockets (`ss -tulpn`), flags public `0.0.0.0` vs local `127.0.0.1` bindings, and checks UFW rule status.
- One-click SSH local port forwarding presets for **MySQL** (`127.0.0.1:3307 -> 3306`), **PostgreSQL** (`5433 -> 5432`), **Redis** (`6380 -> 6379`), **MongoDB** (`27018 -> 27017`), or custom ports for DBeaver / TablePlus without exposing database ports publicly.

![SSH Local Port Forwarding](docs/screenshots/08-ssh-tunnel.png)

### UFW Firewall & Fail2ban
- Manage UFW rules (Allow / Deny / Limit) with a **60-second auto-rollback** timer if unconfirmed to avoid locking yourself out of SSH.
- Inspect Fail2ban jails, ban or unban IPs directly, and run basic SSH/firewall security checks.

![UFW Firewall and Fail2ban](docs/screenshots/06-firewall.png)

### Cron, Packages, Backups & Playbooks
- Edit and test `crontab` entries, check `apt`/`dnf`/`yum`/`apk` updates, drill down disk usage (`du`), set hostname/timezone, and create swapfiles.
- Configure directory (`tar.gz`) or database backups (PostgreSQL, MySQL, MongoDB, including Docker containers) with optional `rclone` sync and restore.
- Built-in one-click playbooks for common setup tasks (disk cleanup, 2 GB swapfile, top 15 largest directories, install Docker, `cloudflared`, or PM2).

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
| `Read-only` | 13 | Read-only access to metrics, logs, Docker, PM2, Cloudflare Tunnel, open ports, and SFTP reads. |
| `Ask each` | 16 | Adds `exec_command`, `sftp_write_file`, and `pm2_action`. Every call opens an approval dialog in Hostdeck before running. |
| `Full exec` | 16 | Runs write tools directly without prompting. |

- **Command Guard** (always active): blocks destructive commands (`rm -rf /`, `rm -fr /*`, `mkfs`, `dd` writing to `/dev/*`, `shutdown`/`reboot`/`poweroff`, fork bombs).
- **Time Machine Rollback**: every `sftp_write_file` call saves a backup first, with a `Rollback` button inside the MCP call history.

<details>
<summary>List of 16 MCP Tools</summary>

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
| `pm2_action` | Write | `reload` / `restart` / `stop` / `start` / `flush` a PM2 app |
| `sftp_write_file` | Write | Write a file (auto Time Machine backup before save) |
| `exec_command` | Write | Run a shell command over SSH (checked by Command Guard) |

</details>

---

## Storage & Security

- **Data file**: `%APPDATA%\com.nodepilot.app\nodepilot.db`
- **Local encryption**: SSH passwords, private keys, MCP Bearer Token, and alert webhooks are encrypted with your master password and wiped from memory when locked.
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

# 3. Run Rust test suite (18 tests: Vault, SSH, PM2, MCP Server, Command Guard, E2E)
cd src-tauri
cargo test

# 4. Build portable .exe (embeds frontend dist/)
cd ..
npm run build
cd src-tauri
cargo build --release --features tauri/custom-protocol --bin nodepilot
```

The compiled executable is at `src-tauri/target/release/nodepilot.exe`. For Windows installers (`.msi` / NSIS), run `npm run tauri:build`.

---

## Author

- **Thiệu Trung Kiên**
- GitHub: [github.com/ttkienn](https://github.com/ttkienn)
- Facebook: [facebook.com/ttkiennn](https://www.facebook.com/ttkiennn/)
