# Hostdeck

[English](README.md) | **Tiếng Việt**

Ứng dụng desktop quản lý VPS Linux. Chạy cục bộ 100%, không cần cài agent lên server, không đồng bộ cloud.

![Hostdeck Overview](docs/screenshots/01-dashboard-dark.png)

<details>
<summary>Giao diện chế độ Sáng (Clean Light)</summary>

![Hostdeck Light Mode](docs/screenshots/02-dashboard-light.png)

</details>

## Tải về & Yêu cầu

- **Hệ điều hành**: Windows 10 / 11 (64-bit), macOS (`.dmg`) và Linux (`.deb` / `.AppImage`).
- **Cài đặt**: Tải bản chạy trực tiếp 1 file `hostdeck-portable-x64.exe` hoặc bộ cài cho hệ điều hành của bạn tại mục [Releases](https://github.com/ttkienn/hostdeck/releases).
- **VPS hỗ trợ**: Mọi máy chủ Linux (Ubuntu, Debian, CentOS, Rocky, AlmaLinux, Alpine...) kết nối qua SSH (Password, Private Key, Ed25519 hoặc ProxyJump/Bastion).
- **Giao diện**: Tiếng Việt / English, chế độ Tối / Sáng, nút che IP khi chụp màn hình và chế độ **Safe Mode (Chỉ đọc)** khóa thao tác nguy hiểm.

## Bảng tính năng đã có

| Nhóm chức năng | Tính năng chi tiết |
| --- | --- |
| **Giám sát & Tiến trình** | Đọc thông số qua SSH không cần agent (CPU tổng & từng core, RAM/Cache/Swap, ổ đĩa, mạng RX/TX), biểu đồ lịch sử (15m / 1h / 6h / 24h), lọc và dừng tiến trình (`SIGTERM` / `SIGKILL`). |
| **Terminal SSH** | Đa tab tự chuyển (hoặc tự mở) shell khi bấm đổi VPS, chia đôi ngang/dọc, tìm kiếm, lệnh mẫu có biến `{{var}}`, ghi log phiên về máy và chạy lệnh đồng loạt nhiều VPS (Broadcast / Batch). |
| **SFTP & Sửa tệp** | Duyệt 2 khung Máy tính / VPS có ô nhập đường dẫn trực tiếp, kéo thả tệp/thư mục, trình sửa bảng `.env` che giá trị, tìm chữ (`grep`), đồng bộ thư mục Máy → VPS, giải nén/nén (`.zip`/`.tar.gz`), so sánh tệp giữa 2 VPS và Time Machine khôi phục bản cũ. |
| **Database Studio** | Quản trị MySQL / MariaDB, PostgreSQL và Redis qua SSH (cả trên host và Docker), tự quét DB đang chạy, lưu kết nối mã hóa, lưới dữ liệu phân trang/sắp xếp/lọc, sửa trực tiếp ô, xem chi tiết dòng JSON, xem Cấu trúc/Index/DDL, SQL Console có lịch sử và xuất CSV/JSON/SQL dump. |
| **Docker & Compose** | Quản lý Containers (Start, Stop, Restart, Remove, CPU/RAM), Images, Volumes, Networks, Compose Stacks, xem & lọc log, chạy `exec` và mở shell container. |
| **Proxy, Tunnel & VPN** | Cloudflare Tunnel (`cloudflared` Token / `config.yml` / Docker, Edge POP, Ingress Routes, log), Nginx reverse proxy (`nginx -t` + rollback) & SSL Certbot, Caddy (`Caddyfile` kiểm tra & reload), trạng thái Tailscale & WireGuard. |
| **Dịch vụ & Gộp Log** | Quản lý ứng dụng PM2 (`reload`, `restart`, `stop`, `start`, `flush`, log), quản lý Systemd & `journalctl`, kèm chế độ **Gộp Log** xem song song 2 nguồn (`journalctl`, PM2, Docker, `cloudflared`). |
| **Deploy, Uptime & Ghi chú** | Git Deploy 1 chạm (`pull` + build + reload), kiểm tra Uptime HTTP & hạn SSL, ghi chú vận hành (Runbook) riêng cho từng VPS được mã hóa trong két. |
| **Sao lưu về máy (Local)** | Sao lưu MySQL, PostgreSQL, MongoDB (host hoặc Docker) và thư mục (`tar.gz`), tự động tải thẳng về thư mục trên máy tính theo từng VPS (tự dọn bản cũ), và khôi phục trực tiếp từ tệp trên máy. |
| **Tường lửa & Bảo mật** | Luật UFW có tự hoàn tác sau 60 giây chống khóa SSH, gom IP kết nối nhiều (**Kết nối / DDoS** + chặn UFW 1 chạm), Fail2ban, quản lý User Linux & `authorized_keys`, lịch sử đăng nhập `last` và cấu hình SSHD có kiểm tra `sshd -t`. |
| **Cổng mở, Cron & Công thức** | Quét cổng mở (`ss -tulpn`), mở SSH Local Port Forward 1 chạm (MySQL/Postgres/Redis/MongoDB), sửa `crontab`, kiểm tra cập nhật gói, phân tích dung lượng (`du`), đổi hostname/timezone/swap và bộ công thức cài đặt nhanh. |
| **MCP Server cục bộ** | Tích hợp sẵn MCP Server cho Cursor, Antigravity & Claude (14 tool chỉ đọc / 17 tool đầy đủ gồm `db_query_readonly`), hộp thoại duyệt lệnh, **Quy tắc tự duyệt** theo wildcard, Command Guard và Time Machine Rollback. |
| **Két mã hóa & An toàn** | Lưu cục bộ trong SQLite mã hóa bằng mật khẩu chủ, xác thực host key TOFU, chế độ **Safe Mode**, tự khóa khi rảnh, xuất/nhập két `.npvault`, thu gọn xuống System Tray và tự kiểm tra bản cập nhật mới. |

## Sơ đồ hoạt động

![Sơ đồ hoạt động Hostdeck](docs/architecture.png)

## Chi tiết các chức năng chính

### Giám sát tài nguyên, Tiến trình & SSH Terminal
- Đọc trực tiếp qua SSH (không cần cài agent): CPU, RAM, ổ đĩa, lưu lượng mạng, biểu đồ lịch sử (15m / 1h / 6h / 24h) và cửa sổ quản lý **Tiến trình** để tìm kiếm và dừng (`SIGTERM` / `SIGKILL`).
- Terminal SSH nhiều tab **tự động chuyển (hoặc mở mới) shell** khi bạn bấm chọn VPS khác ở thanh bên trái, hỗ trợ chia đôi ngang/dọc, lệnh mẫu có tham số `{{var}}`, ghi log phiên về máy và chạy lệnh đồng loạt nhiều VPS.
- Nhập VPS nhanh từ `~/.ssh/config` hoặc dán trực tiếp lệnh `ssh -i ~/.ssh/key root@host -p 2222`.
- Tìm nhanh bằng `Ctrl+K`, nút **Safe Mode (Chỉ đọc)** chặn các thao tác nguy hiểm, và tùy chọn thu gọn xuống **System Tray** để giữ SSH Tunnel và MCP Server chạy nền.

### SFTP 2 khung, Sửa `.env` & Time Machine
- Duyệt song song thư mục Máy tính và VPS có **ô nhập đường dẫn trực tiếp** ở cả 2 khung, kéo thả tệp/thư mục để tải lên, tải xuống, đổi quyền `chmod`, giải nén (`.zip`/`.tar.gz`/`.tgz`/`.tar.xz`) và nén `.tar.gz`.
- Trình sửa tệp tích hợp **Time Machine** tự lưu bản cũ trước khi ghi, **trình sửa bảng `.env` che giá trị** (`••••`), **so sánh tệp giữa 2 VPS**, tìm chữ trong tệp (`grep`) và **đồng bộ thư mục Máy → VPS**.

![SFTP File Manager](docs/screenshots/03-sftp-files.png)

### Database Studio (MySQL / PostgreSQL / Redis)
- **Tự quét DB trên VPS** (dò container Docker và dịch vụ trên cổng `3306 / 5432 / 6379`) và lưu cấu hình kết nối mã hóa riêng cho từng máy chủ.
- Lưới dữ liệu hỗ trợ phân trang, sắp xếp ASC/DESC, lọc cột, nháy đúp sửa trực tiếp ô, thêm/xóa dòng, xem chi tiết dòng JSON, xem **Cấu trúc / Chỉ mục / DDL**, **SQL Console** (`Ctrl+Enter` + lịch sử câu lệnh), trình quản lý **Redis key & CLI**, và xuất **CSV / JSON / SQL `INSERT` / Dump `.sql`**.

![Database Studio](docs/screenshots/11-database-studio.png)

### Docker & Docker Compose
- Quản lý Containers (Start, Stop, Restart, Remove, CPU/RAM), Images (Pull, Remove, Prune), Volumes, Networks và Compose Stacks.
- Xem log trực tiếp, lọc log, chạy lệnh `exec` hoặc mở shell tương tác ngay trong tab Terminal.

![Docker Manager](docs/screenshots/04-docker.png)

### Cloudflare Tunnel, Nginx, Caddy & VPN
- **Cloudflare Tunnel**: Tự nhận diện `cloudflared` (chế độ Token, `config.yml` hoặc Docker), hiển thị Edge POP, Ingress Routes, đổi token và đọc log.
- **Nginx & SSL**: Tạo/bật/tắt site reverse proxy (kiểm tra `nginx -t` trước khi reload, tự hoàn tác nếu lỗi) và cấp/gia hạn SSL Let's Encrypt qua Certbot.
- **Caddy & VPN**: Sửa và kiểm tra `Caddyfile` kèm reload, theo dõi trạng thái Tailscale và WireGuard.

![Cloudflare Tunnel](docs/screenshots/05-cloudflare-tunnel.png)

### Deploy, Uptime & Ghi chú VPS mã hóa
- **Git Deploy**: Lưu đường dẫn repo, nhánh và lệnh build/reload; kiểm tra `git status` và bấm Deploy 1 chạm.
- **Uptime HTTP**: Theo dõi mã phản hồi, độ trễ (ms) và số ngày còn hạn SSL.
- **Ghi chú VPS**: Lưu hướng dẫn vận hành (Runbook) riêng cho từng máy chủ, mã hóa cục bộ trong két.

![Deploy và Uptime](docs/screenshots/12-deploy-uptime.png)

### Sao lưu trực tiếp về máy tính (Local)
- Tạo tác vụ sao lưu thư mục (`tar.gz`) hoặc Database (MySQL, PostgreSQL, MongoDB — cả trong Docker) và **tự động tải thẳng bản sao lưu về thư mục trên máy tính** theo từng VPS (tự dọn bản cũ theo giới hạn giữ lại).
- Duyệt các bản sao lưu đã tải về trong tab **Trên máy**, mở trực tiếp bằng Explorer hoặc **khôi phục ngược từ tệp trên máy lên VPS**.

![Sao lưu về máy tính](docs/screenshots/13-local-backup.png)

### PM2, Systemd & Gộp Log
- **PM2**: Liệt kê tiến trình Node.js/Next.js (trạng thái, cluster/fork, CPU, RAM, uptime, restart), hỗ trợ `reload`, `restart`, `stop`, `start`, xem log và `flush`.
- **Systemd & Gộp Log**: Quản lý unit systemd, xem file cấu hình (`systemctl cat`), lọc `journalctl`, và xem song song 2 luồng log (`journalctl`, PM2, Docker, `cloudflared`).

![PM2 Manager](docs/screenshots/07-pm2.png)

### Cổng mở & SSH Local Port Forwarding
- Quét cổng TCP/UDP (`ss -tulpn`), phân biệt cổng mở ra `0.0.0.0` (Public) và `127.0.0.1` (Localhost), đối chiếu trực tiếp với UFW.
- Mở SSH Local Port Forward 1 chạm cho **MySQL**, **PostgreSQL**, **Redis**, **MongoDB** hoặc cổng tùy chọn mà không cần mở cổng DB ra ngoài.

![SSH Local Port Forwarding](docs/screenshots/08-ssh-tunnel.png)

### Tường lửa, Kết nối DDoS, User & SSHD
- Quản lý luật UFW (Allow / Deny / Limit), tự động hoàn tác sau **60 giây** nếu không bấm xác nhận để tránh khóa nhầm SSH.
- **Kết nối (DDoS)**: Gom nhóm IP đang mở nhiều kết nối nhất (`ss -ntu`) kèm nút chặn UFW 1 chạm.
- **Fail2ban, User & SSHD**: Chặn/gỡ IP Fail2ban, xem user Linux, sửa `~/.ssh/authorized_keys`, xem lịch sử đăng nhập `last` và cấu hình SSHD có kiểm tra `sshd -t`.

![UFW Firewall and Fail2ban](docs/screenshots/06-firewall.png)

### Cron, Gói cập nhật & Playbooks
- Tạo/sửa/chạy thử `crontab`, kiểm tra bản vá `apt`/`dnf`/`yum`/`apk`, phân tích dung lượng thư mục (`du`), đổi hostname/timezone, tạo swapfile và chạy các công thức cài đặt nhanh.

![Playbooks](docs/screenshots/10-playbooks.png)

---

## Kết nối MCP Server (Cursor / Antigravity / Claude)

Hostdeck tích hợp sẵn MCP Server cục bộ (mặc định cổng `39281`), xác thực bằng `Bearer Token` lưu cố định trong két mã hóa.

![Local MCP Server](docs/screenshots/09-mcp-server.png)

### Cấu hình Client

**Antigravity (`mcp_config.json`) / Cursor (`.cursor/mcp.json`)**:
```json
{
  "mcpServers": {
    "hostdeck": {
      "url": "http://127.0.0.1:39281/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN_TRONG_APP>"
      }
    }
  }
}
```

**Claude Code**:
```bash
claude mcp add --transport http hostdeck http://127.0.0.1:39281/mcp --header "Authorization: Bearer <TOKEN_TRONG_APP>"
```

**Claude Desktop (`claude_desktop_config.json`, yêu cầu Node.js)**:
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
        "Authorization: Bearer <TOKEN_TRONG_APP>"
      ]
    }
  }
}
```

### Phân quyền & Cơ chế bảo vệ

| Chế độ | Số tool | Hành vi |
| --- | --- | --- |
| `Chỉ đọc` (Read-only) | 14 | Chỉ cho đọc thông số VPS, log, Docker, PM2, Cloudflare Tunnel, cổng mở, danh sách/nội dung file và truy vấn DB chỉ đọc (`db_query_readonly`). |
| `Hỏi xác nhận` (Ask) | 17 | Mở thêm `exec_command`, `sftp_write_file`, `pm2_action`. Mỗi lần AI gọi sẽ bật hộp thoại duyệt, hỗ trợ **Quy tắc tự duyệt** theo mẫu wildcard (vd: `pm2 reload *`). |
| `Chạy lệnh` (Full) | 17 | Tự thực thi không bật hộp thoại duyệt. |

- **Command Guard** (luôn bật ở mọi chế độ): chặn cứng các lệnh phá hủy (`rm -rf /`, `rm -fr /*`, `mkfs`, `dd` ghi trực tiếp `/dev/*`, `shutdown`/`reboot`/`poweroff`, fork bomb).
- **Time Machine Rollback**: mọi file AI sửa qua `sftp_write_file` đều tự chụp bản cũ trước khi ghi; có nút `Rollback` trực tiếp trong lịch sử gọi MCP.

<details>
<summary>Danh sách 17 MCP Tools</summary>

| Tool | Loại | Chức năng |
| --- | --- | --- |
| `list_servers` | Read | Liệt kê danh sách VPS và trạng thái kết nối |
| `connect_server` | Read | Mở kết nối SSH tới VPS (kiểm tra host key TOFU) |
| `get_metrics` | Read | Đọc CPU, RAM, ổ đĩa, mạng và tiến trình |
| `read_logs` | Read | Đọc dịch vụ lỗi và log `journalctl` gần nhất |
| `list_services` | Read | Liệt kê và lọc dịch vụ systemd |
| `pm2_list` | Read | Xem danh sách tiến trình PM2 |
| `pm2_logs` | Read | Đọc log của ứng dụng PM2 |
| `docker_overview` | Read | Xem containers, images, volumes, Compose stacks |
| `docker_logs` | Read | Đọc log container Docker |
| `cf_tunnel_status` | Read | Xem trạng thái Cloudflare Tunnel, Edge POP và route |
| `list_ports` | Read | Liệt kê cổng TCP/UDP đang mở (`ss -tulpn`) |
| `sftp_list_dir` | Read | Liệt kê thư mục và tệp trên VPS |
| `sftp_read_file` | Read | Đọc nội dung tệp văn bản / cấu hình |
| `db_query_readonly` | Read | Chạy truy vấn chỉ đọc SQL (`SELECT`/`SHOW`/`EXPLAIN`) hoặc lệnh đọc Redis |
| `pm2_action` | Write | `reload` / `restart` / `stop` / `start` / `flush` PM2 |
| `sftp_write_file` | Write | Ghi tệp lên VPS (tự chụp Time Machine trước khi ghi) |
| `exec_command` | Write | Chạy lệnh shell qua SSH (qua lớp Command Guard) |

</details>

---

## Lưu trữ & Bảo mật

- **Vị trí lưu dữ liệu**: `%APPDATA%\com.nodepilot.app\nodepilot.db`
- **Mã hóa cục bộ**: Mật khẩu SSH, private key, mật khẩu DB, ghi chú VPS, token MCP và webhook cảnh báo được mã hóa bằng mật khẩu chủ trên máy, tự xóa khỏi bộ nhớ khi khóa két.
- **Cảnh báo đổi Host Key**: Kiểm tra fingerprint SSH theo cơ chế TOFU, cảnh báo ngay nếu khóa máy chủ thay đổi bất thường.
- **Tự động khóa**: Khóa két và đóng phiên SSH sau thời gian không thao tác (mặc định 15 phút, tùy chỉnh hoặc tắt trong Cài đặt).
- **Sao lưu & Chuyển máy**: Xuất/nhập toàn bộ dữ liệu két qua file `.npvault` có mật khẩu riêng trong **Cài đặt**.
- **Quên mật khẩu chủ**: Không có backdoor khôi phục. Nếu quên mật khẩu, xóa file `nodepilot.db` tại đường dẫn trên để tạo lại két mới.

---

## Build từ mã nguồn

Yêu cầu: **Node.js 20+**, **Rust stable** (MSVC hoặc GNU `w64devkit`).

```powershell
# 1. Cài dependencies frontend
npm install

# 2. Chạy chế độ dev
npm run tauri:dev

# 3. Chạy kiểm thử Rust (27 tests: Vault, SSH, DB, Backup, PM2, MCP Server, Command Guard, E2E)
cd src-tauri
cargo test

# 4. Build bản portable .exe (nhúng sẵn frontend dist/)
cd ..
npm run build
cd src-tauri
cargo build --release --features tauri/custom-protocol --bin nodepilot
```

File thực thi xuất ra tại `src-tauri/target/release/nodepilot.exe`. Để đóng gói bộ cài (`.msi` / NSIS / `.dmg` / `.deb` / `.AppImage`), chạy `npm run tauri:build`.

---

## Author

- **Thiệu Trung Kiên**
- GitHub: [github.com/ttkienn](https://github.com/ttkienn)
- Facebook: [facebook.com/ttkiennn](https://www.facebook.com/ttkiennn/)
