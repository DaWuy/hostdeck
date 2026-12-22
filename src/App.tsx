import React, { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { Loader2 } from "lucide-react";
import { api } from "./lib/api";
import { extractErrorMessage } from "./lib/format";
import { useAppStore } from "./stores/appStore";
import type { AlertEvent, SshReconnectEvent } from "./lib/types";
import { VaultGate } from "./components/vault/VaultGate";
import { WindowTitlebar } from "./components/layout/WindowTitlebar";
import { Sidebar } from "./components/layout/Sidebar";
import { WorkspaceTabs } from "./components/layout/WorkspaceTabs";
import { StatusBar } from "./components/layout/StatusBar";
import { UpdateProgressModal } from "./components/layout/UpdateProgressModal";
import { CommandPalette } from "./components/layout/CommandPalette";
import { HostKeyModal } from "./components/common/HostKeyModal";
import { McpApprovalModal } from "./components/common/McpApprovalModal";
import { ToastContainer } from "./components/common/ToastContainer";
import { DeleteServerModal } from "./components/ui/DeleteServerModal";
import { ConfirmModal } from "./components/ui/ConfirmModal";
import { ServerFormModal } from "./components/fleet/ServerFormModal";
import { FleetView } from "./components/fleet/FleetView";
import { MonitorView } from "./components/monitor/MonitorView";
import { TerminalView } from "./components/terminal/TerminalView";
import { FileManagerView } from "./components/files/FileManagerView";
import { ServicesLogsView } from "./components/services/ServicesLogsView";
import { PortsView } from "./components/ports/PortsView";
import { SecurityView } from "./components/security/SecurityView";
import { MaintenanceView } from "./components/maintenance/MaintenanceView";
import { DockerView } from "./components/docker/DockerView";
import { ProxySslView } from "./components/proxy/ProxySslView";
import { BackupView } from "./components/backups/BackupView";
import { FleetOpsView } from "./components/batch/FleetOpsView";
import { AlertsView } from "./components/alerts/AlertsView";
import { DiagnosticsView } from "./components/diagnostics/DiagnosticsView";
import { AiOpsView } from "./components/ai/AiOpsView";
import { AgentView } from "./components/agent/AgentView";
import { SshKeysView } from "./components/keys/SshKeysView";
import { AuditLogsView } from "./components/audit/AuditLogsView";
import { SettingsView } from "./components/settings/SettingsView";
import { AboutView } from "./components/about/AboutView";
import { DeployUptimeView } from "./components/deploy/DeployUptimeView";
import { DbViewerView } from "./components/database/DbViewerView";

export const App: React.FC = () => {
  const {
    vault,
    vaultLoading,
    activeSection,
    appSettings,
    theme,
    lang,
    mobileNavOpen,
    setMobileNavOpen,
    serverModalOpen,
    editingServer,
    closeServerModal,
    refreshVault,
    refreshServers,
    lockVault,
    pushToast,
  } = useAppStore();

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  useEffect(() => {
    // The backend starts with Safe Mode off; hand it the saved choice before unlocking.
    void api
      .safeModeSet(useAppStore.getState().safeMode)
      .catch((e) => pushToast("error", extractErrorMessage(e)))
      .finally(() => void refreshVault());
  }, [refreshVault, pushToast]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileNavOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileNavOpen, setMobileNavOpen]);

  // Idle Auto-Lock Watcher
  useEffect(() => {
    if (!vault.unlocked || appSettings.autoLockMins <= 0) return;
    const timeoutMs = appSettings.autoLockMins * 60 * 1000;
    const msg =
      lang === "vi"
        ? `Đã tự khóa sau ${appSettings.autoLockMins} phút.`
        : `Locked after ${appSettings.autoLockMins}m idle.`;

    let timerId = window.setTimeout(() => {
      pushToast("warning", msg);
      void lockVault();
    }, timeoutMs);

    const resetIdleTimer = () => {
      window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        pushToast("warning", msg);
        void lockVault();
      }, timeoutMs);
    };

    const events = ["mousemove", "keydown", "mousedown", "wheel", "touchstart"] as const;
    events.forEach((ev) => window.addEventListener(ev, resetIdleTimer, { passive: true }));
    return () => {
      window.clearTimeout(timerId);
      events.forEach((ev) => window.removeEventListener(ev, resetIdleTimer));
    };
  }, [vault.unlocked, appSettings.autoLockMins, lockVault, pushToast, lang]);

  useEffect(() => {
    if (!vault.unlocked) return;
    let active = true;
    let unlistenFn: (() => void) | undefined;
    let unlistenSrv: (() => void) | undefined;
    let unlistenSsh: (() => void) | undefined;

    listen<AlertEvent>("alert:triggered", (ev) => {
      if (!active) return;
      const severity = ev.payload.severity === "critical" ? "error" : "warning";
      pushToast(severity, ev.payload.message);
    })
      .then((fn) => {
        if (active) unlistenFn = fn;
        else fn();
      })
      .catch(() => {});

    listen("servers:changed", () => {
      if (!active) return;
      void refreshServers();
    })
      .then((fn) => {
        if (active) unlistenSrv = fn;
        else fn();
      })
      .catch(() => {});

    // my-edition: lost SSH connections are restored in the background
    listen<SshReconnectEvent>("ssh:reconnect", (ev) => {
      if (!active) return;
      const { name, status } = ev.payload;
      const vi = lang === "vi";
      if (status === "restored") {
        pushToast("success", vi ? `Đã tự kết nối lại ${name}.` : `Reconnected to ${name}.`);
      } else if (status === "retrying") {
        pushToast(
          "warning",
          vi ? `Mất kết nối ${name}, đang tự kết nối lại...` : `Lost ${name}, reconnecting...`
        );
      } else {
        pushToast(
          "error",
          vi
            ? `Không tự kết nối lại được ${name}. Bấm Kết nối để thử lại.`
            : `Could not reconnect to ${name}. Click Connect to try again.`
        );
      }
      void refreshServers();
    })
      .then((fn) => {
        if (active) unlistenSsh = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      active = false;
      if (unlistenFn) unlistenFn();
      if (unlistenSrv) unlistenSrv();
      if (unlistenSsh) unlistenSsh();
    };
  }, [vault.unlocked, pushToast, refreshServers, lang]);

  const rootClass = "flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground";

  if (vaultLoading) {
    return (
      <div className={rootClass}>
        <WindowTitlebar />
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted">
          <Loader2 className="size-4 animate-spin text-primary" />
          <span>{lang === "vi" ? "Đang tải..." : "Loading..."}</span>
        </div>
      </div>
    );
  }

  if (!vault.unlocked) {
    return (
      <div className={rootClass}>
        <WindowTitlebar />
        <VaultGate />
        <ToastContainer />
      </div>
    );
  }

  return (
    <div className={rootClass}>
      <WindowTitlebar />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Desktop Sidebar */}
        <div className="hidden h-full shrink-0 lg:block">
          <Sidebar />
        </div>

        {/* Mobile Slide-over Sidebar */}
        <div
          onClick={() => setMobileNavOpen(false)}
          className={`absolute inset-0 z-40 bg-black/40 transition-opacity duration-200 lg:hidden ${
            mobileNavOpen ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
          }`}
        />
        <div
          className={`absolute inset-y-0 left-0 z-50 h-full shadow-modal transition-transform duration-300 ease-out lg:hidden ${
            mobileNavOpen ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          <Sidebar />
        </div>

        {/* Main Workspace */}
        <div className="flex h-full min-w-0 flex-1 flex-col bg-background">
          <WorkspaceTabs />

          <main className="relative min-h-0 flex-1 overflow-hidden bg-background">
            {activeSection === "fleet" && <FleetView />}
            {activeSection === "monitor" && <MonitorView />}
            <TerminalView visible={activeSection === "terminal"} />
            {activeSection === "files" && <FileManagerView />}
            {activeSection === "services" && <ServicesLogsView />}
            {activeSection === "ports" && <PortsView />}
            {activeSection === "security" && <SecurityView />}
            {activeSection === "maintenance" && <MaintenanceView />}
            {activeSection === "docker" && <DockerView />}
            {activeSection === "proxy" && <ProxySslView />}
            {activeSection === "backups" && <BackupView />}
            {activeSection === "batch" && <FleetOpsView />}
            {activeSection === "alerts" && <AlertsView />}
            {activeSection === "diagnostics" && <DiagnosticsView />}
            {activeSection === "ai" && <AiOpsView />}
            {activeSection === "agent" && <AgentView />}
            {activeSection === "keys" && <SshKeysView />}
            {activeSection === "audit" && <AuditLogsView />}
            {activeSection === "settings" && <SettingsView />}
            {activeSection === "about" && <AboutView />}
            {activeSection === "deploy" && <DeployUptimeView />}
            {activeSection === "database" && <DbViewerView />}
          </main>

          <StatusBar />
        </div>
      </div>

      <CommandPalette />
      <HostKeyModal />
      <McpApprovalModal />
      <DeleteServerModal />
      <ConfirmModal />
      <UpdateProgressModal />
      {serverModalOpen && (
        <ServerFormModal
          initial={editingServer}
          onClose={closeServerModal}
        />
      )}
      <ToastContainer />
    </div>
  );
};

export default App;
