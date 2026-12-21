// my-edition: icon-only rendering of the sidebar (see sidebarCollapse.ts).
// Labels move to native tooltips; server rows become initials with a status dot.
import React from "react";
import { ChevronsRight, Info, Moon, Plus, Settings, Sun } from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import type { ActiveSection, ServerRecord } from "../../lib/types";
import { setSidebarCollapsed } from "./sidebarCollapse";

export interface CompactNavItem {
  id: ActiveSection;
  key: string;
  icon: React.ComponentType<{ className?: string }>;
}

interface Props {
  primaryItems: CompactNavItem[];
  extraItems: CompactNavItem[];
  connectingId: string | null;
  onSelectServer: (srv: ServerRecord) => void;
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : name.trim().slice(0, 2);
  return letters.toUpperCase() || "?";
}

const iconBtn =
  "relative flex h-9 w-full cursor-pointer items-center justify-center rounded-lg transition-colors";

export const SidebarCompact: React.FC<Props> = ({
  primaryItems,
  extraItems,
  connectingId,
  onSelectServer,
}) => {
  const {
    activeSection,
    setActiveSection,
    servers,
    selectedServerId,
    metricsByServer,
    dockerCountByServer,
    openAddServerModal,
    theme,
    toggleTheme,
  } = useAppStore();
  const { t, lang, setLang } = useT();

  const onlineCount = servers.filter((s) => s.connected).length;
  const selectedDockerCount = selectedServerId ? dockerCountByServer[selectedServerId] : undefined;

  const navButton = (item: CompactNavItem) => {
    const Icon = item.icon;
    const isSecurityGroup =
      item.id === "security" && (activeSection === "security" || activeSection === "keys");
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
        title={t(item.key)}
        aria-label={t(item.key)}
        aria-current={active ? "page" : undefined}
        onClick={() => setActiveSection(item.id)}
        className={`${iconBtn} ${
          active
            ? "bg-secondary text-foreground"
            : "text-muted hover:bg-item-hover hover:text-foreground"
        }`}
      >
        <Icon className="size-4 shrink-0" />
        {badge && (
          <span className="absolute right-0.5 top-0.5 min-w-3.5 rounded-full bg-surface px-0.5 text-center text-[9px] leading-3.5 tabular-nums text-muted">
            {badge}
          </span>
        )}
      </button>
    );
  };

  return (
    <aside className="flex h-full w-14 shrink-0 select-none flex-col border-r border-border bg-surface">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-2 py-3">
        {/* Servers */}
        <div className="space-y-1">
          <div
            className="text-center text-[10px] tabular-nums text-muted"
            title={t("nav.servers")}
          >
            {onlineCount}/{servers.length}
          </div>
          {servers.map((srv) => {
            const selected = srv.id === selectedServerId;
            const connecting = connectingId === srv.id;
            const cpu = metricsByServer[srv.id]?.cpuPct;
            const status = srv.connected
              ? `${srv.latencyMs !== null ? `${srv.latencyMs} ms` : "online"}${
                  cpu !== undefined ? ` · CPU ${Math.round(cpu)}%` : ""
                }`
              : connecting
                ? t("nav.connecting")
                : "offline";
            return (
              <button
                key={srv.id}
                type="button"
                title={`${srv.name} · ${status}`}
                aria-label={srv.name}
                onClick={() => onSelectServer(srv)}
                className={`relative flex h-9 w-full cursor-pointer items-center justify-center rounded-lg text-[11px] font-semibold transition-colors ${
                  selected
                    ? "bg-secondary text-foreground"
                    : "text-muted hover:bg-item-hover hover:text-foreground"
                }`}
              >
                {initials(srv.name)}
                <span
                  className={`absolute bottom-1 right-1 size-1.5 rounded-full ${
                    srv.connected
                      ? "bg-success"
                      : connecting
                        ? "animate-pulse bg-warning"
                        : "bg-muted/40"
                  }`}
                />
              </button>
            );
          })}
          <button
            type="button"
            title={t("nav.addServer")}
            aria-label={t("nav.addServer")}
            onClick={() => openAddServerModal(null)}
            className={`${iconBtn} h-8 text-muted hover:bg-item-hover hover:text-foreground`}
          >
            <Plus className="size-3.5" />
          </button>
        </div>

        <div className="border-t border-border" />

        <nav className="space-y-0.5">
          {primaryItems.map(navButton)}
          <div className="my-1.5 border-t border-border" title={t("nav.tools")} />
          {extraItems.map(navButton)}
        </nav>
      </div>

      {/* Footer */}
      <div className="shrink-0 space-y-0.5 border-t border-border p-2">
        {(
          [
            ["about", Info, t("sec.about")],
            ["settings", Settings, t("topbar.settings")],
          ] as const
        ).map(([id, Icon, label]) => (
          <button
            key={id}
            type="button"
            title={label}
            aria-label={label}
            aria-current={activeSection === id ? "page" : undefined}
            onClick={() => setActiveSection(id)}
            className={`${iconBtn} h-8 ${
              activeSection === id
                ? "bg-secondary text-foreground"
                : "text-muted hover:bg-item-hover hover:text-foreground"
            }`}
          >
            <Icon className="size-3.5" />
          </button>
        ))}
        <button
          type="button"
          onClick={toggleTheme}
          title={theme === "dark" ? "Light" : "Dark"}
          aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          className={`${iconBtn} h-8 text-muted hover:bg-item-hover hover:text-foreground`}
        >
          {theme === "dark" ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => setLang(lang === "vi" ? "en" : "vi")}
          className={`${iconBtn} h-8 font-mono-code text-[11px] font-medium text-muted hover:bg-item-hover hover:text-foreground`}
        >
          {lang.toUpperCase()}
        </button>
        <button
          type="button"
          onClick={() => setSidebarCollapsed(false)}
          title={lang === "vi" ? "Mở rộng menu (Ctrl+B)" : "Expand sidebar (Ctrl+B)"}
          aria-label={lang === "vi" ? "Mở rộng menu" : "Expand sidebar"}
          className={`${iconBtn} h-8 text-muted hover:bg-item-hover hover:text-foreground`}
        >
          <ChevronsRight className="size-3.5" />
        </button>
      </div>
    </aside>
  );
};
