import React, { useCallback, useEffect, useState } from "react";
import { ArrowRight, Copy, Loader2, Play, Square } from "lucide-react";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type { SshTunnelInfo } from "../../lib/types";
import { useAppStore } from "../../stores/appStore";
import { StatusBadge } from "../ui/Primitives";

interface Props {
  serverId: string;
  serverName: string;
}

const DB_PRESETS = [
  { label: "MySQL / MariaDB", localPort: 3307, remoteHost: "127.0.0.1", remotePort: 3306 },
  { label: "PostgreSQL", localPort: 5433, remoteHost: "127.0.0.1", remotePort: 5432 },
  { label: "Redis", localPort: 6380, remoteHost: "127.0.0.1", remotePort: 6379 },
  { label: "MongoDB", localPort: 27018, remoteHost: "127.0.0.1", remotePort: 27017 },
];

export const SshTunnelsPanel: React.FC<Props> = ({ serverId, serverName }) => {
  const { lang, pushToast } = useAppStore();

  const [tunnels, setTunnels] = useState<SshTunnelInfo[]>([]);
  const [label, setLabel] = useState("MySQL Tunnel");
  const [localPort, setLocalPort] = useState("3307");
  const [remoteHost, setRemoteHost] = useState("127.0.0.1");
  const [remotePort, setRemotePort] = useState("3306");
  const [busy, setBusy] = useState(false);

  const loadTunnels = useCallback(async () => {
    try {
      const list = await api.tunnelList(serverId);
      setTunnels(list);
    } catch {
      // ignore
    }
  }, [serverId]);

  useEffect(() => {
    void loadTunnels();
    const id = window.setInterval(() => void loadTunnels(), 3000);
    return () => window.clearInterval(id);
  }, [loadTunnels]);

  const startForward = async (
    lbl: string,
    lPort: number,
    rHost: string,
    rPort: number
  ) => {
    setBusy(true);
    try {
      const created = await api.tunnelStart({
        serverId,
        label: lbl,
        localPort: lPort,
        remoteHost: rHost,
        remotePort: rPort,
      });
      pushToast(
        "success",
        `Tunnel: 127.0.0.1:${created.localPort} → ${created.remoteHost}:${created.remotePort}`
      );
      await loadTunnels();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await startForward(
      label,
      Number(localPort) || 0,
      remoteHost.trim() || "127.0.0.1",
      Number(remotePort) || 3306
    );
  };

  const handleStop = async (id: string) => {
    try {
      await api.tunnelStop(id);
      await loadTunnels();
      pushToast("info", lang === "vi" ? "Đã đóng tunnel." : "Tunnel closed.");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const copyAddr = async (port: number) => {
    await navigator.clipboard.writeText(`127.0.0.1:${port}`);
    pushToast("info", `Đã chép 127.0.0.1:${port}`);
  };

  return (
    <div className="space-y-4">
      {/* 1-Click DB Presets */}
      <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-foreground">
            {lang === "vi"
              ? `SSH Local Forward · ${serverName}`
              : `SSH Local Forward · ${serverName}`}
          </h2>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {DB_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              disabled={busy}
              onClick={() =>
                void startForward(p.label, p.localPort, p.remoteHost, p.remotePort)
              }
              className="np-btn inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs"
            >
              <Play className="size-3 text-success" />
              <span>{p.label}</span>
              <span className="font-mono-code text-[10px] text-muted">
                :{p.localPort}→:{p.remotePort}
              </span>
            </button>
          ))}
        </div>

        <form onSubmit={handleFormSubmit} className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-12">
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={lang === "vi" ? "Tên tunnel..." : "Label..."}
            className="np-input h-9 rounded-lg px-2.5 text-xs sm:col-span-3"
          />
          <input
            type="number"
            min={1024}
            max={65535}
            value={localPort}
            onChange={(e) => setLocalPort(e.target.value)}
            placeholder="Local port"
            className="np-input h-9 rounded-lg px-2.5 font-mono-code text-xs sm:col-span-2"
          />
          <input
            value={remoteHost}
            onChange={(e) => setRemoteHost(e.target.value)}
            placeholder="127.0.0.1"
            className="np-input h-9 rounded-lg px-2.5 font-mono-code text-xs sm:col-span-3"
          />
          <input
            type="number"
            min={1}
            max={65535}
            value={remotePort}
            onChange={(e) => setRemotePort(e.target.value)}
            placeholder="Remote port"
            className="np-input h-9 rounded-lg px-2.5 font-mono-code text-xs sm:col-span-2"
          />
          <button
            type="submit"
            disabled={busy}
            className="np-btn-primary inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium sm:col-span-2"
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
            <span>{lang === "vi" ? "Mở" : "Start"}</span>
          </button>
        </form>
      </div>

      {/* Active Tunnels List */}
      <div className="overflow-hidden rounded-xl border border-border bg-surface">
        <div className="flex items-center justify-between border-b border-border px-4 py-2.5 text-xs font-semibold text-foreground">
          <span>
            {lang === "vi" ? "Tunnel đang mở" : "Active Tunnels"} ({tunnels.length})
          </span>
        </div>
        {tunnels.length === 0 ? (
          <div className="py-10 text-center text-xs text-muted">
            {lang === "vi" ? "Chưa có tunnel nào." : "No active tunnels."}
          </div>
        ) : (
          <div className="divide-y divide-border/60">
            {tunnels.map((t) => (
              <div
                key={t.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone="success">Active</StatusBadge>
                  <span className="font-medium text-foreground">{t.label}</span>
                  <button
                    type="button"
                    onClick={() => void copyAddr(t.localPort)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded bg-background px-2 py-0.5 font-mono-code text-[11px] text-primary hover:bg-item-hover"
                  >
                    <span>127.0.0.1:{t.localPort}</span>
                    <Copy className="size-3" />
                  </button>
                  <ArrowRight className="size-3 text-muted" />
                  <span className="font-mono-code text-[11px] text-muted">
                    {t.remoteHost}:{t.remotePort}
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <span className="font-mono-code text-[11px] text-muted">
                    {t.activeConnections} active · {t.totalConnections} total
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleStop(t.id)}
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-danger-bg px-2.5 text-xs font-medium text-danger hover:bg-danger-bg-hover"
                  >
                    <Square className="size-3" />
                    <span>{lang === "vi" ? "Dừng" : "Stop"}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
