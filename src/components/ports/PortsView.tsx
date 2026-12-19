import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Radar,
  RefreshCw,
  Globe,
  Lock,
  ShieldCheck,
  ShieldOff,
  ShieldAlert,
  Loader2,
  Plug,
  ArrowLeftRight,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type { ListeningPort } from "../../lib/types";
import { StatusBadge } from "../ui/Primitives";
import { SshTunnelsPanel } from "./SshTunnelsPanel";

export const PortsView: React.FC = () => {
  const { servers, selectedServerId, lang, setHostKeyPrompt, refreshServers, pushToast } =
    useAppStore();
  const server = servers.find((s) => s.id === selectedServerId) ?? null;

  const [tab, setTab] = useState<"ports" | "tunnels">("ports");
  const [ports, setPorts] = useState<ListeningPort[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<"all" | "public" | "localhost">("all");
  const [busyPort, setBusyPort] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const loadPorts = useCallback(async () => {
    if (!server?.connected) return;
    setLoading(true);
    try {
      const list = await api.networkListPorts(server.id);
      setPorts(list);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [server, pushToast]);

  useEffect(() => {
    if (server?.connected) {
      void loadPorts();
    } else {
      setPorts([]);
    }
  }, [server?.id, server?.connected, loadPorts]);

  const handleQuickUfw = async (p: ListeningPort, action: "allow" | "deny") => {
    if (!server) return;
    const key = `${p.protocol}-${p.port}`;
    setBusyPort(key);
    try {
      const proto = p.protocol.startsWith("udp") ? "udp" : "tcp";
      const res = await api.securityUfwAddRule(server.id, {
        action,
        port: String(p.port),
        protocol: proto,
        fromIp: "any",
        comment: `Port ${p.processName}`,
        antiLockout: action === "deny",
      });
      pushToast("success", res.message);
      await loadPorts();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyPort(null);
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
        pushToast("success", `${server.name} (${res.latencyMs}ms)`);
      } else {
        pushToast("error", res.message);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setConnecting(false);
    }
  };

  const counts = useMemo(
    () => ({
      total: ports.length,
      publicCount: ports.filter((p) => p.exposure === "public").length,
      localCount: ports.filter((p) => p.exposure === "localhost").length,
      blockedCount: ports.filter((p) => p.firewallStatus === "blocked").length,
    }),
    [ports]
  );

  const filtered = useMemo(
    () =>
      ports.filter((p) => {
        if (filter === "public") return p.exposure === "public";
        if (filter === "localhost") return p.exposure === "localhost";
        return true;
      }),
    [ports, filter]
  );

  if (!server || !server.connected) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center">
        <div className="max-w-sm rounded-xl border border-border bg-surface p-7">
          <Radar className="mx-auto mb-3 size-8 text-muted" />
          <h3 className="text-sm font-semibold text-foreground">
            {lang === "vi" ? "Cổng & Tunnel" : "Ports & Tunnels"}
          </h3>
          <p className="mt-1 text-xs text-muted">
            {server
              ? lang === "vi"
                ? `${server.name} đang offline.`
                : `${server.name} is offline.`
              : lang === "vi"
                ? "Chọn một VPS bên trái."
                : "Select a server on the left."}
          </p>
          {server && (
            <button
              type="button"
              onClick={() => void handleConnect()}
              disabled={connecting}
              className="np-btn-primary mt-4 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
            >
              {connecting ? <Loader2 className="size-3.5 animate-spin" /> : <Plug className="size-3.5" />}
              <span>{lang === "vi" ? "Kết nối" : "Connect"}</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="h-full space-y-4 overflow-y-auto p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setTab("ports")}
              className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 font-medium ${
                tab === "ports" ? "seg-active" : "text-muted hover:text-foreground"
              }`}
            >
              <Radar className="size-3.5" />
              <span>{lang === "vi" ? "Cổng đang mở" : "Listening Ports"}</span>
            </button>
            <button
              type="button"
              onClick={() => setTab("tunnels")}
              className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 font-medium ${
                tab === "tunnels" ? "seg-active" : "text-muted hover:text-foreground"
              }`}
            >
              <ArrowLeftRight className="size-3.5" />
              <span>{lang === "vi" ? "SSH Tunnel (DB)" : "SSH Tunnels"}</span>
            </button>
          </div>
          <span className="text-xs text-muted">{server.name}</span>
        </div>

        {tab === "ports" && (
          <button
            type="button"
            onClick={() => void loadPorts()}
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin text-muted" : ""}`} />
            <span>{lang === "vi" ? "Quét lại" : "Rescan"}</span>
          </button>
        )}
      </div>

      {tab === "tunnels" ? (
        <SshTunnelsPanel serverId={server.id} serverName={server.name} />
      ) : (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-border bg-surface p-3.5">
              <div className="text-[11px] text-muted">
                {lang === "vi" ? "Tổng cổng mở" : "Listening"}
              </div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                {counts.total}
              </div>
            </div>
            <div className="rounded-xl border border-border bg-surface p-3.5">
              <div className="text-[11px] text-muted">
                {lang === "vi" ? "Mở công khai (0.0.0.0)" : "Public (0.0.0.0)"}
              </div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-warning">
                {counts.publicCount}
              </div>
            </div>
            <div className="rounded-xl border border-border bg-surface p-3.5">
              <div className="text-[11px] text-muted">
                {lang === "vi" ? "Nội bộ (localhost)" : "Localhost"}
              </div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-success">
                {counts.localCount}
              </div>
            </div>
            <div className="rounded-xl border border-border bg-surface p-3.5">
              <div className="text-[11px] text-muted">
                {lang === "vi" ? "Đã chặn UFW" : "Blocked by UFW"}
              </div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-primary">
                {counts.blockedCount}
              </div>
            </div>
          </div>

          {/* Filters */}
          <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
            {(
              [
                ["all", `${lang === "vi" ? "Tất cả" : "All"} (${counts.total})`],
                ["public", `Public (${counts.publicCount})`],
                ["localhost", `Localhost (${counts.localCount})`],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter(k)}
                className={`h-7 cursor-pointer rounded-md px-3 font-medium transition ${
                  filter === k ? "seg-active" : "text-muted hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Table */}
          <div className="overflow-x-auto rounded-xl border border-border bg-surface">
            <table className="w-full text-xs">
              <thead className="border-b border-border text-[11px] text-muted">
                <tr>
                  <th className="py-2.5 pl-4 text-left font-medium">{lang === "vi" ? "Cổng" : "Port"}</th>
                  <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Giao thức" : "Proto"}</th>
                  <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Địa chỉ" : "Bind"}</th>
                  <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Phạm vi" : "Scope"}</th>
                  <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Tiến trình" : "Process"}</th>
                  <th className="py-2.5 text-left font-medium">UFW</th>
                  <th className="py-2.5 pr-4 text-right font-medium">{lang === "vi" ? "Thao tác" : "Action"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-muted">
                      {loading
                        ? lang === "vi"
                          ? "Đang quét cổng..."
                          : "Scanning..."
                        : lang === "vi"
                          ? "Không có cổng nào."
                          : "No sockets found."}
                    </td>
                  </tr>
                ) : (
                  filtered.map((p) => {
                    const key = `${p.protocol}-${p.localAddress}-${p.port}`;
                    const isBusy = busyPort === `${p.protocol}-${p.port}`;
                    return (
                      <tr key={key} className="hover:bg-item-hover">
                        <td className="py-2.5 pl-4 font-mono-code font-semibold text-primary">
                          :{p.port}
                        </td>
                        <td className="py-2.5 font-mono-code uppercase text-muted">{p.protocol}</td>
                        <td className="py-2.5 font-mono-code text-foreground">{p.localAddress}</td>
                        <td className="py-2.5">
                          {p.exposure === "public" ? (
                            <StatusBadge tone="warning">
                              <Globe className="size-3" />
                              Public
                            </StatusBadge>
                          ) : (
                            <StatusBadge tone="success">
                              <Lock className="size-3" />
                              Local
                            </StatusBadge>
                          )}
                        </td>
                        <td className="py-2.5 font-mono-code text-foreground">
                          {p.processName}{" "}
                          {p.pid !== null && (
                            <span className="text-[11px] text-muted">({p.pid})</span>
                          )}
                        </td>
                        <td className="py-2.5">
                          {p.firewallStatus === "allowed" ? (
                            <span className="inline-flex items-center gap-1 text-[11px] text-success">
                              <ShieldCheck className="size-3.5" /> {lang === "vi" ? "Cho phép" : "Allowed"}
                            </span>
                          ) : p.firewallStatus === "blocked" ? (
                            <span className="inline-flex items-center gap-1 text-[11px] text-primary">
                              <ShieldOff className="size-3.5" /> {lang === "vi" ? "Đã chặn" : "Blocked"}
                            </span>
                          ) : p.firewallStatus === "local_only" ? (
                            <span className="text-[11px] text-muted">{lang === "vi" ? "Nội bộ" : "Local"}</span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] text-danger">
                              <ShieldAlert className="size-3.5" /> {lang === "vi" ? "UFW tắt" : "UFW off"}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 pr-4 text-right">
                          {p.exposure === "public" && p.port !== 22 ? (
                            <div className="inline-flex items-center gap-1.5">
                              {p.firewallStatus !== "allowed" && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleQuickUfw(p, "allow")}
                                  className="cursor-pointer rounded-md bg-success-bg px-2 py-1 text-[11px] font-medium text-success"
                                >
                                  {lang === "vi" ? "Mở" : "Allow"}
                                </button>
                              )}
                              {p.firewallStatus !== "blocked" && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleQuickUfw(p, "deny")}
                                  className="cursor-pointer rounded-md bg-danger-bg px-2 py-1 text-[11px] font-medium text-danger"
                                >
                                  {lang === "vi" ? "Chặn" : "Block"}
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="text-[11px] text-muted">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
