import { create } from "zustand";
import { api } from "../lib/api";
import { connectServerBatch } from "../lib/autoConnect";
import { extractErrorMessage } from "../lib/format";
import type {
  ActiveSection,
  AppSettings,
  AppUpdateInfo,
  ConnectionTestResult,
  DemoVpsStatus,
  ServerMetrics,
  ServerRecord,
  SnippetRecord,
  SshKeyRecord,
  VaultStatus,
} from "../lib/types";

export interface TerminalTab {
  sessionId: string;
  serverId: string;
  title: string;
  closed: boolean;
}

export interface ConfirmDialogOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  danger?: boolean;
}

export interface ConfirmDialogState extends ConfirmDialogOptions {
  resolve: (ok: boolean) => void;
}

export interface ToastItem {
  id: string;
  kind: "success" | "error" | "info" | "warning";
  message: string;
}

export interface HostKeyPromptState {
  serverId: string;
  serverName: string;
  action: "connect" | "test";
  result: ConnectionTestResult;
}

export type ThemeMode = "light" | "dark";

const DEFAULT_TABS: ActiveSection[] = ["fleet", "monitor", "terminal", "files", "docker"];
let autoConnectRun: AbortController | null = null;
let vaultSession = 0;

function loadInitialTheme(): ThemeMode {
  try {
    return window.localStorage.getItem("nodepilot_theme") === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function applyThemeToDom(theme: ThemeMode) {
  try {
    document.documentElement.classList.toggle("dark", theme === "dark");
    window.localStorage.setItem("nodepilot_theme", theme);
  } catch {
    // ignore outside browser
  }
}

interface AppState {
  vault: VaultStatus;
  vaultLoading: boolean;
  activeSection: ActiveSection;
  openTabs: ActiveSection[];
  selectedServerId: string | null;
  servers: ServerRecord[];
  sshKeys: SshKeyRecord[];
  snippets: SnippetRecord[];
  demoStatus: DemoVpsStatus;
  metricsByServer: Record<string, ServerMetrics>;
  dockerCountByServer: Record<string, number>;
  terminalTabs: TerminalTab[];
  activeTerminalId: string | null;
  commandPaletteOpen: boolean;
  mobileNavOpen: boolean;
  serverModalOpen: boolean;
  editingServer: ServerRecord | null;
  deleteConfirmServer: ServerRecord | null;
  confirmDialog: ConfirmDialogState | null;
  toasts: ToastItem[];
  hostKeyPrompt: HostKeyPromptState | null;
  hostKeyQueue: HostKeyPromptState[];
  connectingServerIds: string[];
  autoConnecting: boolean;
  appSettings: AppSettings;
  lang: "vi" | "en";
  theme: ThemeMode;
  hideIps: boolean;
  safeMode: boolean;
  updateInfo: AppUpdateInfo | null;

  setActiveSection: (section: ActiveSection) => void;
  closeTab: (section: ActiveSection) => void;
  closeOtherTabs: (section: ActiveSection) => void;
  closeTabsToRight: (section: ActiveSection) => void;
  closeAllTabs: () => void;
  setSelectedServerId: (id: string | null) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setMobileNavOpen: (open: boolean) => void;
  openAddServerModal: (server?: ServerRecord | null) => void;
  closeServerModal: () => void;
  setHostKeyPrompt: (prompt: HostKeyPromptState | null) => void;
  setAppSettings: (settings: AppSettings) => void;
  setLang: (lang: "vi" | "en") => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setHideIps: (hide: boolean) => void;
  toggleHideIps: () => void;
  toggleSafeMode: () => void;
  checkAppUpdate: () => Promise<void>;
  deleteServerById: (server: ServerRecord) => Promise<void>;
  confirmDeleteServer: () => Promise<void>;
  cancelDeleteServer: () => void;
  askConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  resolveConfirm: (ok: boolean) => void;
  pushToast: (kind: ToastItem["kind"], message: string) => void;
  dismissToast: (id: string) => void;

  refreshVault: () => Promise<void>;
  setupVault: (password: string) => Promise<void>;
  unlockVault: (password: string) => Promise<void>;
  autoConnectSavedServers: () => Promise<void>;
  lockVault: () => Promise<void>;

  refreshAll: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshServers: () => Promise<void>;
  refreshSshKeys: () => Promise<void>;
  refreshSnippets: () => Promise<void>;
  refreshDemoStatus: () => Promise<void>;

  setServerMetrics: (serverId: string, metrics: ServerMetrics) => void;
  setDockerCount: (serverId: string, count: number) => void;
  addTerminalTab: (tab: TerminalTab) => void;
  setActiveTerminalId: (sessionId: string | null) => void;
  markTerminalClosed: (sessionId: string) => void;
  removeTerminalTab: (sessionId: string) => void;
}

const initialTheme = loadInitialTheme();
applyThemeToDom(initialTheme);

export const useAppStore = create<AppState>((set, get) => ({
  vault: { initialized: false, unlocked: false },
  vaultLoading: true,
  activeSection: "fleet",
  openTabs: DEFAULT_TABS,
  selectedServerId: null,
  servers: [],
  sshKeys: [],
  snippets: [],
  demoStatus: {
    running: false,
    host: "127.0.0.1",
    port: 0,
    username: "root",
    password: "",
    serverId: null,
  },
  metricsByServer: {},
  dockerCountByServer: {},
  terminalTabs: [],
  activeTerminalId: null,
  commandPaletteOpen: false,
  mobileNavOpen: false,
  serverModalOpen: false,
  editingServer: null,
  deleteConfirmServer: null,
  confirmDialog: null,
  toasts: [],
  hostKeyPrompt: null,
  hostKeyQueue: [],
  connectingServerIds: [],
  autoConnecting: false,
  appSettings: {
    autoLockMins: 15,
    defaultMonitorIntervalSecs: 3,
    terminalFontSize: 13,
    defaultSshTimeoutSecs: 15,
    confirmDangerousCommands: true,
    autoConnectOnUnlock: false,
  },
  lang: (() => {
    try {
      const saved = window.localStorage.getItem("nodepilot_lang");
      return saved === "en" ? "en" : "vi";
    } catch {
      return "vi";
    }
  })(),
  theme: initialTheme,
  hideIps: (() => {
    try {
      return window.localStorage.getItem("nodepilot_hide_ips") !== "0";
    } catch {
      return true;
    }
  })(),
  safeMode: (() => {
    try {
      return window.localStorage.getItem("hostdeck_safe_mode") === "1";
    } catch {
      return false;
    }
  })(),
  updateInfo: null,

  setActiveSection: (activeSection) =>
    set((s) => ({
      activeSection,
      mobileNavOpen: false,
      openTabs: s.openTabs.includes(activeSection)
        ? s.openTabs
        : [...s.openTabs, activeSection],
    })),

  closeTab: (section) =>
    set((s) => {
      if (s.openTabs.length <= 1) return s;
      const remaining = s.openTabs.filter((t) => t !== section);
      const nextActive =
        s.activeSection === section
          ? remaining[remaining.length - 1] ?? "fleet"
          : s.activeSection;
      return { openTabs: remaining, activeSection: nextActive };
    }),

  closeOtherTabs: (section) =>
    set((s) => s.openTabs.includes(section) ? { openTabs: [section], activeSection: section } : s),

  closeTabsToRight: (section) =>
    set((s) => {
      const index = s.openTabs.indexOf(section);
      if (index < 0) return s;
      const remaining = s.openTabs.slice(0, index + 1);
      return {
        openTabs: remaining,
        activeSection: remaining.includes(s.activeSection) ? s.activeSection : section,
      };
    }),

  closeAllTabs: () => set({ openTabs: ["fleet"], activeSection: "fleet" }),

  setSelectedServerId: (selectedServerId) => set({ selectedServerId }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setMobileNavOpen: (mobileNavOpen) => set({ mobileNavOpen }),
  openAddServerModal: (server = null) =>
    set({ serverModalOpen: true, editingServer: server }),
  closeServerModal: () => set({ serverModalOpen: false, editingServer: null }),
  setHostKeyPrompt: (prompt) => set((s) => {
    if (!prompt) return { hostKeyPrompt: s.hostKeyQueue[0] ?? null, hostKeyQueue: s.hostKeyQueue.slice(1) };
    if (!s.hostKeyPrompt || s.hostKeyPrompt.serverId === prompt.serverId) return { hostKeyPrompt: prompt };
    return { hostKeyQueue: [...s.hostKeyQueue.filter((item) => item.serverId !== prompt.serverId), prompt] };
  }),
  setAppSettings: (appSettings) => set({ appSettings }),

  setLang: (lang) => {
    try {
      window.localStorage.setItem("nodepilot_lang", lang);
    } catch {
      // ignore
    }
    set({ lang });
  },

  setTheme: (theme) => {
    applyThemeToDom(theme);
    set({ theme });
  },

  toggleTheme: () => {
    const next: ThemeMode = get().theme === "dark" ? "light" : "dark";
    applyThemeToDom(next);
    set({ theme: next });
  },

  setHideIps: (hideIps) => {
    try {
      window.localStorage.setItem("nodepilot_hide_ips", hideIps ? "1" : "0");
    } catch {
      // ignore
    }
    set({ hideIps });
  },

  toggleHideIps: () => {
    const next = !get().hideIps;
    try {
      window.localStorage.setItem("nodepilot_hide_ips", next ? "1" : "0");
    } catch {
      // ignore
    }
    set({ hideIps: next });
  },

  toggleSafeMode: () => {
    const next = !get().safeMode;
    try {
      window.localStorage.setItem("hostdeck_safe_mode", next ? "1" : "0");
    } catch {
      // ignore
    }
    set({ safeMode: next });
    const lang = get().lang;
    get().pushToast(
      next ? "warning" : "info",
      next
        ? lang === "vi"
          ? "Đã bật chế độ Chỉ đọc (Safe Mode): khóa các thao tác xóa/dừng."
          : "Read-only Safe Mode enabled: destructive actions are blocked."
        : lang === "vi"
          ? "Đã tắt chế độ Chỉ đọc (Safe Mode)."
          : "Safe Mode disabled."
    );
  },

  checkAppUpdate: async () => {
    try {
      const info = await api.appCheckUpdate();
      set({ updateInfo: info });
    } catch {
      // offline or rate-limited; stay silent
    }
  },

  deleteServerById: async (server) => {
    if (get().safeMode) {
      get().pushToast(
        "warning",
        get().lang === "vi"
          ? "Đang bật chế độ Chỉ đọc (Safe Mode). Tắt nút khiên trên thanh tiêu đề để xóa VPS."
          : "Safe Mode is active. Turn off the shield toggle to delete servers."
      );
      return;
    }
    set({ deleteConfirmServer: server });
  },

  cancelDeleteServer: () => set({ deleteConfirmServer: null }),

  askConfirm: (opts) =>
    new Promise<boolean>((resolve) => {
      if (opts.danger && get().safeMode) {
        get().pushToast(
          "warning",
          get().lang === "vi"
            ? "Chế độ Chỉ đọc (Safe Mode) đang chặn thao tác nguy hiểm này."
            : "Safe Mode blocked this destructive action."
        );
        resolve(false);
        return;
      }
      const prev = get().confirmDialog;
      if (prev) prev.resolve(false);
      set({ confirmDialog: { ...opts, resolve } });
    }),

  resolveConfirm: (ok) => {
    const cur = get().confirmDialog;
    set({ confirmDialog: null });
    if (cur) cur.resolve(ok);
  },

  confirmDeleteServer: async () => {
    const server = get().deleteConfirmServer;
    if (!server) return;
    const lang = get().lang;
    try {
      await api.deleteServer(server.id);
      set({ deleteConfirmServer: null });
      await get().refreshServers();
      get().pushToast(
        "info",
        lang === "vi" ? `Đã xóa máy chủ ${server.name}.` : `Deleted server ${server.name}.`
      );
    } catch (err) {
      get().pushToast("error", extractErrorMessage(err));
    }
  },

  pushToast: (kind, message) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, message }] }));
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 4500);
  },

  dismissToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  refreshVault: async () => {
    set({ vaultLoading: true });
    try {
      const vault = await api.vaultStatus();
      set({ vault, vaultLoading: false });
      if (vault.unlocked) {
        await get().refreshAll();
      }
    } catch (err) {
      set({ vaultLoading: false });
      get().pushToast("error", `Failed to read vault status: ${extractErrorMessage(err)}`);
    }
  },

  setupVault: async (password: string) => {
    const vault = await api.vaultSetup(password);
    set({ vault });
    await get().refreshAll();
    const lang = get().lang;
    get().pushToast("success", lang === "vi" ? "Đã tạo và mã hóa két cục bộ." : "Vault created and encrypted.");
  },

  unlockVault: async (password: string) => {
    const session = ++vaultSession;
    const vault = await api.vaultUnlock(password);
    if (session !== vaultSession) return;
    set({ vault });
    await get().refreshAll();
    if (session !== vaultSession || !get().vault.unlocked) return;
    const lang = get().lang;
    get().pushToast("success", lang === "vi" ? "Đã mở khóa két cục bộ." : "Vault unlocked.");
    void get().autoConnectSavedServers();
  },

  autoConnectSavedServers: async () => {
    const state = get();
    if (autoConnectRun || !state.vault.unlocked || !state.appSettings.autoConnectOnUnlock) return;
    const servers = state.servers.filter((server) => !server.connected);
    if (!servers.length) return;
    const controller = new AbortController();
    autoConnectRun = controller;
    let failed = 0;
    set({ autoConnecting: true, connectingServerIds: servers.map((server) => server.id) });
    try {
      await connectServerBatch(servers, {
        signal: controller.signal,
        shouldConnect: (server) => get().vault.unlocked &&
          get().servers.some((current) => current.id === server.id && !current.connected) &&
          get().hostKeyPrompt?.serverId !== server.id && !get().hostKeyQueue.some((item) => item.serverId === server.id),
        connect: (id) => api.connectServer(id, false),
        onResult: (server, result) => {
          if (result.hostKeyStatus === "unknown" || result.hostKeyStatus === "mismatch") {
            get().setHostKeyPrompt({ serverId: server.id, serverName: server.name, action: "connect", result });
          } else if (result.ok) {
            set((s) => ({ servers: s.servers.map((current) => current.id === server.id
              ? { ...current, connected: true, latencyMs: result.latencyMs, hostKeyFingerprint: result.fingerprint, osInfo: result.osInfo || current.osInfo }
              : current) }));
          } else {
            failed++;
            get().pushToast("error", `${server.name}: ${result.message}`);
          }
        },
        onError: (server, error) => {
          failed++;
          get().pushToast("error", `${server.name}: ${extractErrorMessage(error)}`);
        },
        onFinish: (server) => set((s) => ({ connectingServerIds: s.connectingServerIds.filter((id) => id !== server.id) })),
      });
      if (!controller.signal.aborted) {
        const current = get();
        const ids = new Set(servers.map((server) => server.id));
        const connected = current.servers.filter((server) => ids.has(server.id) && server.connected).length;
        const needsTrust = [...current.hostKeyQueue, ...(current.hostKeyPrompt ? [current.hostKeyPrompt] : [])]
          .filter((prompt) => ids.has(prompt.serverId)).length;
        const lang = current.lang;
        get().pushToast(failed ? "warning" : "info", lang === "vi"
          ? `Tự kết nối: ${connected} thành công, ${needsTrust} chờ xác nhận, ${failed} thất bại.`
          : `Auto-connect: ${connected} connected, ${needsTrust} need approval, ${failed} failed.`);
      }
    } finally {
      if (autoConnectRun === controller) {
        autoConnectRun = null;
        set({ autoConnecting: false, connectingServerIds: [] });
      }
    }
  },

  lockVault: async () => {
    ++vaultSession;
    autoConnectRun?.abort();
    autoConnectRun = null;
    set({ autoConnecting: false, connectingServerIds: [], hostKeyPrompt: null, hostKeyQueue: [] });
    const vault = await api.vaultLock();
    set({
      vault,
      terminalTabs: [],
      activeTerminalId: null,
      metricsByServer: {},
      dockerCountByServer: {},
    });
    const lang = get().lang;
    get().pushToast(
      "info",
      lang === "vi"
        ? "Đã khóa két và đóng các phiên SSH đang mở."
        : "Vault locked and active SSH sessions closed."
    );
  },

  refreshAll: async () => {
    await Promise.all([
      get().refreshServers(),
      get().refreshSshKeys(),
      get().refreshSnippets(),
      get().refreshDemoStatus(),
      get().refreshSettings(),
    ]);
  },

  refreshSettings: async () => {
    try {
      const appSettings = await api.settingsGet();
      set({ appSettings });
    } catch {
      // Keep default settings
    }
  },

  refreshServers: async () => {
    const servers = await api.listServers();
    set((s) => {
      const stillValid = servers.some((srv) => srv.id === s.selectedServerId);
      return {
        servers,
        metricsByServer: Object.fromEntries(
          Object.entries(s.metricsByServer).filter(([id]) => servers.some((server) => server.id === id && server.connected)),
        ),
        selectedServerId: stillValid
          ? s.selectedServerId
          : servers[0]?.id ?? null,
      };
    });
  },

  refreshSshKeys: async () => {
    const sshKeys = await api.listSshKeys();
    set({ sshKeys });
  },

  refreshSnippets: async () => {
    const snippets = await api.listSnippets();
    set({ snippets });
  },

  refreshDemoStatus: async () => {
    const demoStatus = await api.demoVpsStatus();
    set({ demoStatus });
  },

  setServerMetrics: (serverId, metrics) =>
    set((s) => ({
      metricsByServer: { ...s.metricsByServer, [serverId]: metrics },
    })),

  setDockerCount: (serverId, count) =>
    set((s) => ({
      dockerCountByServer: { ...s.dockerCountByServer, [serverId]: count },
    })),

  addTerminalTab: (tab) =>
    set((s) => ({
      terminalTabs: [...s.terminalTabs, tab],
      activeTerminalId: tab.sessionId,
    })),

  setActiveTerminalId: (activeTerminalId) => set({ activeTerminalId }),

  markTerminalClosed: (sessionId) =>
    set((s) => ({
      terminalTabs: s.terminalTabs.map((t) =>
        t.sessionId === sessionId ? { ...t, closed: true } : t
      ),
    })),

  removeTerminalTab: (sessionId) =>
    set((s) => {
      const remaining = s.terminalTabs.filter((t) => t.sessionId !== sessionId);
      const nextActive =
        s.activeTerminalId === sessionId
          ? remaining[remaining.length - 1]?.sessionId ?? null
          : s.activeTerminalId;
      return { terminalTabs: remaining, activeTerminalId: nextActive };
    }),
}));
