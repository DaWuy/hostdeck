import React, { useEffect, useRef, useState } from "react";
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
  ArrowLeftRight,
  Plus,
  X,
  Info,
  GitBranch,
  HardDrive,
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
  ports: ArrowLeftRight,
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
  about: Info,
  deploy: GitBranch,
  database: HardDrive,
};

const QUICK_OPEN_LIST: ActiveSection[] = [
  "fleet",
  "monitor",
  "terminal",
  "files",
  "docker",
  "proxy",
  "security",
  "ai",
  "deploy",
  "database",
  "services",
  "ports",
  "backups",
  "maintenance",
  "batch",
  "alerts",
  "diagnostics",
  "agent",
  "audit",
  "settings",
  "about",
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
  const [menuPos, setMenuPos] = useState<{ top: number; left: number }>({ top: 76, left: 240 });
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const selectedServer = servers.find((s) => s.id === selectedServerId) ?? null;

  const toggleMenu = () => {
    if (!menuOpen && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const menuW = 200;
      const left = Math.min(rect.left, Math.max(8, window.innerWidth - menuW - 12));
      setMenuPos({ top: rect.bottom + 4, left });
    }
    setMenuOpen((o) => !o);
  };

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  return (
    <div className="relative flex h-9 shrink-0 select-none items-center gap-1 border-b border-border bg-surface/60 px-3 lg:px-5">
      <div className="no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto">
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
      </div>

      <button
        ref={btnRef}
        type="button"
        onClick={toggleMenu}
        title={t("tabs.newTab")}
        aria-label={t("tabs.newTab")}
        aria-expanded={menuOpen}
        className={`inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors ${
          menuOpen
            ? "bg-tab-selected text-foreground"
            : "text-muted hover:bg-item-hover hover:text-foreground"
        }`}
      >
        <Plus className="size-3.5" />
      </button>

      {menuOpen && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
          <div
            style={{ top: menuPos.top, left: menuPos.left }}
            className="fixed z-50 flex max-h-80 w-52 flex-col gap-0.5 overflow-y-auto rounded-xl border border-border bg-surface-overlay p-1 shadow-popover"
          >
            {QUICK_OPEN_LIST.map((sec) => {
              const Icon = TAB_ICONS[sec];
              const isOpen = openTabs.includes(sec);
              const isActive = activeSection === sec;
              return (
                <button
                  key={sec}
                  type="button"
                  onClick={() => {
                    setActiveSection(sec);
                    setMenuOpen(false);
                  }}
                  className={`flex h-8 w-full shrink-0 cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 text-left text-xs font-medium transition-colors ${
                    isActive
                      ? "bg-secondary text-foreground"
                      : "text-foreground hover:bg-item-hover"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon className={`size-3.5 shrink-0 ${isActive ? "text-primary" : "text-muted"}`} />
                    <span className="truncate">{t(`sec.${sec}`)}</span>
                  </span>
                  {isOpen && (
                    <span className="size-1.5 shrink-0 rounded-full bg-primary/60" />
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};
