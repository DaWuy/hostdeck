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
  Server,
  Radio,
  Bell,
  Gauge,
  Plug,
  Zap,
  ScrollText,
  Settings,
  KeyRound,
  Radar,
  Plus,
  X,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import type { ActiveSection } from "../../lib/types";

const TAB_ICONS: Record<ActiveSection, React.ComponentType<{ className?: string }>> = {
  monitor: LayoutGrid,
  terminal: Terminal,
  files: FolderOpen,
  docker: Container,
  proxy: Globe,
  backups: Database,
  security: Shield,
  ports: Radar,
  maintenance: Clock,
  services: Activity,
  fleet: Server,
  batch: Radio,
  alerts: Bell,
  diagnostics: Gauge,
  ai: Plug,
  agent: Zap,
  keys: KeyRound,
  audit: ScrollText,
  settings: Settings,
};

const QUICK_OPEN_LIST: ActiveSection[] = [
  "fleet",
  "monitor",
  "terminal",
  "files",
  "docker",
  "proxy",
  "security",
  "backups",
  "maintenance",
  "services",
  "batch",
  "alerts",
  "diagnostics",
  "ai",
  "agent",
  "audit",
  "settings",
];

export const WorkspaceTabs: React.FC = () => {
  const {
    openTabs,
    activeSection,
    setActiveSection,
    closeTab,
    servers,
    selectedServerId,
  } = useAppStore();
  const { t } = useT();

  const [menuOpen, setMenuOpen] = useState(false);
  const selectedServer = servers.find((s) => s.id === selectedServerId) ?? null;

  return (
    <div className="relative flex h-9 shrink-0 select-none items-center gap-1 border-b border-border bg-surface/60 px-3 lg:px-5">
      <div className="no-scrollbar flex items-center gap-1 overflow-x-auto">
        {openTabs.map((sec) => {
          const Icon = TAB_ICONS[sec];
          const active = activeSection === sec;
          const label =
            sec === "monitor" && selectedServer
              ? selectedServer.name
              : t(`sec.${sec}`);

          return (
            <div
              key={sec}
              onClick={() => setActiveSection(sec)}
              className={`group flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${
                active
                  ? "bg-tab-selected text-foreground"
                  : "text-muted hover:bg-item-hover hover:text-foreground"
              }`}
            >
              <Icon className={`size-3.5 shrink-0 ${active ? "text-primary" : "text-muted"}`} />
              <span className="whitespace-nowrap">{label}</span>
              {openTabs.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(sec);
                  }}
                  title={t("common.close")}
                  className="cursor-pointer rounded p-0.5 text-muted opacity-0 transition-opacity hover:bg-secondary hover:text-foreground group-hover:opacity-100"
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
          );
        })}

        <div className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            title={t("tabs.newTab")}
            aria-label={t("tabs.newTab")}
            className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted transition-colors hover:bg-item-hover hover:text-foreground"
          >
            <Plus className="size-3.5" />
          </button>

          {menuOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
              <div className="absolute left-0 top-8 z-40 flex max-h-80 w-48 flex-col gap-0.5 overflow-y-auto rounded-xl border border-border bg-surface-overlay p-1 shadow-popover">
                {QUICK_OPEN_LIST.map((sec) => {
                  const Icon = TAB_ICONS[sec];
                  return (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => {
                        setActiveSection(sec);
                        setMenuOpen(false);
                      }}
                      className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-item-hover"
                    >
                      <Icon className="size-3.5 shrink-0 text-muted" />
                      <span className="truncate">{t(`sec.${sec}`)}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
