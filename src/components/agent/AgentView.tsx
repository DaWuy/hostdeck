import React, { useCallback, useEffect, useState } from "react";
import {
  Zap,
  Download,
  Trash2,
  RefreshCw,
  Loader2,
  Plug,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type { AgentStatus } from "../../lib/types";
import { StatusBadge } from "../ui/Primitives";

export const AgentView: React.FC = () => {
  const {
    servers,
    selectedServerId,
    lang,
    setHostKeyPrompt,
    refreshServers,
    pushToast,
    askConfirm,
  } = useAppStore();
  const server = servers.find((s) => s.id === selectedServerId) ?? null;

  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState(false);

  const loadStatus = useCallback(async () => {
    if (!server?.connected) return;
    setLoading(true);
    try {
      const st = await api.agentGetStatus(server.id);
      setStatus(st);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [server, pushToast]);

  useEffect(() => {
    if (server?.connected) {
      void loadStatus();
    } else {
      setStatus(null);
    }
  }, [server?.id, server?.connected, loadStatus]);

  const handleInstall = async () => {
    if (!server) return;
    setBusy(true);
    try {
      const msg = await api.agentInstall(server.id);
      await loadStatus();
      pushToast("success", msg);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUninstall = async () => {
    if (!server) return;
    const ok = await askConfirm({
      title:
        lang === "vi"
          ? `Gỡ Metrics Agent trên ${server.name}?`
          : `Uninstall Metrics Agent on ${server.name}?`,
      confirmLabel: lang === "vi" ? "Gỡ" : "Uninstall",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const msg = await api.agentUninstall(server.id);
      await loadStatus();
      pushToast("info", msg);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConnect = async () => {
    if (!server) return;
    setConnecting(true);
    try {
      const res = await api.connectServer(server.id, false);
      if (res.hostKeyStatus === "unknown" || res.hostKeyStatus === "mismatch") {
        setHostKeyPrompt({
          serverId: server.id,
          serverName: server.name,
          action: "connect",
          result: res,
        });
      } else if (res.ok) {
        await refreshServers();
      } else {
        pushToast("error", res.message);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setConnecting(false);
    }
  };

  if (!server) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted">
        {lang === "vi" ? "Chọn máy chủ ở cột trái." : "Select a server from the sidebar."}
      </div>
    );
  }

  if (!server.connected) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-3 rounded-xl border border-border bg-surface p-6 text-center">
          <div className="text-sm font-semibold text-foreground">
            {server.name} · {lang === "vi" ? "Ngoại tuyến" : "Offline"}
          </div>
          <button
            onClick={() => void handleConnect()}
            disabled={connecting}
            className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-xs font-medium"
          >
            {connecting ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Plug className="size-3.5" />
            )}
            {lang === "vi" ? "Kết nối" : "Connect"}
          </button>
        </div>
      </div>
    );
  }

  const stateLabel = status?.running
    ? lang === "vi"
      ? "Đang chạy"
      : "Running"
    : status?.installed
      ? lang === "vi"
        ? "Đã dừng"
        : "Stopped"
      : lang === "vi"
        ? "Chưa cài"
        : "Not installed";

  return (
    <div className="h-full overflow-y-auto p-4 lg:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Zap className="size-4 text-primary" />
          <h1 className="text-sm font-semibold text-foreground">
            Metrics Agent · {server.name}
          </h1>
          <StatusBadge
            tone={status?.running ? "success" : status?.installed ? "warning" : "neutral"}
          >
            {stateLabel}
          </StatusBadge>
        </div>
        <button
          onClick={() => void loadStatus()}
          disabled={loading}
          className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          {lang === "vi" ? "Làm mới" : "Refresh"}
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-surface p-4">
          <div className="text-[11px] text-muted">
            {lang === "vi" ? "Trạng thái" : "State"}
          </div>
          <div className="mt-1.5 text-sm font-semibold text-foreground">{stateLabel}</div>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4">
          <div className="text-[11px] text-muted">Endpoint</div>
          <div className="mt-1.5 font-mono-code text-sm text-foreground">
            {status?.endpoint || "127.0.0.1:9199"}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4">
          <div className="text-[11px] text-muted">RAM (RSS)</div>
          <div className="mt-1.5 font-mono-code text-sm font-semibold text-foreground">
            {status?.memRssKb ? `${(status.memRssKb / 1024).toFixed(1)} MB` : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-surface p-4">
          <div className="text-[11px] text-muted">
            {lang === "vi" ? "Phiên bản" : "Version"}
          </div>
          <div className="mt-1.5 font-mono-code text-sm font-semibold text-foreground">
            {status?.version || "—"}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-4">
        <div className="font-mono-code text-xs text-muted">
          127.0.0.1:9199 · <span className="text-foreground">/usr/local/bin/nodepilot-agent</span>
        </div>
        <div className="flex items-center gap-2">
          {status?.installed ? (
            <button
              onClick={() => void handleUninstall()}
              disabled={busy}
              className="np-btn-danger inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
            >
              {busy ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Trash2 className="size-3.5" />
              )}
              {lang === "vi" ? "Gỡ Agent" : "Uninstall"}
            </button>
          ) : (
            <button
              onClick={() => void handleInstall()}
              disabled={busy}
              className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
            >
              {busy ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Download className="size-3.5" />
              )}
              {lang === "vi" ? "Cài Agent" : "Install"}
            </button>
          )}
        </div>
      </div>

      {status?.liveSampleJson && (
        <div className="space-y-2 rounded-xl border border-border bg-surface p-4">
          <div className="font-mono-code text-xs font-medium text-foreground">
            GET http://127.0.0.1:9199/metrics
          </div>
          <pre className="term-panel overflow-x-auto rounded-lg p-3 font-mono-code text-[11px] text-[#e6edf3]">
            {status.liveSampleJson}
          </pre>
        </div>
      )}
    </div>
  );
};
