import { useAppStore } from "../stores/appStore";

export type Lang = "vi" | "en";

const DICT: Record<string, { vi: string; en: string }> = {
  // App & Topbar
  "app.title": { vi: "Hostdeck", en: "Hostdeck" },
  "app.subtitle": { vi: "VPS Linux", en: "Linux VPS" },
  "topbar.search": { vi: "Tìm kiếm...", en: "Search..." },
  "topbar.sync": { vi: "Đồng bộ", en: "Sync" },
  "topbar.quickSsh": { vi: "SSH", en: "SSH" },
  "topbar.demoVps": { vi: "VPS mẫu", en: "Demo VPS" },
  "topbar.settings": { vi: "Cài đặt", en: "Settings" },

  // Sidebar
  "nav.servers": { vi: "Máy chủ", en: "Servers" },
  "nav.management": { vi: "Quản lý", en: "Manage" },
  "nav.tools": { vi: "Khác", en: "More" },
  "nav.noServers": { vi: "Chưa có VPS", en: "No servers" },
  "nav.addServer": { vi: "Thêm VPS", en: "Add VPS" },
  "nav.offline": { vi: "Offline", en: "Offline" },
  "nav.connecting": { vi: "Đang kết nối...", en: "Connecting..." },
  "nav.unlocked": { vi: "đang mở", en: "unlocked" },
  "nav.lockVault": { vi: "Khóa", en: "Lock" },
  "nav.editServer": { vi: "Sửa", en: "Edit" },
  "nav.deleteServer": { vi: "Xóa", en: "Delete" },
  "nav.disconnectServer": { vi: "Ngắt kết nối", en: "Disconnect" },

  // Section names (short, direct)
  "sec.monitor": { vi: "Tổng quan", en: "Overview" },
  "sec.terminal": { vi: "Terminal", en: "Terminal" },
  "sec.files": { vi: "Tệp tin", en: "Files" },
  "sec.docker": { vi: "Docker", en: "Docker" },
  "sec.proxy": { vi: "Proxy & Tunnel", en: "Proxy & Tunnel" },
  "sec.backups": { vi: "Sao lưu", en: "Backups" },
  "sec.security": { vi: "Tường lửa", en: "Firewall" },
  "sec.ports": { vi: "Cổng & Tunnel", en: "Ports & Tunnels" },
  "sec.maintenance": { vi: "Cron & Công thức", en: "Cron & Playbooks" },
  "sec.services": { vi: "Dịch vụ & PM2", en: "Services & PM2" },
  "sec.fleet": { vi: "Máy chủ", en: "Servers" },
  "sec.batch": { vi: "Chạy lệnh", en: "Batch" },
  "sec.alerts": { vi: "Cảnh báo", en: "Alerts" },
  "sec.diagnostics": { vi: "Kiểm tra mạng", en: "Network" },
  "sec.ai": { vi: "MCP", en: "MCP" },
  "sec.agent": { vi: "Agent", en: "Agent" },
  "sec.keys": { vi: "Khóa SSH", en: "SSH Keys" },
  "sec.audit": { vi: "Lịch sử", en: "History" },
  "sec.settings": { vi: "Cài đặt", en: "Settings" },
  "sec.about": { vi: "Tác giả & Hỗ trợ", en: "About & Support" },
  "sec.deploy": { vi: "Deploy & Uptime", en: "Deploy & Uptime" },
  "sec.database": { vi: "Database", en: "Database" },
  "tabs.newTab": { vi: "Mở tab", en: "New tab" },
  "tabs.close": { vi: "Đóng tab", en: "Close tab" },
  "tabs.closeOthers": { vi: "Đóng các tab khác", en: "Close other tabs" },
  "tabs.closeRight": { vi: "Đóng các tab bên phải", en: "Close tabs to the right" },
  "tabs.closeAll": { vi: "Đóng tất cả", en: "Close all tabs" },
  "tabs.closeAllHint": { vi: "Trở về tab Máy chủ", en: "Return to the Servers tab" },

  // Status bar
  "status.connectedNodes": { vi: "online", en: "online" },
  "status.idle": { vi: "Chưa kết nối", en: "Idle" },
  "status.latency": { vi: "Ping", en: "Ping" },
  "status.sshConnected": { vi: "Online", en: "Online" },
  "status.disconnected": { vi: "Offline", en: "Offline" },
  "status.autoLock": { vi: "Tự khóa", en: "Lock" },
  "status.off": { vi: "Tắt", en: "Off" },

  // VaultGate
  "vault.loading": { vi: "Đang tải...", en: "Loading..." },
  "vault.createTitle": { vi: "Tạo mật khẩu", en: "Create password" },
  "vault.unlockTitle": { vi: "Mở khóa", en: "Unlock" },
  "vault.createDesc": { vi: "Lưu cục bộ trên máy này.", en: "Stored locally on this device." },
  "vault.unlockDesc": { vi: "", en: "" },
  "vault.masterPass": { vi: "Mật khẩu", en: "Password" },
  "vault.confirmPass": { vi: "Nhập lại", en: "Confirm" },
  "vault.minChars": { vi: "Ít nhất 6 ký tự", en: "Min 6 characters" },
  "vault.enterPass": { vi: "Nhập mật khẩu", en: "Enter password" },
  "vault.reenterPass": { vi: "Nhập lại mật khẩu", en: "Re-enter password" },
  "vault.createBtn": { vi: "Tiếp tục", en: "Continue" },
  "vault.unlockBtn": { vi: "Mở khóa", en: "Unlock" },
  "vault.deriving": { vi: "Đang mở...", en: "Unlocking..." },
  "vault.weak": { vi: "Yếu", en: "Weak" },
  "vault.fair": { vi: "Ổn", en: "Fair" },
  "vault.strong": { vi: "Mạnh", en: "Strong" },

  // Common actions
  "common.connect": { vi: "Kết nối", en: "Connect" },
  "common.connectSsh": { vi: "Kết nối", en: "Connect" },
  "common.disconnect": { vi: "Ngắt", en: "Disconnect" },
  "common.edit": { vi: "Sửa", en: "Edit" },
  "common.editConfig": { vi: "Sửa", en: "Edit" },
  "common.delete": { vi: "Xóa", en: "Delete" },
  "common.deleteServer": { vi: "Xóa", en: "Delete" },
  "common.cancel": { vi: "Hủy", en: "Cancel" },
  "common.save": { vi: "Lưu", en: "Save" },
  "common.refresh": { vi: "Làm mới", en: "Refresh" },
  "common.run": { vi: "Chạy", en: "Run" },
  "common.close": { vi: "Đóng", en: "Close" },
  "common.selectServer": { vi: "Chọn một VPS bên trái.", en: "Select a server on the left." },
  "common.isOffline": { vi: "đang offline", en: "is offline" },
  "common.confirmDeleteServer": {
    vi: "Xóa VPS này khỏi danh sách?",
    en: "Remove this server from the list?",
  },

  // Dashboard
  "dash.noServerTitle": { vi: "Chưa chọn máy chủ", en: "No server selected" },
  "dash.noServerDesc": { vi: "Thêm VPS hoặc chọn một máy bên trái.", en: "Add a VPS or pick one on the left." },
  "dash.addServer": { vi: "Thêm VPS", en: "Add VPS" },
  "dash.startDemo": { vi: "VPS mẫu", en: "Demo VPS" },
  "dash.reboot": { vi: "Khởi động lại", en: "Reboot" },
  "dash.sshTerminal": { vi: "SSH", en: "SSH" },
  "dash.openSftp": { vi: "Tệp tin", en: "SFTP" },
  "dash.runCmd": { vi: "Chạy lệnh", en: "Run cmd" },
  "dash.cpuUsage": { vi: "CPU", en: "CPU" },
  "dash.memory": { vi: "RAM", en: "RAM" },
  "dash.disk": { vi: "Ổ đĩa", en: "Disk" },
  "dash.network": { vi: "Mạng", en: "Network" },
  "dash.resourceHistory": { vi: "CPU & RAM", en: "CPU & RAM" },
  "dash.running": { vi: "chạy", en: "running" },
  "dash.manage": { vi: "Mở →", en: "Open →" },
  "dash.websitesSsl": { vi: "Proxy & Tunnel", en: "Proxy & Tunnel" },
  "dash.securityFirewall": { vi: "Bảo mật", en: "Security" },
  "dash.recentActions": { vi: "Gần đây", en: "Recent" },
  "dash.restart": { vi: "Restart", en: "Restart" },
  "dash.start": { vi: "Chạy", en: "Start" },
  "dash.stop": { vi: "Dừng", en: "Stop" },
  "dash.logs": { vi: "Log", en: "Logs" },

  // Terminal
  "term.splitH": { vi: "Chia ngang", en: "Split H" },
  "term.splitV": { vi: "Chia dọc", en: "Split V" },
  "term.broadcast": { vi: "Gõ cùng lúc", en: "Broadcast" },
  "term.search": { vi: "Tìm", en: "Find" },
  "term.clear": { vi: "Xóa", en: "Clear" },
  "term.disconnect": { vi: "Đóng", en: "Close" },
  "term.newShell": { vi: "Shell mới", en: "New shell" },
  "term.snippets": { vi: "Lệnh mẫu", en: "Snippets" },
  "term.newSnippet": { vi: "Thêm lệnh", en: "New snippet" },
  "term.noShell": { vi: "Chưa mở shell", en: "No active shell" },
  "term.openShell": { vi: "Mở SSH", en: "Open SSH" },

  // SFTP
  "sftp.upload": { vi: "Tải lên", en: "Upload" },
  "sftp.download": { vi: "Tải xuống", en: "Download" },
  "sftp.newFolder": { vi: "Thư mục mới", en: "New folder" },
  "sftp.newFile": { vi: "File mới", en: "New file" },
  "sftp.sync": { vi: "Làm mới", en: "Refresh" },
  "sftp.showHidden": { vi: "File ẩn", en: "Hidden" },
  "sftp.editFile": { vi: "Sửa", en: "Edit" },
  "sftp.local": { vi: "Máy tính", en: "Local" },
  "sftp.remote": { vi: "VPS", en: "Remote" },
  "sftp.name": { vi: "Tên", en: "Name" },
  "sftp.size": { vi: "Dung lượng", en: "Size" },
  "sftp.permissions": { vi: "Quyền", en: "Mode" },
  "sftp.modified": { vi: "Cập nhật", en: "Modified" },
  "sftp.transferQueue": { vi: "Truyền file", en: "Transfers" },
  "sftp.noTransfers": { vi: "Chưa có lượt truyền nào.", en: "No transfers yet." },
  "sftp.history": { vi: "Lịch sử", en: "History" },

  // Docker
  "docker.containers": { vi: "Container", en: "Containers" },
  "docker.images": { vi: "Image", en: "Images" },
  "docker.volumes": { vi: "Volume", en: "Volumes" },
  "docker.networks": { vi: "Mạng", en: "Networks" },
  "docker.compose": { vi: "Compose", en: "Compose" },
  "docker.filter": { vi: "Lọc container...", en: "Filter..." },
  "docker.prune": { vi: "Dọn rác", en: "Prune" },
  "docker.deploy": { vi: "Tạo mới", en: "Deploy" },
  "docker.follow": { vi: "Theo dõi", en: "Follow" },
  "docker.filterLogs": { vi: "Lọc log...", en: "Filter logs..." },

  // Proxy
  "proxy.title": { vi: "Proxy & Tunnel", en: "Proxy & Tunnel" },
  "proxy.reload": { vi: "Reload Nginx", en: "Reload Nginx" },
  "proxy.addWebsite": { vi: "Thêm site", en: "Add site" },
  "proxy.search": { vi: "Tìm domain...", en: "Search domain..." },
  "proxy.all": { vi: "Tất cả", en: "All" },
  "proxy.testConfig": { vi: "Test", en: "Test" },
  "proxy.saveReload": { vi: "Lưu & Reload", en: "Save & Reload" },

  // Firewall
  "fw.title": { vi: "Tường lửa (UFW)", en: "Firewall (UFW)" },
  "fw.reload": { vi: "Reload UFW", en: "Reload UFW" },
  "fw.addRule": { vi: "Thêm luật", en: "Add rule" },
  "fw.status": { vi: "Trạng thái", en: "Status" },
  "fw.incoming": { vi: "Chiều vào", en: "Incoming" },
  "fw.outgoing": { vi: "Chiều ra", en: "Outgoing" },
  "fw.jails": { vi: "Fail2ban", en: "Fail2ban" },
  "fw.tabRules": { vi: "Luật UFW", en: "Rules" },
  "fw.tabPorts": { vi: "Cổng mở", en: "Ports" },
  "fw.tabFail2ban": { vi: "Fail2ban", en: "Fail2ban" },
  "fw.tabKeys": { vi: "Khóa SSH", en: "SSH Keys" },
  "fw.tabAudit": { vi: "Kiểm tra", en: "Audit" },
  "fw.active": { vi: "Bật", en: "On" },
  "fw.inactive": { vi: "Tắt", en: "Off" },

  // Settings
  "set.title": { vi: "Cài đặt", en: "Settings" },
  "set.subtitle": { vi: "", en: "" },
  "set.preferences": { vi: "Chung", en: "General" },
  "set.language": { vi: "Ngôn ngữ", en: "Language" },
  "set.autoLock": { vi: "Tự khóa", en: "Auto-lock" },
  "set.pollInterval": { vi: "Cập nhật chỉ số", en: "Metrics interval" },
  "set.termFont": { vi: "Cỡ chữ Terminal", en: "Terminal font" },
  "set.sshTimeout": { vi: "Timeout SSH", en: "SSH timeout" },
  "set.savePrefs": { vi: "Lưu", en: "Save" },
  "set.changePass": { vi: "Đổi mật khẩu", en: "Change password" },
  "set.updatePass": { vi: "Cập nhật", en: "Update" },
  "set.exportVault": { vi: "Xuất sao lưu", en: "Export backup" },
  "set.importVault": { vi: "Nhập sao lưu", en: "Import backup" },
  "set.localDb": { vi: "Dữ liệu cục bộ", en: "Local storage" },
};

export function translate(lang: Lang, key: string): string {
  const entry = DICT[key];
  if (!entry) return key;
  return entry[lang] ?? entry.en;
}

export function useT() {
  const lang = useAppStore((s) => s.lang);
  const setLang = useAppStore((s) => s.setLang);
  const t = (key: string) => translate(lang, key);
  return { t, lang, setLang };
}
