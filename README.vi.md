# Hostdeck

[English](README.md) | **Tiếng Việt**

Ứng dụng desktop quản lý VPS Linux trên Windows. Chạy cục bộ 100%, không cần cài agent lên server, không đồng bộ cloud.

![Hostdeck Overview](docs/screenshots/01-dashboard-dark.png)

<details>
<summary>Giao diện chế độ Sáng (Clean Light)</summary>

![Hostdeck Light Mode](docs/screenshots/02-dashboard-light.png)

</details>

## Tải về & Yêu cầu

- **Hệ điều hành**: Windows 10 / 11 (64-bit, có sẵn Microsoft Edge WebView2).
- **Cài đặt**: Tải file `hostdeck-v1.1.0-windows-x64.zip` tại mục [Releases](https://github.com/ttkienn/hostdeck/releases), giải nén ra thư mục rồi chạy `hostdeck.exe` (giữ `WebView2Loader.dll` nằm cùng thư mục).
- **VPS hỗ trợ**: Linux (Ubuntu, Debian, CentOS, Rocky, AlmaLinux, Alpine...) kết nối qua SSH (Password, Private Key, Ed25519 hoặc ProxyJump/Bastion).
- **Ngôn ngữ & Giao diện**: Tiếng Việt / English, chế độ Tối / Sáng, nút che toàn bộ IP trên UI khi chụp màn hình.

## Sơ đồ hoạt động

![Sơ đồ hoạt động Hostdeck](docs/architecture.png)

## Tính năng

### Giám sát tài nguyên & SSH Terminal
- Đọc trực tiếp qua SSH (không cần cài agent): CPU tổng & từng core, RAM/Cache/Swap, ổ đĩa, lưu lượng mạng RX/TX, top tiến trình, lưu lịch sử ngay trên máy (15m / 1h / 6h / 24h).
- Terminal SSH nhiều tab, chia đôi ngang/dọc, tìm kiếm, lưu lệnh mẫu (Snippets) và gửi lệnh đồng loạt tới nhiều VPS (Broadcast / Batch Ops).
- Nhập VPS nhanh từ file `~/.ssh/config` trên máy hoặc dán trực tiếp lệnh `ssh -i ~/.ssh/key root@host -p 2222`.
- Tìm và chuyển nhanh server/chức năng bằng `Ctrl+K`. Có tùy chọn thu gọn xuống **System Tray** khi bấm X để giữ nguyên SSH Tunnel và MCP Server chạy nền.

### SFTP 2 khung, Sửa tệp trực tiếp & Time Machine
- Duyệt song song thư mục máy Windows và VPS, kéo thả file hoặc cả thư mục từ Explorer để tải lên, tải xuống, đổi quyền `chmod`, bật/tắt file ẩn.
- Bấm thẳng vào file cấu hình để sửa trực tiếp ngay trong app.
- Tự động chụp snapshot bản cũ trước mỗi lần lưu để xem diff và khôi phục 1 bấm khi sửa lỗi.

![SFTP File Manager](docs/screenshots/03-sftp-files.png)

### Docker & Docker Compose
- Quản lý Containers (Start, Stop, Restart, Remove, CPU/RAM), Images (Pull, Remove, Prune), Volumes, Networks và Compose Stacks.
- Xem log trực tiếp, lọc log, chạy lệnh `exec` hoặc mở shell tương tác ngay trong tab Terminal.

![Docker Manager](docs/screenshots/04-docker.png)

### Cloudflare Tunnel & Nginx
- **Cloudflare Tunnel**: Tự nhận diện `cloudflared` (chế độ Token trên Zero Trust Dashboard, file `config.yml` cục bộ hoặc container Docker), hiển thị trạng thái kết nối Edge POP, danh sách Ingress Routes, sửa route, đổi token và đọc log service.
- **Nginx & SSL**: Tạo/bật/tắt site reverse proxy (kiểm tra `nginx -t` trước khi reload, tự hoàn tác nếu sai cú pháp) và cấp/gia hạn chứng chỉ Let's Encrypt qua Certbot.

![Cloudflare Tunnel](docs/screenshots/05-cloudflare-tunnel.png)

### PM2 & Systemd Services
- **PM2**: Liệt kê tiến trình Node.js/Next.js (trạng thái, cluster/fork, CPU, RAM, uptime, số lần restart), hỗ trợ `reload`, `restart`, `stop`, `start`, xem log và `flush`.
- **Systemd & Logs**: Quản lý unit systemd, xem file cấu hình (`systemctl cat`), đọc và lọc `journalctl` theo mức độ và từ khóa.

![PM2 Manager](docs/screenshots/07-pm2.png)

### Cổng mở & SSH Local Port Forwarding
- Quét cổng TCP/UDP (`ss -tulpn`), phân biệt cổng mở ra `0.0.0.0` (Public) và `127.0.0.1` (Localhost), đối chiếu trực tiếp với UFW.
- Mở SSH Local Port Forward 1 bấm cho **MySQL** (`127.0.0.1:3307 -> 3306`), **PostgreSQL** (`5433 -> 5432`), **Redis** (`6380 -> 6379`), **MongoDB** (`27018 -> 27017`) hoặc cổng tùy chọn để kết nối bằng DBeaver / TablePlus mà không cần mở cổng DB ra ngoài.

![SSH Local Port Forwarding](docs/screenshots/08-ssh-tunnel.png)

### Tường lửa UFW & Fail2ban
- Quản lý luật UFW (Allow / Deny / Limit), tự động hoàn tác sau **60 giây** nếu không bấm xác nhận (tránh khóa nhầm cổng SSH).
- Xem trạng thái jail Fail2ban, chặn hoặc gỡ IP trực tiếp, kèm chấm điểm cấu hình bảo mật SSH/UFW.

![UFW Firewall and Fail2ban](docs/screenshots/06-firewall.png)

### Cron, Gói cập nhật, Sao lưu & Playbooks
- Tạo/sửa/chạy thử `crontab`, kiểm tra bản vá `apt`/`dnf`/`yum`/`apk`, phân tích dung lượng thư mục (`du`), đổi hostname/timezone, tạo swapfile.
- Tạo job sao lưu thư mục (`tar.gz`) hoặc DB (PostgreSQL, MySQL, MongoDB, hỗ trợ DB trong Docker), đẩy qua `rclone` và khôi phục trực tiếp.
- Chạy nhanh các công thức hay dùng (dọn rác journal/apt/docker, tạo Swap 2 GB, quét top 15 thư mục nặng, cài Docker, `cloudflared`, PM2).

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
| `Chỉ đọc` (Read-only) | 13 | Chỉ cho đọc thông số VPS, log, Docker, PM2, Cloudflare Tunnel, cổng mở, danh sách/nội dung file. |
| `Hỏi xác nhận` (Ask) | 16 | Mở thêm `exec_command`, `sftp_write_file`, `pm2_action`. Mỗi lần AI gọi, app bật hộp thoại để duyệt hoặc từ chối. |
| `Chạy lệnh` (Full) | 16 | Tự thực thi không bật hộp thoại duyệt. |

- **Command Guard** (luôn bật ở mọi chế độ): chặn cứng các lệnh phá hủy (`rm -rf /`, `rm -fr /*`, `mkfs`, `dd` ghi trực tiếp `/dev/*`, `shutdown`/`reboot`/`poweroff`, fork bomb).
- **Time Machine Rollback**: mọi file AI sửa qua `sftp_write_file` đều tự chụp bản cũ trước khi ghi; có nút `Rollback` trực tiếp trong lịch sử gọi MCP.

<details>
<summary>Danh sách 16 MCP Tools</summary>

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
| `pm2_action` | Write | `reload` / `restart` / `stop` / `start` / `flush` PM2 |
| `sftp_write_file` | Write | Ghi tệp lên VPS (tự chụp Time Machine trước khi ghi) |
| `exec_command` | Write | Chạy lệnh shell qua SSH (qua lớp Command Guard) |

</details>

---

## Lưu trữ & Bảo mật

- **Vị trí lưu dữ liệu**: `%APPDATA%\com.nodepilot.app\nodepilot.db`
- **Mã hóa cục bộ**: Mật khẩu SSH, private key, token MCP và webhook cảnh báo được mã hóa bằng mật khẩu chủ trên máy, tự xóa khỏi bộ nhớ khi khóa két.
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

# 3. Chạy kiểm thử Rust (18 tests: Vault, SSH, PM2, MCP Server, Command Guard, E2E)
cd src-tauri
cargo test

# 4. Build bản portable .exe (nhúng sẵn frontend dist/)
cd ..
npm run build
cd src-tauri
cargo build --release --features tauri/custom-protocol --bin nodepilot
```

File thực thi xuất ra tại `src-tauri/target/release/nodepilot.exe`. Để đóng gói bộ cài Windows (`.msi` / NSIS), chạy `npm run tauri:build`.

---

## Author

- **Thiệu Trung Kiên**
- GitHub: [github.com/ttkienn](https://github.com/ttkienn)
- Facebook: [facebook.com/ttkiennn](https://www.facebook.com/ttkiennn/)
