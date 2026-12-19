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
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type { TerminalClosedEvent, TerminalDataEvent } from "../../lib/types";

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
    markTerminalClosed,
    removeTerminalTab,
    refreshSnippets,
    refreshServers,
    setHostKeyPrompt,
    pushToast,
  } = useAppStore();
  const { t } = useT();

  const selectedServer = servers.find((s) => s.id === selectedServerId) ?? null;

  const instancesRef = useRef<Map<string, XTermInstance>>(new Map());
  const containersRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const pendingOutputRef = useRef<Map<string, string[]>>(new Map());

  const [opening, setOpening] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [splitMode, setSplitMode] = useState<SplitMode>("single");
  const [broadcastMode, setBroadcastMode] = useState(false);
  const broadcastRef = useRef(false);
  const tabsRef = useRef(terminalTabs);
  const [snippetsOpen, setSnippetsOpen] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");

  const [addingSnippet, setAddingSnippet] = useState(false);
  const [newSnipName, setNewSnipName] = useState("");
  const [newSnipCat, setNewSnipCat] = useState("Operations");
  const [newSnipCmd, setNewSnipCmd] = useState("");

  useEffect(() => {
    broadcastRef.current = broadcastMode;
  }, [broadcastMode]);

  useEffect(() => {
    tabsRef.current = terminalTabs;
  }, [terminalTabs]);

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

      term.onData((data) => {
        if (broadcastRef.current) {
          const openTabs = tabsRef.current.filter((t) => !t.closed);
          for (const t of openTabs) {
            void api.terminalWrite(t.sessionId, data).catch(() => {});
          }
        } else {
          void api.terminalWrite(tab.sessionId, data).catch(() => {});
        }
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
    if (!selectedServer) return;
    if (!selectedServer.connected) {
      pushToast("warning", `Connect to ${selectedServer.name} first.`);
      return;
    }
    setOpening(true);
    try {
      const sessionId = await api.terminalOpen(selectedServer.id, 120, 34);
      const countForServer =
        terminalTabs.filter((t) => t.serverId === selectedServer.id).length + 1;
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
      pushToast("error", `Failed to open SSH shell: ${extractErrorMessage(err)}`);
    } finally {
      setOpening(false);
    }
  };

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

  const handleRunSnippet = async (command: string) => {
    if (!activeTerminalId) {
      pushToast("warning", "Open a terminal session first.");
      return;
    }
    const payload = command.endsWith("\n") ? command : `${command}\n`;
    try {
      if (broadcastMode) {
        const openTabs = terminalTabs.filter((t) => !t.closed);
        await Promise.all(openTabs.map((t) => api.terminalWrite(t.sessionId, payload)));
      } else {
        await api.terminalWrite(activeTerminalId, payload);
      }
      instancesRef.current.get(activeTerminalId)?.term.focus();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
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
              onClick={handleClearActive}
              disabled={!activeTerminalId}
              className="px-2.5 py-1 rounded text-[11px] font-medium np-btn flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <Eraser className="w-3.5 h-3.5" />
              {t("term.clear")}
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
                  onClick={() => setActiveTerminalId(tab.sessionId)}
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
          {terminalTabs.length === 0 ? (
            <div className="h-full flex items-center justify-center p-6">
              <div className="max-w-sm w-full bg-surface border border-border-strong rounded-lg p-6 text-center space-y-3">
                <TerminalIcon className="w-6 h-6 text-muted mx-auto" />
                <div>
                  <div className="text-sm font-semibold text-foreground">{t("term.noShell")}</div>
                  <div className="text-xs text-muted mt-1">
                    {selectedServer
                      ? selectedServer.connected
                        ? `Open a bash PTY session on ${selectedServer.name}.`
                        : `Connect to ${selectedServer.name} to start a shell.`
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
                      Connect Server
                    </button>
                  ))}
              </div>
            </div>
          ) : (
            <div
              className={`h-full w-full grid ${
                splitMode === "vertical" && visiblePaneIds.size > 1
                  ? "grid-cols-2 divide-x divide-border"
                  : splitMode === "horizontal" && visiblePaneIds.size > 1
                  ? "grid-rows-2 divide-y divide-border"
                  : "grid-cols-1"
              }`}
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
                    {/* Subtle per-pane header matching Screenshot 2 */}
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
                      className="flex-1 min-h-0 w-full"
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right Snippets Rail matching Screenshot 2 */}
      {snippetsOpen && (
        <aside className="w-60 shrink-0 bg-surface border-l border-border flex flex-col">
          <div className="h-11 px-3.5 border-b border-border flex items-center justify-between">
            <span className="text-xs font-semibold text-foreground">{t("term.snippets")}</span>
            <button
              onClick={() => setSnippetsOpen(false)}
              className="p-1 rounded text-muted hover:text-foreground hover:bg-secondary cursor-pointer"
              title="Collapse Snippets"
            >
              <ChevronsRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-1.5">
            {snippets.map((snip) => (
              <div
                key={snip.id}
                onClick={() => void handleRunSnippet(snip.command)}
                title={snip.command}
                className="group px-3 py-2 rounded-md bg-surface-overlay hover:bg-secondary border border-[#252a38] flex items-center justify-between gap-2 cursor-pointer transition"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#5b647a] group-hover:bg-blue-400 shrink-0" />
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
                  placeholder="Command to run"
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
        </aside>
      )}
    </div>
  );
};
