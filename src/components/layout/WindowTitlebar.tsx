import React, { useEffect, useState, useCallback } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Search,
  RefreshCw,
  Terminal,
  Plus,
  Eye,
  EyeOff,
  Lock,
  Menu,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import { ProductMark } from "../product-brand/ProductMark";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export const WindowTitlebar: React.FC = () => {
  const {
    vault,
    servers,
    selectedServerId,
    activeSection,
    setActiveSection,
    setCommandPaletteOpen,
    setMobileNavOpen,
    openAddServerModal,
    setHostKeyPrompt,
    refreshAll,
    refreshServers,
    lockVault,
    hideIps,
    toggleHideIps,
    safeMode,
    toggleSafeMode,
    pushToast,
  } = useAppStore();
  const { t, lang } = useT();

  const [maximized, setMaximized] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [sshBusy, setSshBusy] = useState(false);

  const syncMaximized = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      setMaximized(await getCurrentWindow().isMaximized());
    } catch {
      // Ignore outside Tauri
    }
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    let unlisten: (() => void) | undefined;

    void syncMaximized();

    try {
      const appWindow = getCurrentWindow();
      appWindow
        .onResized(() => {
          if (!active) return;
          void appWindow
            .isMaximized()
            .then((isMax) => {
              if (active) setMaximized(isMax);
            })
            .catch(() => {});
        })
        .then((fn) => {
          if (active) unlisten = fn;
          else fn();
        })
        .catch(() => {});
    } catch {
      // Ignore outside Tauri
    }

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [syncMaximized]);

  const handleMinimize = () => {
    if (!isTauriRuntime()) return;
    void getCurrentWindow().minimize().catch(() => {});
  };

  const handleToggleMaximize = () => {
    if (!isTauriRuntime()) return;
    const win = getCurrentWindow();
    void win
      .toggleMaximize()
      .then(() => win.isMaximized())
      .then((isMax) => setMaximized(isMax))
      .catch(() => {});
  };

  const handleClose = () => {
    if (!isTauriRuntime()) return;
    void getCurrentWindow().close().catch(() => {});
  };

  const selectedServer = vault.unlocked
    ? servers.find((s) => s.id === selectedServerId) ?? null
    : null;

  const handleSync = async () => {
    setSyncing(true);
    try {
      await refreshAll();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleQuickSsh = async () => {
    if (!selectedServer) {
      setActiveSection("fleet");
      return;
    }
    if (selectedServer.connected) {
      setActiveSection("terminal");
      return;
    }
    setSshBusy(true);
    try {
      const res = await api.connectServer(selectedServer.id, false);
      if (res.hostKeyStatus === "unknown" || res.hostKeyStatus === "mismatch") {
        setHostKeyPrompt({
          serverId: selectedServer.id,
          serverName: selectedServer.name,
          action: "connect",
          result: res,
        });
      } else if (res.ok) {
        await refreshServers();
        setActiveSection("terminal");
      } else {
        pushToast("error", res.message);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setSshBusy(false);
    }
  };

  return (
    <header className="flex h-11 w-full shrink-0 select-none items-center justify-between border-b border-border bg-surface text-foreground">
      {/* Left: Brand (shown once across the entire app) */}
      <div className="flex h-full shrink-0 items-center gap-2 pl-3">
        {vault.unlocked && (
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Menu"
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted transition-colors hover:bg-item-hover hover:text-foreground lg:hidden"
          >
            <Menu className="size-4" />
          </button>
        )}

        <div data-tauri-drag-region className="flex h-full items-center gap-2 pr-3">
          <span className="pointer-events-none flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <ProductMark className="size-3.5" />
          </span>
          <span className="pointer-events-none text-sm font-semibold tracking-tight text-foreground">
            Hostdeck
          </span>
        </div>
      </div>

      {/* Center: Drag region + compact Ctrl+K search trigger */}
      <div
        data-tauri-drag-region
        className="flex h-full min-w-0 flex-1 items-center justify-center px-2"
      >
        {vault.unlocked && (
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            className="hidden h-7 w-full max-w-xs cursor-pointer items-center justify-between gap-2 rounded-lg bg-background px-2.5 text-xs text-muted transition-colors hover:bg-secondary md:flex"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Search className="size-3.5 shrink-0" />
              <span className="truncate">{t("topbar.search")}</span>
            </span>
            <kbd className="font-mono-code text-[10px] text-muted">Ctrl+K</kbd>
          </button>
        )}
      </div>

      {/* Right: Compact utilities + Windows controls */}
      <div className="flex h-full shrink-0 items-center">
        {vault.unlocked && (
          <div className="mr-1.5 flex items-center gap-1">
            <button
              type="button"
              onClick={toggleHideIps}
              title={
                hideIps
                  ? lang === "vi"
                    ? "Đang ẩn IP (bấm để hiện)"
                    : "IPs hidden (click to show)"
                  : lang === "vi"
                  ? "Đang hiện IP (bấm để ẩn)"
                  : "IPs visible (click to hide)"
              }
              aria-label={hideIps ? "Show IPs" : "Hide IPs"}
              className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors ${
                hideIps
                  ? "text-muted hover:bg-item-hover hover:text-foreground"
                  : "bg-warning-bg text-warning"
              }`}
            >
              {hideIps ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              <span className="hidden sm:inline">{hideIps ? "IP" : "IP"}</span>
            </button>

            <button
              type="button"
              onClick={toggleSafeMode}
              title={
                safeMode
                  ? lang === "vi"
                    ? "Chế độ Chỉ đọc đang BẬT (chặn thao tác nguy hiểm)"
                    : "Safe Mode ON (blocks destructive actions)"
                  : lang === "vi"
                    ? "Bật chế độ Chỉ đọc (Safe Mode)"
                    : "Enable Read-only Safe Mode"
              }
              aria-label="Safe Mode"
              className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors ${
                safeMode
                  ? "bg-warning-bg text-warning"
                  : "text-muted hover:bg-item-hover hover:text-foreground"
              }`}
            >
              <ShieldCheck className="size-3.5" />
              {safeMode && (
                <span className="hidden sm:inline">
                  {lang === "vi" ? "Chỉ đọc" : "Safe"}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleSync()}
              disabled={syncing}
              title={t("topbar.sync")}
              aria-label={t("topbar.sync")}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-item-hover hover:text-foreground"
            >
              <RefreshCw className={`size-3.5 ${syncing ? "animate-spin" : ""}`} />
            </button>

            <button
              type="button"
              onClick={() => void lockVault()}
              title={t("nav.lockVault")}
              aria-label={t("nav.lockVault")}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-item-hover hover:text-foreground"
            >
              <Lock className="size-3.5" />
            </button>

            {activeSection === "fleet" ? (
              <button
                type="button"
                onClick={() => openAddServerModal(null)}
                className="ml-1 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-2.5 text-xs font-medium whitespace-nowrap text-primary-foreground transition-colors hover:bg-primary-hover"
              >
                <Plus className="size-3.5" />
                <span className="hidden sm:inline">{t("dash.addServer")}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleQuickSsh()}
                disabled={sshBusy}
                className="ml-1 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-2.5 text-xs font-medium whitespace-nowrap text-primary-foreground transition-colors hover:bg-primary-hover"
              >
                {sshBusy ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Terminal className="size-3.5" />
                )}
                <span>SSH</span>
              </button>
            )}
          </div>
        )}

        <div className="flex h-full items-stretch">
          <button
            type="button"
            onClick={handleMinimize}
            aria-label={lang === "vi" ? "Thu nhỏ" : "Minimize"}
            className="inline-flex h-full w-11 cursor-pointer items-center justify-center text-muted transition-colors hover:bg-item-hover hover:text-foreground"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <path d="M1 5H9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </button>

          <button
            type="button"
            onClick={handleToggleMaximize}
            aria-label={maximized ? "Restore" : "Maximize"}
            className="inline-flex h-full w-11 cursor-pointer items-center justify-center text-muted transition-colors hover:bg-item-hover hover:text-foreground"
          >
            {maximized ? (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <path
                  d="M3 3V1.5H8.5V7H7"
                  stroke="currentColor"
                  strokeWidth="1.15"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <rect
                  x="1.5"
                  y="3"
                  width="5.5"
                  height="5.5"
                  rx="0.5"
                  stroke="currentColor"
                  strokeWidth="1.15"
                />
              </svg>
            ) : (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <rect
                  x="1.5"
                  y="1.5"
                  width="7"
                  height="7"
                  rx="0.6"
                  stroke="currentColor"
                  strokeWidth="1.15"
                />
              </svg>
            )}
          </button>

          <button
            type="button"
            onClick={handleClose}
            aria-label={lang === "vi" ? "Đóng" : "Close"}
            className="inline-flex h-full w-11 cursor-pointer items-center justify-center text-muted transition-colors hover:bg-[#e81123] hover:text-white"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <path
                d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
};
