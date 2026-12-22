import React, { useEffect, useMemo, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { listen } from "@tauri-apps/api/event";
import {
  Terminal as TerminalIcon,
  Plus,
  X,
  Play,
  Trash2,
  Plug,
  Loader2,
  ChevronsRight,
  ChevronsLeft,
  Columns2,
  Rows2,
  Radio,
  Search,
  Eraser,
  Unplug,
  CircleDot,
  FolderOpen,
  GripVertical,
  Copy,
  ClipboardPaste,
  History,
  CornerDownLeft,
  BookmarkPlus,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import {
  TerminalInputTracker,
  appendTerminalHistory,
  loadTerminalHistory,
  saveTerminalHistory,
  type TerminalHistoryEntry,
} from "../../lib/terminalHistory";
import type { TerminalClosedEvent, TerminalDataEvent } from "../../lib/types";
import { useSnippetOrder } from "./useSnippetOrder";
import { SplitResizer, splitTemplate, useSplitRatio } from "./SplitResizer";
import { createCopyKeyHandler } from "./terminalCopy";
import { looksSecret, whenEchoed } from "./historyGuard";

interface Props {
  visible: boolean;
}

interface XTermInstance {
  term: XTerm;
  fit: FitAddon;
  observer: ResizeObserver;
}

type SplitMode = "single" | "vertical" | "horizontal";

export const TerminalView: React.FC<Props> = ({ visible }) => {
  const {
    servers,
    selectedServerId,
    terminalTabs,
    activeTerminalId,
    snippets,
    appSettings,
    addTerminalTab,
    setActiveTerminalId,
    setSelectedServerId,
    markTerminalClosed,
    removeTerminalTab,
    refreshSnippets,
    refreshServers,
    setHostKeyPrompt,
    pushToast,
  } = useAppStore();
  const { t, lang } = useT();

  const selectedServer = servers.find((s) => s.id === selectedServerId) ?? null;
  const snippetOrder = useSnippetOrder(snippets); // my-edition: drag-to-reorder rail

  const instancesRef = useRef<Map<string, XTermInstance>>(new Map());
  const containersRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const pendingOutputRef = useRef<Map<string, string[]>>(new Map());

  const [opening, setOpening] = useState(false);
  const openingRef = useRef(false);
  const lastAutoKeyRef = useRef<string>("");
  const [connecting, setConnecting] = useState(false);
  const [splitMode, setSplitMode] = useState<SplitMode>("single");
  const { ratios: splitRatios, setRatio: setSplitRatio } = useSplitRatio(); // my-edition
  const [broadcastMode, setBroadcastMode] = useState(false);
  const broadcastRef = useRef(false);
  const tabsRef = useRef(terminalTabs);
  const [snippetsOpen, setSnippetsOpen] = useState(true);
  const [rightRailTab, setRightRailTab] = useState<"snippets" | "history">("snippets");
  const [historyEntries, setHistoryEntries] = useState<TerminalHistoryEntry[]>(() =>
    loadTerminalHistory()
  );
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyScope, setHistoryScope] = useState<"server" | "all">("server");
  const trackersRef = useRef<Map<string, TerminalInputTracker>>(new Map());
  const serversRef = useRef(servers);
  const historySearchRef = useRef<HTMLInputElement | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    sessionId: string;
    hasSelection: boolean;
  } | null>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");

  const [addingSnippet, setAddingSnippet] = useState(false);
  const [newSnipName, setNewSnipName] = useState("");
  const [newSnipCat, setNewSnipCat] = useState("Operations");
  const [newSnipCmd, setNewSnipCmd] = useState("");

  // v1.2 Session Recording (throttled buffer per session)
  const [recording, setRecording] = useState(false);
  const recordingRef = useRef(false);
  const logBufRef = useRef<Map<string, string>>(new Map());

  // v1.2 Parameterized Snippet Modal ({{varName}})
  const [snipPrompt, setSnipPrompt] = useState<{
    command: string;
    vars: string[];
    values: Record<string, string>;
  } | null>(null);

  useEffect(() => {
    recordingRef.current = recording;
  }, [recording]);

  // Flush buffered terminal recording chunks every 600ms
  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => {
      if (logBufRef.current.size === 0) return;
      const entries = Array.from(logBufRef.current.entries());
      logBufRef.current.clear();
      for (const [serverLabel, chunk] of entries) {
        if (chunk) {
          void api.terminalAppendSessionLog(serverLabel, chunk).catch(() => {});
        }
      }
    }, 600);
    return () => {
      window.clearInterval(timer);
      const entries = Array.from(logBufRef.current.entries());
      logBufRef.current.clear();
      for (const [serverLabel, chunk] of entries) {
        if (chunk) {
          void api.terminalAppendSessionLog(serverLabel, chunk).catch(() => {});
        }
      }
    };
  }, [recording]);

  useEffect(() => {
    broadcastRef.current = broadcastMode;
  }, [broadcastMode]);

  useEffect(() => {
    tabsRef.current = terminalTabs;
  }, [terminalTabs]);

  useEffect(() => {
    serversRef.current = servers;
  }, [servers]);

  useEffect(() => {
    saveTerminalHistory(historyEntries);
  }, [historyEntries]);

  useEffect(() => {
    if (!contextMenu) return;
    const dismiss = () => setContextMenu(null);
    window.addEventListener("click", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      window.removeEventListener("click", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [contextMenu]);

  const recordHistoryForSession = (sessionId: string, command: string) => {
    if (looksSecret(command)) return; // my-edition
    const tab = tabsRef.current.find((tb) => tb.sessionId === sessionId);
    const serverId = tab?.serverId ?? "global";
    const srv = serversRef.current.find((s) => s.id === serverId);
    const serverName = srv?.name ?? tab?.title ?? "VPS";
    setHistoryEntries((prev) => appendTerminalHistory(prev, command, serverId, serverName));
  };

  const writeRawToSession = (sessionId: string, payload: string) => {
    if (broadcastRef.current) {
      const openTabs = tabsRef.current.filter((tb) => !tb.closed);
      for (const tb of openTabs) {
        void api.terminalWrite(tb.sessionId, payload).catch(() => {});
      }
    } else {
      void api.terminalWrite(sessionId, payload).catch(() => {});
    }
  };

  const copySelectionFromSession = async (sessionId: string, silentIfEmpty = false) => {
    const inst = instancesRef.current.get(sessionId);
    if (!inst) return false;
    const sel = inst.term.getSelection();
    if (!sel) {
      if (!silentIfEmpty) {
        pushToast(
          "info",
          lang === "vi" ? "Hãy bôi đen nội dung trong terminal trước khi sao chép." : "Select text in the terminal first."
        );
      }
      return false;
    }
    try {
      await navigator.clipboard.writeText(sel);
      inst.term.clearSelection();
      pushToast("success", lang === "vi" ? "Đã sao chép vào bộ nhớ tạm." : "Copied to clipboard.");
      return true;
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
      return false;
    }
  };

  const pasteIntoSession = async (sessionId: string) => {
    const inst = instancesRef.current.get(sessionId);
    if (!inst) return;
    try {
      const text = await navigator.clipboard.readText();
      if (!text) return;
      // my-edition: xterm's own paste, so it takes the same path as Ctrl+V and typing
      inst.term.paste(text);
      inst.term.focus();
    } catch (err) {
      pushToast(
        "error",
        lang === "vi"
          ? `Không đọc được clipboard: ${extractErrorMessage(err)}`
          : `Failed to read clipboard: ${extractErrorMessage(err)}`
      );
    }
  };

  useEffect(() => {
    for (const inst of instancesRef.current.values()) {
      inst.term.options.fontSize = appSettings.terminalFontSize || 13;
      try {
        inst.fit.fit();
      } catch {
        // Ignore fit error while hidden
      }
    }
  }, [appSettings.terminalFontSize]);

  useEffect(() => {
    const unlistenData = listen<TerminalDataEvent>("terminal:data", (ev) => {
      const { sessionId, data } = ev.payload;
      const inst = instancesRef.current.get(sessionId);
      if (inst) {
        inst.term.write(data);
      } else {
        const q = pendingOutputRef.current.get(sessionId) ?? [];
        q.push(data);
        pendingOutputRef.current.set(sessionId, q);
      }
      if (recordingRef.current && data) {
        const tab = tabsRef.current.find((tb) => tb.sessionId === sessionId);
        const label = tab ? tab.title : sessionId.slice(0, 8);
        logBufRef.current.set(label, (logBufRef.current.get(label) ?? "") + data);
      }
    });

    const unlistenClosed = listen<TerminalClosedEvent>("terminal:closed", (ev) => {
      const { sessionId, reason } = ev.payload;
      const inst = instancesRef.current.get(sessionId);
      if (inst) {
        inst.term.writeln(`\r\n\x1b[33m[NodePilot] ${reason}\x1b[0m`);
      }
      markTerminalClosed(sessionId);
    });

    return () => {
      void unlistenData.then((fn) => fn());
      void unlistenClosed.then((fn) => fn());
    };
  }, [markTerminalClosed]);

  // Mount xterm instances for any new tabs
  useEffect(() => {
    for (const tab of terminalTabs) {
      if (instancesRef.current.has(tab.sessionId)) continue;
      const hostEl = containersRef.current.get(tab.sessionId);
      if (!hostEl) continue;

      const term = new XTerm({
        cursorBlink: true,
        cursorStyle: "block",
        fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
        fontSize: appSettings.terminalFontSize || 13,
        lineHeight: 1.32,
        scrollback: 5000,
        theme: {
          background: "#0d0f14",
          foreground: "#dce2ee",
          cursor: "#e6eaf2",
          cursorAccent: "#0d0f14",
          selectionBackground: "rgba(59, 130, 246, 0.3)",
          black: "#1c202b",
          red: "#f87171",
          green: "#4ade80",
          yellow: "#fbbf24",
          blue: "#60a5fa",
          magenta: "#c084fc",
          cyan: "#2dd4bf",
          white: "#e6eaf2",
          brightBlack: "#555e73",
          brightRed: "#fca5a5",
          brightGreen: "#86efac",
          brightYellow: "#fde68a",
          brightBlue: "#93c5fd",
          brightMagenta: "#d8b4fe",
          brightCyan: "#5eead4",
          brightWhite: "#ffffff",
        },
      });

      const fit = new FitAddon();
      term.loadAddon(fit);
      term.loadAddon(new WebLinksAddon());
      term.open(hostEl);

      const buffered = pendingOutputRef.current.get(tab.sessionId);
      if (buffered) {
        for (const chunk of buffered) term.write(chunk);
        pendingOutputRef.current.delete(tab.sessionId);
      }

      // my-edition: Ctrl+C with a selection copies instead of interrupting the program
      const copyKeyHandler = createCopyKeyHandler(term, {
        writeText: (text) => navigator.clipboard.writeText(text),
        onError: (err) => pushToast("error", extractErrorMessage(err)),
      });
      term.attachCustomKeyEventHandler((ev) => {
        if (!copyKeyHandler(ev)) return false;
        const key = ev.key.toLowerCase();
        const mod = ev.ctrlKey || ev.metaKey;

        // my-edition: Ctrl+V / Ctrl+Shift+V. Kept from xterm (it would send ^V) but not
        // cancelled, so the browser pastes natively, without a clipboard permission prompt.
        if (mod && !ev.altKey && (ev.keyCode === 86 || key === "v")) return false;

        if (ev.type !== "keydown") return true;

        // Ctrl+Insert: always copy selection
        if (ev.ctrlKey && ev.key === "Insert") {
          void copySelectionFromSession(tab.sessionId, true);
          return false;
        }

        // Ctrl+Shift+F: open terminal search
        if (mod && ev.shiftKey && key === "f") {
          ev.preventDefault();
          setSearchOpen(true);
          return false;
        }

        // Ctrl+Shift+H: open searchable Command History panel
        if (mod && ev.shiftKey && key === "h") {
          ev.preventDefault();
          setSnippetsOpen(true);
          setRightRailTab("history");
          window.setTimeout(() => historySearchRef.current?.focus(), 40);
          return false;
        }

        return true;
      });

      term.onData((data) => {
        const tracker = trackersRef.current.get(tab.sessionId) ?? new TerminalInputTracker();
        trackersRef.current.set(tab.sessionId, tracker);
        for (const cmd of tracker.feed(data)) {
          // my-edition: never saves what was typed at a password prompt
          whenEchoed(term, cmd, () => recordHistoryForSession(tab.sessionId, cmd));
        }
        writeRawToSession(tab.sessionId, data);
      });

      const observer = new ResizeObserver(() => {
        if (hostEl.offsetWidth > 0 && hostEl.offsetHeight > 0) {
          try {
            fit.fit();
            void api.terminalResize(tab.sessionId, term.cols, term.rows).catch(() => {});
          } catch {
            // Ignore transient resize errors
          }
        }
      });
      observer.observe(hostEl);

      instancesRef.current.set(tab.sessionId, { term, fit, observer });

      requestAnimationFrame(() => {
        try {
          fit.fit();
          void api.terminalResize(tab.sessionId, term.cols, term.rows).catch(() => {});
          term.focus();
        } catch {
          // ignore
        }
      });
    }

    const aliveIds = new Set(terminalTabs.map((t) => t.sessionId));
    for (const [id, inst] of instancesRef.current.entries()) {
      if (!aliveIds.has(id)) {
        inst.observer.disconnect();
        inst.term.dispose();
        instancesRef.current.delete(id);
        containersRef.current.delete(id);
        trackersRef.current.delete(id);
      }
    }
  }, [terminalTabs, appSettings.terminalFontSize]);

  // Refit whenever visibility, active tab, or split mode changes
  useEffect(() => {
    if (!visible) return;
    const t = window.setTimeout(() => {
      for (const inst of instancesRef.current.values()) {
        try {
          inst.fit.fit();
        } catch {
          // ignore
        }
      }
      if (activeTerminalId) {
        instancesRef.current.get(activeTerminalId)?.term.focus();
      }
    }, 60);
    return () => window.clearTimeout(t);
  }, [visible, activeTerminalId, splitMode, snippetsOpen]);

  const handleOpenNewTab = async (autoSplit?: SplitMode) => {
    if (!selectedServer || openingRef.current) return;
    if (!selectedServer.connected) {
      pushToast(
        "warning",
        lang === "vi"
          ? `Kết nối tới ${selectedServer.name} trước.`
          : `Connect to ${selectedServer.name} first.`
      );
      return;
    }
    openingRef.current = true;
    setOpening(true);
    try {
      const sessionId = await api.terminalOpen(selectedServer.id, 120, 34);
      const countForServer =
        tabsRef.current.filter((t) => t.serverId === selectedServer.id).length + 1;
      addTerminalTab({
        sessionId,
        serverId: selectedServer.id,
        title: `${selectedServer.username}@${selectedServer.name}${
          countForServer > 1 ? ` #${countForServer}` : ""
        }`,
        closed: false,
      });
      if (autoSplit) setSplitMode(autoSplit);
    } catch (err) {
      pushToast(
        "error",
        lang === "vi"
          ? `Không mở được SSH shell: ${extractErrorMessage(err)}`
          : `Failed to open SSH shell: ${extractErrorMessage(err)}`
      );
    } finally {
      openingRef.current = false;
      setOpening(false);
    }
  };

  // Auto-switch (or auto-open) shell when user selects another VPS in Sidebar
  useEffect(() => {
    if (!selectedServerId) return;
    const srv = servers.find((s) => s.id === selectedServerId);
    const key = `${selectedServerId}:${Boolean(srv?.connected)}:${visible}`;
    if (lastAutoKeyRef.current === key) return;
    lastAutoKeyRef.current = key;

    const existing =
      tabsRef.current.find((tb) => tb.serverId === selectedServerId && !tb.closed) ??
      tabsRef.current.find((tb) => tb.serverId === selectedServerId);

    if (existing) {
      if (activeTerminalId !== existing.sessionId) {
        setActiveTerminalId(existing.sessionId);
      }
      return;
    }

    if (visible && srv?.connected && !openingRef.current) {
      void handleOpenNewTab();
    }
  }, [selectedServerId, selectedServer?.connected, visible, servers, activeTerminalId, setActiveTerminalId]);

  const handleSplitToggle = async (mode: "vertical" | "horizontal") => {
    if (splitMode === mode) {
      setSplitMode("single");
      return;
    }
    if (terminalTabs.length < 2 && selectedServer?.connected) {
      await handleOpenNewTab(mode);
    } else {
      setSplitMode(mode);
    }
  };

  const handleCloseTab = async (sessionId: string) => {
    try {
      await api.terminalClose(sessionId);
    } catch {
      // ignore if already closed
    }
    removeTerminalTab(sessionId);
    if (terminalTabs.length <= 2) {
      setSplitMode("single");
    }
  };

  const handleClearActive = () => {
    if (!activeTerminalId) return;
    instancesRef.current.get(activeTerminalId)?.term.clear();
  };

  const sendCommandToTerminal = async (command: string, execute = true, record = true) => {
    if (!activeTerminalId) {
      pushToast("warning", lang === "vi" ? "Mở phiên Terminal trước." : "Open a terminal session first.");
      return;
    }
    const clean = command.replace(/[\r\n]+$/, "");
    const payload = execute ? `${clean}\n` : clean;
    try {
      if (broadcastMode) {
        const openTabs = terminalTabs.filter((t) => !t.closed);
        await Promise.all(openTabs.map((t) => api.terminalWrite(t.sessionId, payload)));
      } else {
        await api.terminalWrite(activeTerminalId, payload);
      }
      if (execute) {
        if (record) recordHistoryForSession(activeTerminalId, clean);
      } else {
        // Sync local input tracker with inserted command so pressing Enter records it cleanly
        const tracker = trackersRef.current.get(activeTerminalId) ?? new TerminalInputTracker();
        trackersRef.current.set(activeTerminalId, tracker);
        tracker.feed(clean);
      }
      instancesRef.current.get(activeTerminalId)?.term.focus();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleRunSnippet = async (command: string) => {
    if (!activeTerminalId) {
      pushToast("warning", lang === "vi" ? "Mở phiên Terminal trước." : "Open a terminal session first.");
      return;
    }
    // my-edition: a variable must start with a letter or "_", so Go templates such as
    // docker's {{.Names}} pass through untouched instead of being prompted for.
    const matches = Array.from(command.matchAll(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_.-]*)\s*\}\}/g));
    const uniqueVars = Array.from(new Set(matches.map((m) => m[1])));
    if (uniqueVars.length > 0) {
      const initVals: Record<string, string> = {};
      for (const v of uniqueVars) initVals[v] = "";
      setSnipPrompt({ command, vars: uniqueVars, values: initVals });
      return;
    }
    await sendCommandToTerminal(command);
  };

  const handleSubmitSnipPrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snipPrompt) return;
    let resolved = snipPrompt.command;
    for (const v of snipPrompt.vars) {
      const re = new RegExp(`\\{\\{\\s*${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\}\\}`, "g");
      resolved = resolved.replace(re, snipPrompt.values[v] ?? "");
    }
    setSnipPrompt(null);
    await sendCommandToTerminal(resolved, true, false); // my-edition: values may be secrets
  };

  const handleAddSnippet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSnipName.trim() || !newSnipCmd.trim()) return;
    try {
      await api.upsertSnippet({
        name: newSnipName.trim(),
        category: newSnipCat.trim() || "General",
        command: newSnipCmd.trim(),
        description: "",
      });
      await refreshSnippets();
      setNewSnipName("");
      setNewSnipCmd("");
      setAddingSnippet(false);
      pushToast("success", "Snippet saved.");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleConnect = async () => {
    if (!selectedServer) return;
    setConnecting(true);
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
        pushToast("success", `Connected to ${selectedServer.name}.`);
      } else {
        pushToast("error", res.message);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setConnecting(false);
    }
  };

  // Visible panes in single vs split mode
  const visiblePaneIds = useMemo(() => {
    if (terminalTabs.length === 0) return new Set<string>();
    if (splitMode === "single" || terminalTabs.length === 1) {
      return new Set(activeTerminalId ? [activeTerminalId] : [terminalTabs[0].sessionId]);
    }
    const primary = activeTerminalId ?? terminalTabs[0].sessionId;
    const secondary =
      terminalTabs.find((t) => t.sessionId !== primary)?.sessionId ?? primary;
    return new Set([primary, secondary]);
  }, [terminalTabs, activeTerminalId, splitMode]);

  return (
    <div
      className={`h-full w-full flex overflow-hidden bg-[#0d0f14] ${
        visible ? "" : "hidden"
      }`}
    >
      {/* Main Terminal Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Toolbar matching Screenshot 2 */}
        <div className="h-11 shrink-0 bg-surface border-b border-border px-3 flex items-center justify-between gap-2 overflow-x-auto">
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="px-2 py-1 rounded bg-item-hover border border-border-strong text-[11px] font-mono-code text-foreground">
              bash
            </span>
            <span className="px-2 py-1 rounded bg-item-hover border border-border-strong text-[11px] font-mono-code text-muted">
              UTF-8
            </span>

            <button
              onClick={() => void handleSplitToggle("horizontal")}
              className={`px-2.5 py-1 rounded text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition ${
                splitMode === "horizontal"
                  ? "bg-primary-light border border-primary/30 text-primary"
                  : "np-btn"
              }`}
            >
              <Rows2 className="w-3.5 h-3.5" />
              {t("term.splitH")}
            </button>

            <button
              onClick={() => void handleSplitToggle("vertical")}
              className={`px-2.5 py-1 rounded text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition ${
                splitMode === "vertical"
                  ? "bg-primary-light border border-primary/30 text-primary"
                  : "np-btn"
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              {t("term.splitV")}
            </button>

            <button
              onClick={() => setBroadcastMode((b) => !b)}
              className={`px-2.5 py-1 rounded text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition ${
                broadcastMode
                  ? "bg-warning-bg border border-warning/30 text-warning"
                  : "np-btn"
              }`}
            >
              <Radio className="w-3.5 h-3.5" />
              {t("term.broadcast")}
            </button>

            <button
              onClick={() => setSearchOpen((s) => !s)}
              className="px-2.5 py-1 rounded text-[11px] font-medium np-btn flex items-center gap-1.5 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              {t("term.search")}
            </button>

            <button
              onClick={() => activeTerminalId && void copySelectionFromSession(activeTerminalId)}
              disabled={!activeTerminalId}
              className="px-2 py-1 rounded text-[11px] font-medium np-btn flex items-center gap-1 cursor-pointer disabled:opacity-40"
              title={lang === "vi" ? "Sao chép vùng chọn (Ctrl+C / Ctrl+Shift+C)" : "Copy selection (Ctrl+C / Ctrl+Shift+C)"}
            >
              <Copy className="w-3.5 h-3.5" />
              <span>{lang === "vi" ? "Chép" : "Copy"}</span>
            </button>

            <button
              onClick={() => activeTerminalId && void pasteIntoSession(activeTerminalId)}
              disabled={!activeTerminalId}
              className="px-2 py-1 rounded text-[11px] font-medium np-btn flex items-center gap-1 cursor-pointer disabled:opacity-40"
              title={lang === "vi" ? "Dán từ bộ nhớ tạm (Ctrl+V / Ctrl+Shift+V)" : "Paste from clipboard (Ctrl+V / Ctrl+Shift+V)"}
            >
              <ClipboardPaste className="w-3.5 h-3.5" />
              <span>{lang === "vi" ? "Dán" : "Paste"}</span>
            </button>

            <button
              onClick={() => {
                setSnippetsOpen(true);
                setRightRailTab("history");
                window.setTimeout(() => historySearchRef.current?.focus(), 40);
              }}
              className={`px-2 py-1 rounded text-[11px] font-medium flex items-center gap-1 cursor-pointer transition ${
                snippetsOpen && rightRailTab === "history"
                  ? "bg-primary-light border border-primary/30 text-primary"
                  : "np-btn"
              }`}
              title={lang === "vi" ? "Lịch sử lệnh đã chạy (Ctrl+Shift+H)" : "Command history (Ctrl+Shift+H)"}
            >
              <History className="w-3.5 h-3.5" />
              <span>{lang === "vi" ? "Lịch sử" : "History"}</span>
            </button>

            <button
              onClick={handleClearActive}
              disabled={!activeTerminalId}
              className="px-2.5 py-1 rounded text-[11px] font-medium np-btn flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <Eraser className="w-3.5 h-3.5" />
              {t("term.clear")}
            </button>

            <button
              onClick={() => {
                const next = !recording;
                setRecording(next);
                pushToast(
                  "info",
                  next
                    ? lang === "vi"
                      ? "Đang ghi lại phiên terminal vào tệp log cục bộ."
                      : "Recording terminal session to local log files."
                    : lang === "vi"
                    ? "Đã dừng ghi log phiên."
                    : "Stopped session recording."
                );
              }}
              className={`px-2.5 py-1 rounded text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition ${
                recording
                  ? "bg-danger-bg border border-danger/30 text-danger"
                  : "np-btn"
              }`}
              title={lang === "vi" ? "Ghi lại toàn bộ output ra tệp .log" : "Record terminal output to local .log file"}
            >
              <CircleDot className={`w-3.5 h-3.5 ${recording ? "animate-pulse" : ""}`} />
              <span>{recording ? (lang === "vi" ? "Đang ghi" : "Rec") : (lang === "vi" ? "Ghi log" : "Record")}</span>
            </button>

            <button
              onClick={() => void api.terminalOpenLogsDir().catch((err) => pushToast("error", extractErrorMessage(err)))}
              className="p-1.5 rounded np-btn text-muted hover:text-foreground cursor-pointer"
              title={lang === "vi" ? "Mở thư mục chứa file ghi log phiên" : "Open session logs folder"}
            >
              <FolderOpen className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={() => activeTerminalId && void handleCloseTab(activeTerminalId)}
              disabled={!activeTerminalId}
              className="px-2.5 py-1 rounded text-[11px] font-medium np-btn hover:text-error-strong flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <Unplug className="w-3.5 h-3.5" />
              {t("term.disconnect")}
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => void handleOpenNewTab()}
              disabled={opening || !selectedServer?.connected}
              className="px-2.5 py-1 rounded text-[11px] font-medium np-btn-primary flex items-center gap-1 cursor-pointer disabled:opacity-40"
            >
              {opening ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3 h-3" />}
              {t("term.newShell")}
            </button>
            {!snippetsOpen && (
              <button
                onClick={() => setSnippetsOpen(true)}
                className="p-1 rounded np-btn cursor-pointer"
                title="Show Snippets"
              >
                <ChevronsLeft className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Optional search hint bar */}
        {searchOpen && (
          <div className="px-3 py-1.5 bg-surface border-b border-border flex items-center gap-2 text-xs">
            <Search className="w-3.5 h-3.5 text-muted" />
            <input
              type="text"
              autoFocus
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && searchTerm && activeTerminalId) {
                  void api.terminalWrite(activeTerminalId, `\x12${searchTerm}`);
                }
              }}
              placeholder="Press Enter to send reverse-i-search (Ctrl+R) into active shell..."
              className="flex-1 bg-transparent text-xs text-foreground placeholder:text-muted focus:outline-none font-mono-code"
            />
            <button
              onClick={() => setSearchOpen(false)}
              className="text-muted hover:text-foreground cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Session Tab selector strip when multiple shells exist */}
        {terminalTabs.length > 1 && (
          <div className="h-8 bg-background border-b border-border px-2 flex items-center gap-1 overflow-x-auto">
            {terminalTabs.map((tab) => {
              const active = tab.sessionId === activeTerminalId;
              return (
                <div
                  key={tab.sessionId}
                  onClick={() => {
                    setActiveTerminalId(tab.sessionId);
                    if (tab.serverId !== selectedServerId) {
                      setSelectedServerId(tab.serverId);
                    }
                  }}
                  className={`flex items-center gap-2 px-2.5 py-1 rounded text-[11px] font-mono-code cursor-pointer ${
                    active
                      ? "bg-secondary text-foreground"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      tab.closed ? "bg-amber-400" : "bg-emerald-400"
                    }`}
                  />
                  <span>{tab.title}</span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCloseTab(tab.sessionId);
                    }}
                    className="hover:text-danger cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Terminal Panes Canvas */}
        <div className="flex-1 min-h-0 relative">
          {(() => {
            const activeTab = terminalTabs.find((tb) => tb.sessionId === activeTerminalId) ?? null;
            const selectedHasTab = selectedServer
              ? terminalTabs.some((tb) => tb.serverId === selectedServer.id)
              : false;
            const showEmptyOverlay =
              terminalTabs.length === 0 ||
              (splitMode === "single" &&
                selectedServer !== null &&
                !selectedHasTab &&
                activeTab?.serverId !== selectedServer.id);
            return (
              <>
                {terminalTabs.length > 0 && (
                  <div
                    className={`h-full w-full grid ${
                      showEmptyOverlay ? "hidden" : ""
                    } ${
                      splitMode === "vertical" && visiblePaneIds.size > 1
                        ? "divide-x divide-border"
                        : splitMode === "horizontal" && visiblePaneIds.size > 1
                        ? "divide-y divide-border"
                        : "grid-cols-1"
                    }`}
                    style={
                      splitMode !== "single" && visiblePaneIds.size > 1
                        ? splitTemplate(splitMode, splitRatios[splitMode])
                        : undefined
                    }
                  >
                    {terminalTabs.map((tab) => {
                      const isShown = visiblePaneIds.has(tab.sessionId);
                      const isFocused = tab.sessionId === activeTerminalId;
                      return (
                        <div
                          key={tab.sessionId}
                          onClick={() => setActiveTerminalId(tab.sessionId)}
                          className={`min-h-0 min-w-0 flex flex-col bg-[#0d0f14] ${
                            isShown ? "" : "hidden"
                          }`}
                        >
                          {/* Subtle per-pane header */}
                          <div
                            className={`h-7 shrink-0 px-3 border-b border-[#1d212c] flex items-center justify-between text-[11px] font-mono-code ${
                              isFocused ? "text-foreground bg-surface" : "text-muted bg-[#0f1117]"
                            }`}
                          >
                            <span>{tab.title}:~ (SSH · bash)</span>
                            {broadcastMode && (
                              <span className="text-[10px] text-warning">BROADCAST</span>
                            )}
                          </div>
                          <div
                            ref={(el) => {
                              if (el) containersRef.current.set(tab.sessionId, el);
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setActiveTerminalId(tab.sessionId);
                              const inst = instancesRef.current.get(tab.sessionId);
                              setContextMenu({
                                x: Math.min(e.clientX, window.innerWidth - 210),
                                y: Math.min(e.clientY, window.innerHeight - 210),
                                sessionId: tab.sessionId,
                                hasSelection: Boolean(inst?.term.hasSelection()),
                              });
                            }}
                            className="flex-1 min-h-0 w-full"
                          />
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* my-edition: draggable split divider */}
                {terminalTabs.length > 0 &&
                  !showEmptyOverlay &&
                  splitMode !== "single" &&
                  visiblePaneIds.size > 1 && (
                    <SplitResizer
                      direction={splitMode}
                      pct={splitRatios[splitMode]}
                      onChange={(pct, persist) => setSplitRatio(splitMode, pct, persist)}
                      title={
                        lang === "vi"
                          ? "Kéo để chỉnh kích thước · Bấm đúp để về 50/50"
                          : "Drag to resize · Double-click to reset to 50/50"
                      }
                    />
                  )}

                {showEmptyOverlay && (
                  <div className="h-full flex items-center justify-center p-6">
                    <div className="max-w-sm w-full bg-surface border border-border-strong rounded-lg p-6 text-center space-y-3">
                      <TerminalIcon className="w-6 h-6 text-muted mx-auto" />
                      <div>
                        <div className="text-sm font-semibold text-foreground">
                          {selectedServer
                            ? `${selectedServer.name}${selectedServer.connected ? "" : " · Offline"}`
                            : t("term.noShell")}
                        </div>
                        <div className="text-xs text-muted mt-1">
                          {selectedServer
                            ? selectedServer.connected
                              ? lang === "vi"
                                ? `Mở phiên SSH bash trên ${selectedServer.name}.`
                                : `Open a bash PTY session on ${selectedServer.name}.`
                              : lang === "vi"
                              ? `Kết nối SSH tới ${selectedServer.name} để mở shell.`
                              : `Connect to ${selectedServer.name} to start a shell.`
                            : lang === "vi"
                            ? "Chọn một máy chủ ở thanh bên trái."
                            : "Select a server from the sidebar first."}
                        </div>
                      </div>
                      {selectedServer &&
                        (selectedServer.connected ? (
                          <button
                            onClick={() => void handleOpenNewTab()}
                            disabled={opening}
                            className="px-4 py-1.5 rounded-md text-xs font-medium np-btn-primary inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            {opening ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                            {t("term.openShell")}
                          </button>
                        ) : (
                          <button
                            onClick={() => void handleConnect()}
                            disabled={connecting}
                            className="px-4 py-1.5 rounded-md text-xs font-medium np-btn-primary inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            {connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plug className="w-3.5 h-3.5" />}
                            {lang === "vi" ? "Kết nối SSH" : "Connect Server"}
                          </button>
                        ))}
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </div>
      </div>

      {/* Right Snippets & Command History Rail */}
      {snippetsOpen && (
        <aside className="w-64 shrink-0 bg-surface border-l border-border flex flex-col">
          <div className="h-11 px-2.5 border-b border-border flex items-center justify-between gap-1">
            <div className="flex items-center gap-1 bg-background/60 p-0.5 rounded-md border border-border">
              <button
                onClick={() => setRightRailTab("snippets")}
                className={`px-2 py-1 rounded text-[11px] font-medium cursor-pointer transition ${
                  rightRailTab === "snippets"
                    ? "bg-secondary text-foreground"
                    : "text-muted hover:text-foreground"
                }`}
              >
                {t("term.snippets")}
              </button>
              <button
                onClick={() => setRightRailTab("history")}
                className={`px-2 py-1 rounded text-[11px] font-medium flex items-center gap-1 cursor-pointer transition ${
                  rightRailTab === "history"
                    ? "bg-secondary text-foreground"
                    : "text-muted hover:text-foreground"
                }`}
              >
                <span>{lang === "vi" ? "Lịch sử" : "History"}</span>
                {historyEntries.length > 0 && (
                  <span className="text-[10px] text-muted font-mono-code">
                    {historyEntries.length}
                  </span>
                )}
              </button>
            </div>
            <button
              onClick={() => setSnippetsOpen(false)}
              className="p-1 rounded text-muted hover:text-foreground hover:bg-secondary cursor-pointer"
              title="Collapse Panel"
            >
              <ChevronsRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {rightRailTab === "snippets" ? (
            <>
              <div
                ref={snippetOrder.listRef}
                className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-1.5 select-none"
              >
                {/* my-edition: drag-to-reorder rows */}
                {snippetOrder.sorted.map((snip, index) => (
                  <div
                    key={snip.id}
                    data-snippet-row
                    onClick={() => void handleRunSnippet(snip.command)}
                    title={snip.command}
                    style={snippetOrder.rowStyle(index, snip.id)}
                    className={`group px-3 py-2 rounded-md bg-surface-overlay hover:bg-secondary border flex items-center justify-between gap-2 cursor-pointer transition ${
                      snippetOrder.draggingId === snip.id
                        ? "border-primary/60 bg-secondary shadow-lg shadow-black/40"
                        : "border-[#252a38]"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        {...snippetOrder.handleProps(snip.id)}
                        title={lang === "vi" ? "Kéo để sắp xếp" : "Drag to reorder"}
                        className="-ml-1.5 p-0.5 shrink-0 cursor-grab active:cursor-grabbing touch-none text-[#5b647a] group-hover:text-foreground"
                      >
                        <GripVertical className="w-3 h-3" />
                      </span>
                      <span className="text-xs text-foreground truncate">{snip.name}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          void api.deleteSnippet(snip.id).then(refreshSnippets);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-0.5 text-muted hover:text-danger cursor-pointer"
                        title="Delete snippet"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                      <Play className="w-3 h-3 text-muted group-hover:text-foreground" />
                    </div>
                  </div>
                ))}

                {addingSnippet && (
                  <form
                    onSubmit={(e) => void handleAddSnippet(e)}
                    className="p-2.5 rounded-md bg-surface-overlay border border-border-strong space-y-2"
                  >
                    <input
                      type="text"
                      required
                      value={newSnipName}
                      onChange={(e) => setNewSnipName(e.target.value)}
                      placeholder="Snippet name"
                      className="w-full px-2 py-1.5 rounded np-input text-xs"
                    />
                    <input
                      type="text"
                      value={newSnipCat}
                      onChange={(e) => setNewSnipCat(e.target.value)}
                      placeholder="Category"
                      className="w-full px-2 py-1.5 rounded np-input text-xs"
                    />
                    <textarea
                      required
                      rows={2}
                      value={newSnipCmd}
                      onChange={(e) => setNewSnipCmd(e.target.value)}
                      placeholder={lang === "vi" ? "Lệnh (hỗ trợ biến {{service}})" : "Command (supports {{var}})"}
                      className="w-full px-2 py-1.5 rounded np-input font-mono-code text-[11px]"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setAddingSnippet(false)}
                        className="px-2 py-1 rounded text-[11px] np-btn cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="px-2.5 py-1 rounded text-[11px] np-btn-primary cursor-pointer"
                      >
                        Save
                      </button>
                    </div>
                  </form>
                )}
              </div>

              <div className="p-2.5 border-t border-border">
                <button
                  onClick={() => setAddingSnippet((v) => !v)}
                  className="w-full py-1.5 rounded-md np-btn text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t("term.newSnippet")}
                </button>
              </div>
            </>
          ) : (
            (() => {
              const activeTabServerId =
                terminalTabs.find((tb) => tb.sessionId === activeTerminalId)?.serverId ??
                selectedServerId;
              const q = historyQuery.trim().toLowerCase();
              const filteredHistory = historyEntries.filter((item) => {
                if (
                  historyScope === "server" &&
                  activeTabServerId &&
                  item.serverId !== activeTabServerId
                ) {
                  return false;
                }
                if (q && !item.command.toLowerCase().includes(q)) return false;
                return true;
              });
              return (
                <>
                  <div className="p-2.5 border-b border-border space-y-2">
                    <div className="relative">
                      <Search className="w-3 h-3 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        ref={historySearchRef}
                        type="text"
                        value={historyQuery}
                        onChange={(e) => setHistoryQuery(e.target.value)}
                        placeholder={lang === "vi" ? "Tìm lệnh đã chạy..." : "Search command history..."}
                        className="w-full pl-7 pr-2 py-1.5 rounded np-input text-[11px] font-mono-code"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-1 text-[11px]">
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => setHistoryScope("server")}
                          className={`px-2 py-0.5 rounded cursor-pointer ${
                            historyScope === "server"
                              ? "bg-primary-light text-primary font-medium"
                              : "text-muted hover:text-foreground"
                          }`}
                        >
                          {lang === "vi" ? "VPS này" : "This VPS"}
                        </button>
                        <button
                          onClick={() => setHistoryScope("all")}
                          className={`px-2 py-0.5 rounded cursor-pointer ${
                            historyScope === "all"
                              ? "bg-primary-light text-primary font-medium"
                              : "text-muted hover:text-foreground"
                          }`}
                        >
                          {lang === "vi" ? "Tất cả" : "All"}
                        </button>
                      </div>
                      {filteredHistory.length > 0 && (
                        <button
                          onClick={() => {
                            if (historyScope === "server" && activeTabServerId) {
                              setHistoryEntries((prev) =>
                                prev.filter((item) => item.serverId !== activeTabServerId)
                              );
                            } else {
                              setHistoryEntries([]);
                            }
                          }}
                          className="text-muted hover:text-danger cursor-pointer"
                          title={lang === "vi" ? "Xóa lịch sử đang hiển thị" : "Clear shown history"}
                        >
                          {lang === "vi" ? "Xóa" : "Clear"}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5">
                    {filteredHistory.length === 0 ? (
                      <div className="p-4 text-center text-[11px] text-muted leading-relaxed">
                        {lang === "vi"
                          ? "Chưa có lệnh nào được lưu. Gõ lệnh trong Terminal hoặc dùng phím ↑ / ↓ để gọi lại lệnh gần đây."
                          : "No saved commands yet. Run commands in the terminal or press Up / Down arrows to recall previous commands."}
                      </div>
                    ) : (
                      filteredHistory.map((item) => (
                        <div
                          key={item.id}
                          className="group p-2 rounded-md bg-surface-overlay hover:bg-secondary border border-[#252a38] space-y-1.5 transition"
                        >
                          <div
                            onClick={() => void sendCommandToTerminal(item.command, false)}
                            title={
                              lang === "vi"
                                ? "Bấm để chèn vào dòng lệnh (chưa chạy ngay)"
                                : "Click to insert into prompt without running"
                            }
                            className="font-mono-code text-[11px] text-foreground break-all line-clamp-2 cursor-pointer"
                          >
                            {item.command}
                          </div>
                          <div className="flex items-center justify-between gap-1 text-[10px] text-muted">
                            <span className="truncate">
                              {historyScope === "all" ? `${item.serverName} · ` : ""}
                              {item.count > 1 ? `×${item.count}` : ""}
                            </span>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                onClick={() => void sendCommandToTerminal(item.command, false)}
                                className="p-1 rounded hover:bg-background text-muted hover:text-foreground cursor-pointer"
                                title={lang === "vi" ? "Chèn vào dòng lệnh để sửa" : "Insert into prompt"}
                              >
                                <CornerDownLeft className="w-3 h-3" />
                              </button>
                              <button
                                onClick={() => void sendCommandToTerminal(item.command, true)}
                                className="p-1 rounded hover:bg-background text-muted hover:text-primary cursor-pointer"
                                title={lang === "vi" ? "Chạy lại ngay" : "Run again"}
                              >
                                <Play className="w-3 h-3" />
                              </button>
                              <button
                                onClick={() => {
                                  void navigator.clipboard
                                    .writeText(item.command)
                                    .then(() =>
                                      pushToast(
                                        "success",
                                        lang === "vi" ? "Đã sao chép lệnh." : "Command copied."
                                      )
                                    )
                                    .catch(() => {});
                                }}
                                className="p-1 rounded hover:bg-background text-muted hover:text-foreground cursor-pointer"
                                title={lang === "vi" ? "Sao chép lệnh" : "Copy command"}
                              >
                                <Copy className="w-3 h-3" />
                              </button>
                              <button
                                onClick={() => {
                                  setNewSnipName(item.command.slice(0, 32));
                                  setNewSnipCmd(item.command);
                                  setAddingSnippet(true);
                                  setRightRailTab("snippets");
                                }}
                                className="p-1 rounded hover:bg-background text-muted hover:text-foreground cursor-pointer"
                                title={lang === "vi" ? "Lưu thành Snippet" : "Save as snippet"}
                              >
                                <BookmarkPlus className="w-3 h-3" />
                              </button>
                              <button
                                onClick={() =>
                                  setHistoryEntries((prev) => prev.filter((x) => x.id !== item.id))
                                }
                                className="p-1 rounded hover:bg-background text-muted hover:text-danger cursor-pointer"
                                title={lang === "vi" ? "Xóa khỏi lịch sử" : "Remove from history"}
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </>
              );
            })()
          )}
        </aside>
      )}

      {/* Right-click Context Menu for Terminal Copy / Paste / History */}
      {contextMenu && (
        <div
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-48 rounded-lg border border-border-strong bg-surface p-1 shadow-modal text-xs"
        >
          <button
            disabled={!contextMenu.hasSelection}
            onClick={() => {
              const sid = contextMenu.sessionId;
              setContextMenu(null);
              void copySelectionFromSession(sid);
            }}
            className="w-full px-2.5 py-1.5 rounded flex items-center justify-between hover:bg-secondary text-foreground disabled:opacity-40 cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Copy className="w-3.5 h-3.5" />
              {lang === "vi" ? "Sao chép" : "Copy"}
            </span>
            <span className="text-[10px] text-muted font-mono-code">Ctrl+C</span>
          </button>
          <button
            onClick={() => {
              const sid = contextMenu.sessionId;
              setContextMenu(null);
              void pasteIntoSession(sid);
            }}
            className="w-full px-2.5 py-1.5 rounded flex items-center justify-between hover:bg-secondary text-foreground cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <ClipboardPaste className="w-3.5 h-3.5" />
              {lang === "vi" ? "Dán" : "Paste"}
            </span>
            <span className="text-[10px] text-muted font-mono-code">Ctrl+V</span>
          </button>
          <button
            onClick={() => {
              instancesRef.current.get(contextMenu.sessionId)?.term.selectAll();
              setContextMenu(null);
            }}
            className="w-full px-2.5 py-1.5 rounded flex items-center justify-between hover:bg-secondary text-foreground cursor-pointer"
          >
            <span>{lang === "vi" ? "Chọn tất cả" : "Select All"}</span>
          </button>
          <div className="my-1 border-t border-border" />
          <button
            onClick={() => {
              setContextMenu(null);
              setSnippetsOpen(true);
              setRightRailTab("history");
              window.setTimeout(() => historySearchRef.current?.focus(), 40);
            }}
            className="w-full px-2.5 py-1.5 rounded flex items-center justify-between hover:bg-secondary text-foreground cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <History className="w-3.5 h-3.5" />
              {lang === "vi" ? "Lịch sử lệnh" : "Command History"}
            </span>
            <span className="text-[10px] text-muted font-mono-code">Ctrl+⇧+H</span>
          </button>
          <button
            onClick={() => {
              instancesRef.current.get(contextMenu.sessionId)?.term.clear();
              setContextMenu(null);
            }}
            className="w-full px-2.5 py-1.5 rounded flex items-center justify-between hover:bg-secondary text-foreground cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Eraser className="w-3.5 h-3.5" />
              {t("term.clear")}
            </span>
          </button>
        </div>
      )}

      {/* Parameterized Snippet Variables Modal */}
      {snipPrompt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setSnipPrompt(null)}
        >
          <form
            onSubmit={(e) => void handleSubmitSnipPrompt(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-border bg-surface p-5 shadow-modal"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground">
                {lang === "vi" ? "Điền tham số lệnh" : "Fill Snippet Parameters"}
              </h3>
              <button
                type="button"
                onClick={() => setSnipPrompt(null)}
                className="cursor-pointer rounded-lg p-1 text-muted hover:bg-item-hover hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
            <pre className="term-panel max-h-24 overflow-auto whitespace-pre-wrap rounded-lg p-2.5 font-mono-code text-[11px] text-[#e6edf3]">
              {snipPrompt.command}
            </pre>
            <div className="space-y-2.5">
              {snipPrompt.vars.map((v, idx) => (
                <div key={v} className="space-y-1">
                  <label className="block font-mono-code text-xs font-medium text-foreground">
                    {`{{${v}}}`}
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus={idx === 0}
                    value={snipPrompt.values[v] ?? ""}
                    onChange={(e) =>
                      setSnipPrompt((prev) =>
                        prev ? { ...prev, values: { ...prev.values, [v]: e.target.value } } : null
                      )
                    }
                    className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
                  />
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSnipPrompt(null)}
                className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs font-medium"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
              >
                <Play className="size-3.5" />
                <span>{t("common.run")}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
