import React, { useState } from "react";
import {
  LayoutGrid,
  Terminal,
  FolderOpen,
  Container,
  Globe,
  Database,
  Shield,
  Clock,
  Activity,
  Plus,
  ChevronDown,
  ChevronRight,
  Radio,
  Bell,
  Gauge,
  Plug,
  Server,
  ScrollText,
  Zap,
  Pencil,
  Trash2,
  Unplug,
  Sun,
  Moon,
  Settings,
  ArrowLeftRight,
  Info,
  GitBranch,
  HardDrive,
  ChevronsLeft,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type { ActiveSection, ServerRecord } from "../../lib/types";
import { setSidebarCollapsed, useSidebarCollapsed } from "./sidebarCollapse";
import { SidebarCompact } from "./SidebarCompact";

interface NavItem {
  id: ActiveSection;
  key: string;
  icon: React.ComponentType<{ className?: string }>;
}

const PRIMARY_ITEMS: NavItem[] = [
  { id: "fleet", key: "sec.fleet", icon: Server },
  { id: "monitor", key: "sec.monitor", icon: LayoutGrid },
  { id: "terminal", key: "sec.terminal", icon: Terminal },
  { id: "files", key: "sec.files", icon: FolderOpen },
  { id: "docker", key: "sec.docker", icon: Container },
  { id: "proxy", key: "sec.proxy", icon: Globe },
  { id: "security", key: "sec.security", icon: Shield },
  { id: "ai", key: "sec.ai", icon: Plug },
];

const EXTRA_TOOLS: NavItem[] = [
  { id: "deploy", key: "sec.deploy", icon: GitBranch },
  { id: "database", key: "sec.database", icon: HardDrive },
  { id: "services", key: "sec.services", icon: Activity },
  { id: "ports", key: "sec.ports", icon: ArrowLeftRight },
  { id: "backups", key: "sec.backups", icon: Database },
  { id: "maintenance", key: "sec.maintenance", icon: Clock },
  { id: "batch", key: "sec.batch", icon: Radio },
  { id: "alerts", key: "sec.alerts", icon: Bell },
  { id: "diagnostics", key: "sec.diagnostics", icon: Gauge },
  { id: "agent", key: "sec.agent", icon: Zap },
  { id: "audit", key: "sec.audit", icon: ScrollText },
];

export const Sidebar: React.FC = () => {
  const {
    activeSection,
    setActiveSection,
    servers,
    selectedServerId,
    setSelectedServerId,
    metricsByServer,
    dockerCountByServer,
    openAddServerModal,
    deleteServerById,
    setHostKeyPrompt,
    refreshServers,
    theme,
    toggleTheme,
    hideIps,
    pushToast,
  } = useAppStore();
  const { t, lang, setLang } = useT();

  const [toolsOpen, setToolsOpen] = useState(false);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const collapsed = useSidebarCollapsed(); // my-edition: icon-only mode

  const selectedDockerCount = selectedServerId
    ? dockerCountByServer[selectedServerId]
    : undefined;

  const onlineCount = servers.filter((s) => s.connected).length;

  const handleSelectServer = async (srv: ServerRecord) => {
    setSelectedServerId(srv.id);
    if (!srv.connected && connectingId !== srv.id) {
      setConnectingId(srv.id);
      try {
        const res = await api.connectServer(srv.id, false);
        if (res.hostKeyStatus === "unknown" || res.hostKeyStatus === "mismatch") {
          setHostKeyPrompt({
            serverId: srv.id,
            serverName: srv.name,
            action: "connect",
            result: res,
          });
        } else if (res.ok) {
          await refreshServers();
          pushToast("success", `${srv.name} (${res.latencyMs}ms)`);
        } else {
          pushToast("error", res.message);
        }
      } catch (err) {
        pushToast("error", extractErrorMessage(err));
      } finally {
        setConnectingId(null);
      }
    }
  };

  const handleDisconnect = async (srv: ServerRecord) => {
    try {
      await api.disconnectServer(srv.id);
      await refreshServers();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  if (collapsed) {
    return (
      <SidebarCompact
        primaryItems={PRIMARY_ITEMS}
        extraItems={EXTRA_TOOLS}
        connectingId={connectingId}
        onSelectServer={(srv) => void handleSelectServer(srv)}
      />
    );
  }

  return (
    <aside className="flex h-full w-56 shrink-0 select-none flex-col border-r border-border bg-surface">
      {/* Scrollable Servers + Navigation */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-3 space-y-4">
        {/* Saved Servers */}
        <div>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[11px] font-medium text-muted">
              {t("nav.servers")}
            </span>
            <span className="text-[11px] tabular-nums text-muted">
              {onlineCount}/{servers.length}
            </span>
          </div>

          <div className="space-y-0.5">
            {servers.map((srv) => {
              const selected = srv.id === selectedServerId;
              const liveMetrics = metricsByServer[srv.id];
              const isConnecting = connectingId === srv.id;
              return (
                <div
                  key={srv.id}
                  onClick={() => void handleSelectServer(srv)}
                  className={`group w-full cursor-pointer rounded-lg px-2 py-1.5 transition-colors ${
                    selected
                      ? "bg-secondary text-foreground"
                      : "text-foreground hover:bg-item-hover"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`size-1.5 shrink-0 rounded-full ${
                          srv.connected
                            ? "bg-success"
                            : isConnecting
                            ? "animate-pulse bg-warning"
                            : "bg-muted/40"
                        }`}
                      />
                      <span
                        className={`truncate text-xs ${
                          selected ? "font-semibold" : "font-medium"
                        }`}
                      >
                        {srv.name}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <div className="hidden items-center gap-0.5 group-hover:flex">
                        {srv.connected && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDisconnect(srv);
                            }}
                            title={t("nav.disconnectServer")}
                            className="cursor-pointer rounded p-1 text-muted hover:bg-surface hover:text-warning"
                          >
                            <Unplug className="size-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openAddServerModal(srv);
                          }}
                          title={t("nav.editServer")}
                          className="cursor-pointer rounded p-1 text-muted hover:bg-surface hover:text-foreground"
                        >
                          <Pencil className="size-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void deleteServerById(srv);
                          }}
                          title={t("nav.deleteServer")}
                          className="cursor-pointer rounded p-1 text-muted hover:bg-danger-bg hover:text-danger"
                        >
                          <Trash2 className="size-3" />
                        </button>
                      </div>

                      {srv.connected && (
                        <span className="text-[11px] tabular-nums text-success group-hover:hidden">
                          {srv.latencyMs !== null ? `${srv.latencyMs}ms` : "on"}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-0.5 flex items-center justify-between gap-2 pl-3.5">
                    <span
                      className={`truncate text-[11px] text-muted ${
                        hideIps ? "" : "font-mono-code"
                      }`}
                    >
                      {isConnecting ? t("nav.connecting") : hideIps ? srv.groupName : srv.host}
                    </span>
                    {srv.connected && liveMetrics && (
                      <span className="shrink-0 text-[11px] tabular-nums text-muted">
                        {Math.round(liveMetrics.cpuPct)}%
                      </span>
                    )}
                  </div>
                </div>
              );
            })}

            <button
              type="button"
              onClick={() => openAddServerModal(null)}
              className="mt-1 flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-xs text-muted transition-colors hover:bg-item-hover hover:text-foreground"
            >
              <Plus className="size-3.5" />
              <span>{t("nav.addServer")}</span>
            </button>
          </div>
        </div>

        <div className="border-t border-border" />

        {/* Navigation */}
        <nav className="space-y-0.5">
          {PRIMARY_ITEMS.map((item) => {
            const Icon = item.icon;
            const isSecurityGroup =
              item.id === "security" &&
              (activeSection === "security" || activeSection === "keys");
            const active = activeSection === item.id || isSecurityGroup;

            const badge =
              item.id === "fleet" && servers.length > 0
                ? String(servers.length)
                : item.id === "docker" && selectedDockerCount !== undefined
                ? String(selectedDockerCount)
                : null;

            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => setActiveSection(item.id)}
                className={`flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors ${
                  active
                    ? "bg-secondary font-medium text-foreground"
                    : "text-muted hover:bg-item-hover hover:text-foreground"
                }`}
              >
                <Icon className="size-4 shrink-0" />
                <span className="flex-1 truncate text-left">{t(item.key)}</span>
                {badge && (
                  <span className="text-[11px] tabular-nums text-muted">{badge}</span>
                )}
              </button>
            );
          })}

          {/* Collapsible Extra Tools */}
          <div className="pt-1.5">
            <button
              type="button"
              onClick={() => setToolsOpen((o) => !o)}
              className="flex h-8 w-full cursor-pointer items-center justify-between rounded-lg px-2.5 text-xs text-muted transition-colors hover:bg-item-hover hover:text-foreground"
            >
              <span>{t("nav.tools")}</span>
              {toolsOpen ? (
                <ChevronDown className="size-3.5" />
              ) : (
                <ChevronRight className="size-3.5" />
              )}
            </button>

            {toolsOpen && (
              <div className="mt-0.5 space-y-0.5">
                {EXTRA_TOOLS.map((item) => {
                  const Icon = item.icon;
                  const active = activeSection === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => setActiveSection(item.id)}
                      className={`flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors ${
                        active
                          ? "bg-secondary font-medium text-foreground"
                          : "text-muted hover:bg-item-hover hover:text-foreground"
                      }`}
                    >
                      <Icon className="size-3.5 shrink-0" />
                      <span className="truncate text-left">{t(item.key)}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </nav>
      </div>

      {/* Footer: borderless clean controls */}
      <div className="shrink-0 space-y-1 border-t border-border p-2">
        <button
          type="button"
          onClick={() => setActiveSection("about")}
          aria-current={activeSection === "about" ? "page" : undefined}
          className={`flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-xs font-medium transition-colors ${
            activeSection === "about"
              ? "bg-secondary text-foreground"
              : "text-muted hover:bg-item-hover hover:text-foreground"
          }`}
        >
          <Info className="size-3.5 shrink-0" />
          <span className="truncate">{t("sec.about")}</span>
        </button>

        <div className="flex items-center justify-between gap-1">
          <button
            type="button"
            onClick={() => setActiveSection("settings")}
            aria-current={activeSection === "settings" ? "page" : undefined}
            className={`flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 text-xs font-medium transition-colors ${
              activeSection === "settings"
                ? "bg-secondary text-foreground"
                : "text-muted hover:bg-item-hover hover:text-foreground"
            }`}
          >
            <Settings className="size-3.5 shrink-0" />
            <span className="truncate">{t("topbar.settings")}</span>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            title={theme === "dark" ? "Light" : "Dark"}
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-item-hover hover:text-foreground"
          >
            {theme === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => setLang(lang === "vi" ? "en" : "vi")}
            className="inline-flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-lg px-2 font-mono-code text-[11px] font-medium text-muted transition-colors hover:bg-item-hover hover:text-foreground"
          >
            {lang.toUpperCase()}
          </button>

          {/* my-edition: collapse to icon-only */}
          <button
            type="button"
            onClick={() => setSidebarCollapsed(true)}
            title={lang === "vi" ? "Thu gọn menu (Ctrl+B)" : "Collapse sidebar (Ctrl+B)"}
            aria-label={lang === "vi" ? "Thu gọn menu" : "Collapse sidebar"}
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-item-hover hover:text-foreground"
          >
            <ChevronsLeft className="size-3.5" />
          </button>
        </div>
      </div>
    </aside>
  );
};
