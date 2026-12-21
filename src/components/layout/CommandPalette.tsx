import React, { useEffect, useMemo, useState } from "react";
import {
  Search,
  Server,
  LayoutGrid,
  Terminal,
  FolderOpen,
  KeyRound,
  ScrollText,
  Lock,
  Activity,
  Radar,
  Shield,
  Clock,
  Container,
  Globe,
  Database,
  Radio,
  Bell,
  Gauge,
  Plug,
  Zap,
  Settings,
  Info,
  GitBranch,
  HardDrive,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { maskHost } from "../../lib/format";

interface PaletteItem {
  id: string;
  label: string;
  subtitle: string;
  group: string;
  icon: React.ComponentType<{ className?: string }>;
  onSelect: () => void;
}

export const CommandPalette: React.FC = () => {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    servers,
    hideIps,
    setSelectedServerId,
    setActiveSection,
    lockVault,
  } = useAppStore();
  const { t, lang } = useT();

  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen(!commandPaletteOpen);
        setQuery("");
        setActiveIdx(0);
      } else if (e.key === "Escape" && commandPaletteOpen) {
        setCommandPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commandPaletteOpen, setCommandPaletteOpen]);

  const items = useMemo<PaletteItem[]>(() => {
    const gView = lang === "vi" ? "Màn hình" : "Views";
    const gSec = lang === "vi" ? "Bảo mật" : "Security";
    const gSys = lang === "vi" ? "Hệ thống" : "System";
    const gTools = lang === "vi" ? "Công cụ" : "Tools";
    const gSrv = lang === "vi" ? "Máy chủ" : "Servers";

    const list: PaletteItem[] = [
      { id: "nav-fleet", label: t("sec.fleet"), subtitle: lang === "vi" ? "Thêm, sửa, xóa danh sách VPS" : "Add, edit, delete saved servers", group: gSrv, icon: Server, onSelect: () => setActiveSection("fleet") },
      { id: "nav-dashboard", label: t("sec.monitor"), subtitle: lang === "vi" ? "CPU, RAM, ổ đĩa, mạng và Docker" : "CPU, memory, disk, network and Docker", group: gView, icon: LayoutGrid, onSelect: () => setActiveSection("monitor") },
      { id: "nav-terminal", label: t("sec.terminal"), subtitle: lang === "vi" ? "Cửa sổ SSH chia khung và lệnh mẫu" : "Interactive SSH shell with split panes", group: gView, icon: Terminal, onSelect: () => setActiveSection("terminal") },
      { id: "nav-files", label: t("sec.files"), subtitle: lang === "vi" ? "Duyệt file 2 khung Local & Remote" : "Dual-pane local and remote file manager", group: gView, icon: FolderOpen, onSelect: () => setActiveSection("files") },
      { id: "nav-docker", label: t("sec.docker"), subtitle: lang === "vi" ? "Container, image, volume, network và compose" : "Containers, images, volumes, networks, compose", group: gView, icon: Container, onSelect: () => setActiveSection("docker") },
      { id: "nav-proxy", label: t("sec.proxy"), subtitle: lang === "vi" ? "Cloudflare Tunnel (cloudflared), Nginx và SSL" : "Cloudflare Tunnel (cloudflared), Nginx & SSL", group: gView, icon: Globe, onSelect: () => setActiveSection("proxy") },
      { id: "nav-backups", label: t("sec.backups"), subtitle: lang === "vi" ? "Sao lưu file và dump Postgres/MySQL/MongoDB" : "File archives and database dumps", group: gView, icon: Database, onSelect: () => setActiveSection("backups") },
      { id: "nav-security", label: t("sec.security"), subtitle: lang === "vi" ? "Luật UFW, cổng mở, Fail2ban và khóa SSH" : "UFW rules, listening ports, Fail2ban, SSH keys", group: gSec, icon: Shield, onSelect: () => setActiveSection("security") },
      { id: "nav-maintenance", label: t("sec.maintenance"), subtitle: lang === "vi" ? "Lịch cron, cập nhật gói, dung lượng ổ đĩa" : "Crontab, package upgrades, disk usage", group: gSys, icon: Clock, onSelect: () => setActiveSection("maintenance") },
      { id: "nav-services", label: t("sec.services"), subtitle: lang === "vi" ? "Dịch vụ systemd và nhật ký journalctl" : "Systemd units and journalctl logs", group: gSys, icon: Activity, onSelect: () => setActiveSection("services") },
      { id: "nav-ports", label: t("sec.ports"), subtitle: "ss -tulpn TCP/UDP", group: gSys, icon: Radar, onSelect: () => setActiveSection("ports") },
      { id: "nav-batch", label: t("sec.batch"), subtitle: lang === "vi" ? "Chạy 1 lệnh trên nhiều máy chủ cùng lúc" : "Run a command across multiple servers", group: gTools, icon: Radio, onSelect: () => setActiveSection("batch") },
      { id: "nav-alerts", label: t("sec.alerts"), subtitle: "Telegram, Discord, Webhook", group: gTools, icon: Bell, onSelect: () => setActiveSection("alerts") },
      { id: "nav-diagnostics", label: t("sec.diagnostics"), subtitle: "Disk I/O, CPU, Ping, DNS, SSL, HTTP", group: gTools, icon: Gauge, onSelect: () => setActiveSection("diagnostics") },
      { id: "nav-ai", label: t("sec.ai"), subtitle: lang === "vi" ? "Kết nối Antigravity, Cursor, Claude Desktop & Claude Code tới VPS" : "Connect Antigravity, Cursor, Claude Desktop & Claude Code to VPSes", group: gTools, icon: Plug, onSelect: () => setActiveSection("ai") },
      { id: "nav-deploy", label: t("sec.deploy"), subtitle: "Git Pull Deploy · Uptime HTTP · Runbook Notes", group: gTools, icon: GitBranch, onSelect: () => setActiveSection("deploy") },
      { id: "nav-database", label: t("sec.database"), subtitle: "MySQL · PostgreSQL · Redis", group: gTools, icon: HardDrive, onSelect: () => setActiveSection("database") },
      { id: "nav-agent", label: t("sec.agent"), subtitle: "127.0.0.1:9199", group: gTools, icon: Zap, onSelect: () => setActiveSection("agent") },
      { id: "nav-keys", label: t("sec.keys"), subtitle: "Ed25519 / OpenSSH", group: gSec, icon: KeyRound, onSelect: () => setActiveSection("keys") },
      { id: "nav-audit", label: t("sec.audit"), subtitle: lang === "vi" ? "Lịch sử thao tác quản trị" : "Local action history", group: gSec, icon: ScrollText, onSelect: () => setActiveSection("audit") },
      { id: "nav-settings", label: t("sec.settings"), subtitle: lang === "vi" ? "Ngôn ngữ, tự khóa, đổi mật khẩu, .npvault" : "Language, auto-lock, password, .npvault", group: gSys, icon: Settings, onSelect: () => setActiveSection("settings") },
      { id: "nav-about", label: t("sec.about"), subtitle: "Thiệu Trung Kiên · GitHub · Facebook", group: gSys, icon: Info, onSelect: () => setActiveSection("about") },
      { id: "action-lock", label: t("nav.lockVault"), subtitle: lang === "vi" ? "Khóa két và đóng phiên SSH" : "Clear key and close SSH sessions", group: gSec, icon: Lock, onSelect: () => void lockVault() },
    ];

    for (const srv of servers) {
      const hostDisp = maskHost(srv.host, hideIps);
      list.push({
        id: `srv-dash-${srv.id}`,
        label: `${srv.name} — ${t("sec.monitor")}`,
        subtitle: hideIps
          ? `${srv.groupName}${srv.osInfo ? ` · ${srv.osInfo}` : ""}`
          : `${srv.username}@${hostDisp}:${srv.port} (${srv.groupName})`,
        group: gSrv,
        icon: Server,
        onSelect: () => {
          setSelectedServerId(srv.id);
          setActiveSection("monitor");
        },
      });
      list.push({
        id: `srv-ssh-${srv.id}`,
        label: `${srv.name} — Terminal`,
        subtitle: `SSH -> ${hostDisp}`,
        group: gSrv,
        icon: Terminal,
        onSelect: () => {
          setSelectedServerId(srv.id);
          setActiveSection("terminal");
        },
      });
    }

    const q = query.trim().toLowerCase();
    if (!q) return list.slice(0, 12);
    return list.filter(
      (it) =>
        it.label.toLowerCase().includes(q) ||
        it.subtitle.toLowerCase().includes(q) ||
        it.group.toLowerCase().includes(q)
    );
  }, [query, servers, hideIps, setActiveSection, setSelectedServerId, lockVault, lang, t]);

  if (!commandPaletteOpen) return null;

  const runItem = (item: PaletteItem) => {
    setCommandPaletteOpen(false);
    item.onSelect();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-20"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-border bg-surface-overlay shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
          <Search className="size-4 shrink-0 text-muted" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => Math.min(i + 1, Math.max(0, items.length - 1)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter" && items[activeIdx]) {
                e.preventDefault();
                runItem(items[activeIdx]);
              }
            }}
            placeholder={
              lang === "vi" ? "Tìm máy chủ, mục quản lý hoặc lệnh..." : "Search servers, views, or actions..."
            }
            className="w-full bg-transparent text-sm text-foreground placeholder:text-muted focus:outline-none"
          />
          <kbd className="rounded-md bg-secondary px-1.5 py-0.5 font-mono-code text-xs text-muted">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 space-y-1 overflow-y-auto p-1.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-sm text-muted">
              {lang === "vi" ? "Không tìm thấy kết quả phù hợp." : "No matching servers or commands."}
            </div>
          ) : (
            items.map((item, idx) => {
              const Icon = item.icon;
              const selected = idx === activeIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => runItem(item)}
                  className={`flex min-h-10 w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                    selected ? "bg-item-hover text-foreground" : "text-foreground/85 hover:bg-item-hover"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Icon className={`size-4 shrink-0 ${selected ? "text-primary" : "text-muted"}`} />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{item.label}</div>
                      <div className="truncate text-xs text-muted">{item.subtitle}</div>
                    </div>
                  </div>
                  <span className="shrink-0 rounded-md bg-neutral-bg px-2 py-0.5 text-xs text-neutral">
                    {item.group}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
