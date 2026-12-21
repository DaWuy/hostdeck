import React, { useCallback, useEffect, useState } from "react";
import {
  Eraser,
  Loader2,
  Play,
  RefreshCw,
  RotateCw,
  ScrollText,
  Square,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { api } from "../../lib/api";
import { extractErrorMessage, formatBytes, formatUptime } from "../../lib/format";
import type { Pm2Overview, Pm2Process } from "../../lib/types";
import { useAppStore } from "../../stores/appStore";
import { StatusBadge } from "../ui/Primitives";

interface Props {
  serverId: string;
  serverName: string;
}

export const Pm2Panel: React.FC<Props> = ({ serverId, serverName }) => {
  const { lang, pushToast, askConfirm } = useAppStore();

  const [overview, setOverview] = useState<Pm2Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [logsModal, setLogsModal] = useState<{ target: string; text: string } | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const loadPm2 = useCallback(async () => {
    setLoading(true);
    try {
      const ov = await api.pm2GetOverview(serverId);
      setOverview(ov);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [serverId, pushToast]);

  useEffect(() => {
    void loadPm2();
  }, [loadPm2]);

  const handleAction = async (
    proc: Pm2Process,
    action: "reload" | "restart" | "stop" | "start" | "flush"
  ) => {
    if (action === "stop") {
      const ok = await askConfirm({
        title: lang === "vi" ? `Dừng app PM2 "${proc.name}"?` : `Stop PM2 app "${proc.name}"?`,
        confirmLabel: lang === "vi" ? "Dừng" : "Stop",
        danger: true,
      });
      if (!ok) return;
    }
    const key = `${proc.pmId}-${action}`;
    setBusyKey(key);
    try {
      const msg = await api.pm2ControlProcess(serverId, proc.name, action);
      pushToast("success", msg);
      await loadPm2();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  // my-edition: remove the app from PM2 (pm2 delete <id> + pm2 save). Code on disk stays.
  const handleDelete = async (proc: Pm2Process) => {
    const ok = await askConfirm({
      title:
        lang === "vi"
          ? `Xóa app PM2 "${proc.name}" khỏi danh sách?`
          : `Delete PM2 app "${proc.name}"?`,
      message:
        lang === "vi"
          ? "App sẽ bị dừng và gỡ khỏi PM2 (kèm pm2 save để không tự chạy lại khi khởi động VPS). Mã nguồn trong thư mục không bị xóa."
          : "The app is stopped and removed from PM2 (then pm2 save so it stays gone after reboot). Files on disk are kept.",
      confirmLabel: lang === "vi" ? "Xóa" : "Delete",
      danger: true,
    });
    if (!ok) return;
    setBusyKey(`${proc.pmId}-delete`);
    try {
      const msg = await api.pm2DeleteProcess(serverId, proc.pmId, proc.name);
      pushToast("success", msg);
      await loadPm2();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpenLogs = async (target: string) => {
    setLogsModal({ target, text: "" });
    setLoadingLogs(true);
    try {
      const text = await api.pm2GetLogs(serverId, target, 120);
      setLogsModal({ target, text: text || "(trống)" });
    } catch (err) {
      setLogsModal({ target, text: extractErrorMessage(err) });
    } finally {
      setLoadingLogs(false);
    }
  };

  if (loading && !overview) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted">
        <Loader2 className="size-4 animate-spin text-primary" />
        <span>{lang === "vi" ? "Đang tải PM2..." : "Loading PM2..."}</span>
      </div>
    );
  }

  if (overview && !overview.installed) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
        <Zap className="size-7 text-muted" />
        <p className="text-sm font-medium text-foreground">
          {lang === "vi" ? `PM2 chưa cài trên ${serverName}` : `PM2 is not installed on ${serverName}`}
        </p>
        <p className="text-xs text-muted">
          {lang === "vi"
            ? "Có thể cài nhanh bằng Công thức 1 chạm trong mục Cron & Gói."
            : "Install quickly via 1-Click Playbooks in Cron & Pkg."}
        </p>
      </div>
    );
  }

  const procs = overview?.processes ?? [];

  return (
    <div className="flex-1 space-y-4 overflow-y-auto p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <StatusBadge tone="primary">PM2 {overview?.version || ""}</StatusBadge>
          <span className="text-xs text-muted">
            {procs.filter((p) => p.status === "online").length}/{procs.length}{" "}
            {lang === "vi" ? "đang chạy" : "online"}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void loadPm2()}
          disabled={loading}
          className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>{lang === "vi" ? "Làm mới" : "Refresh"}</span>
        </button>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-surface">
        <table className="w-full text-xs">
          <thead className="border-b border-border text-[11px] text-muted">
            <tr>
              <th className="py-2.5 pl-4 text-left font-medium">ID</th>
              <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Ứng dụng" : "App"}</th>
              <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Trạng thái" : "Status"}</th>
              <th className="py-2.5 text-left font-medium">Mode</th>
              <th className="py-2.5 text-right font-medium">CPU</th>
              <th className="py-2.5 text-right font-medium">RAM</th>
              <th className="py-2.5 text-right font-medium">Uptime</th>
              <th className="py-2.5 text-right font-medium">Restarts</th>
              <th className="py-2.5 pr-4 text-right font-medium">{lang === "vi" ? "Thao tác" : "Actions"}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {procs.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 text-center text-muted">
                  {lang === "vi" ? "Chưa có tiến trình PM2 nào." : "No PM2 processes found."}
                </td>
              </tr>
            ) : (
              procs.map((p) => {
                const online = p.status === "online";
                return (
                  <tr key={p.pmId} className="hover:bg-item-hover">
                    <td className="py-2.5 pl-4 font-mono-code text-muted">{p.pmId}</td>
                    <td className="py-2.5">
                      <div className="font-medium text-foreground">{p.name}</div>
                      {p.cwd && (
                        <div className="max-w-[220px] truncate font-mono-code text-[10px] text-muted">
                          {p.cwd}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5">
                      <StatusBadge
                        tone={
                          online
                            ? "success"
                            : p.status === "errored"
                              ? "error"
                              : "neutral"
                        }
                      >
                        {p.status}
                      </StatusBadge>
                    </td>
                    <td className="py-2.5 font-mono-code text-muted">{p.mode}</td>
                    <td className="py-2.5 text-right font-mono-code tabular-nums">
                      {p.cpu.toFixed(1)}%
                    </td>
                    <td className="py-2.5 text-right font-mono-code tabular-nums">
                      {formatBytes(p.memoryBytes)}
                    </td>
                    <td className="py-2.5 text-right font-mono-code text-muted">
                      {online ? formatUptime(Math.floor(p.uptimeMs / 1000)) : "—"}
                    </td>
                    <td className="py-2.5 text-right font-mono-code tabular-nums text-muted">
                      {p.restarts}
                    </td>
                    <td className="py-2.5 pr-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          title="Reload (zero-downtime)"
                          disabled={busyKey !== null}
                          onClick={() => void handleAction(p, "reload")}
                          className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px]"
                        >
                          {busyKey === `${p.pmId}-reload` ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            <RotateCw className="size-3" />
                          )}
                          <span>Reload</span>
                        </button>
                        {online ? (
                          <button
                            type="button"
                            title={lang === "vi" ? "Dừng" : "Stop"}
                            disabled={busyKey !== null}
                            onClick={() => void handleAction(p, "stop")}
                            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-danger-bg hover:text-danger"
                          >
                            <Square className="size-3" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            title={lang === "vi" ? "Chạy" : "Start"}
                            disabled={busyKey !== null}
                            onClick={() => void handleAction(p, "start")}
                            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-success hover:bg-success-bg"
                          >
                            <Play className="size-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          title="Logs"
                          onClick={() => void handleOpenLogs(p.name)}
                          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-item-hover hover:text-foreground"
                        >
                          <ScrollText className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          title={lang === "vi" ? "Xóa log (pm2 flush)" : "Flush logs"}
                          disabled={busyKey !== null}
                          onClick={() => void handleAction(p, "flush")}
                          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-item-hover hover:text-foreground"
                        >
                          <Eraser className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          title={lang === "vi" ? "Xóa app khỏi PM2" : "Delete app from PM2"}
                          disabled={busyKey !== null}
                          onClick={() => void handleDelete(p)}
                          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-danger-bg hover:text-danger"
                        >
                          {busyKey === `${p.pmId}-delete` ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            <Trash2 className="size-3" />
                          )}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* PM2 Logs Modal */}
      {logsModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setLogsModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[80vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-surface-overlay shadow-modal"
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-3">
              <span className="font-mono-code text-xs font-semibold text-foreground">
                pm2 logs {logsModal.target}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void handleOpenLogs(logsModal.target)}
                  className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
                >
                  <RefreshCw className={`size-3.5 ${loadingLogs ? "animate-spin" : ""}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setLogsModal(null)}
                  className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>
            <pre className="term-panel flex-1 overflow-auto p-4 font-mono-code text-[11px] leading-relaxed whitespace-pre-wrap">
              {loadingLogs ? "Đang tải log..." : logsModal.text}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
