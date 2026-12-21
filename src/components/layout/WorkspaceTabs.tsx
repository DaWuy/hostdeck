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
    closeOtherTabs,
    closeTabsToRight,
    closeAllTabs,
    servers,
    selectedServerId,
  } = useAppStore();
  const { t } = useT();

  const [menuOpen, setMenuOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ section: ActiveSection; top: number; left: number; trigger: HTMLElement } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number }>({ top: 76, left: 240 });
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const selectedServer = servers.find((s) => s.id === selectedServerId) ?? null;

  const toggleMenu = () => {
    setContextMenu(null);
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

  const openContextMenu = (section: ActiveSection, left: number, top: number, trigger: HTMLElement) => {
    setMenuOpen(false);
    setContextMenu({
      section,
      left: Math.max(8, Math.min(left, window.innerWidth - 224 - 8)),
      top: Math.max(8, Math.min(top, window.innerHeight - 160 - 8)),
      trigger,
    });
  };

  useEffect(() => {
    if (!contextMenu) return;
    contextMenuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const dismiss = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        contextMenu.trigger.focus();
        dismiss();
      } else if (e.key === "Tab") {
        dismiss();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [contextMenu]);

  const runContextAction = (action: () => void) => {
    action();
    setContextMenu(null);
    btnRef.current?.focus();
  };

  return (
    <div className="relative flex h-9 shrink-0 select-none items-center gap-1 border-b border-border bg-surface/60 px-3 lg:px-5">
      <div role="tablist" className="no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto" onScroll={() => setContextMenu(null)}>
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
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => setActiveSection(sec)}
              onContextMenu={(e) => {
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                openContextMenu(sec, e.clientX || rect.left, e.clientY || rect.bottom, e.currentTarget);
              }}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") {
                  e.preventDefault();
                  const rect = e.currentTarget.getBoundingClientRect();
                  openContextMenu(sec, rect.left, rect.bottom, e.currentTarget);
                } else if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setActiveSection(sec);
                } else if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
                  e.preventDefault();
                  const index = openTabs.indexOf(sec);
                  const next = e.key === "Home" ? 0 : e.key === "End" ? openTabs.length - 1
                    : (index + (e.key === "ArrowRight" ? 1 : -1) + openTabs.length) % openTabs.length;
                  setActiveSection(openTabs[next]);
                  e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
                }
              }}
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

      {contextMenu && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setContextMenu(null)} onContextMenu={(e) => { e.preventDefault(); setContextMenu(null); }} />
          <div
            ref={contextMenuRef}
            role="menu"
            aria-label={t(`sec.${contextMenu.section}`)}
            style={{ top: contextMenu.top, left: contextMenu.left }}
            className="fixed z-50 w-56 max-h-[calc(100vh-16px)] overflow-y-auto rounded-xl border border-border bg-surface-overlay p-1 shadow-popover"
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
              e.preventDefault();
              const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
              if (!buttons.length) return;
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
              const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1
                : (index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
              buttons[next]?.focus();
            }}
          >
            {[
              { key: "tabs.close", disabled: openTabs.length <= 1, action: () => closeTab(contextMenu.section) },
              { key: "tabs.closeOthers", disabled: openTabs.length <= 1, action: () => closeOtherTabs(contextMenu.section) },
              { key: "tabs.closeRight", disabled: openTabs.indexOf(contextMenu.section) === openTabs.length - 1, action: () => closeTabsToRight(contextMenu.section) },
              { key: "tabs.closeAll", disabled: openTabs.length === 1 && openTabs[0] === "fleet", action: closeAllTabs },
            ].map((item) => (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                title={item.key === "tabs.closeAll" ? t("tabs.closeAllHint") : undefined}
                onClick={() => runContextAction(item.action)}
                className="flex h-8 w-full cursor-pointer items-center rounded-lg px-2.5 text-left text-xs text-foreground hover:bg-item-hover focus:bg-item-hover focus:outline-none disabled:cursor-default disabled:text-muted disabled:opacity-50"
              >
                {t(item.key)}
              </button>
            ))}
          </div>
        </>
      )}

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
