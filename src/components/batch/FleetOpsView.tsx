import React, { useMemo, useState } from "react";
import {
  Radio,
  Play,
  CheckCircle2,
  XCircle,
  Loader2,
  Server,
  Clock,
  CheckSquare,
  Square,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type { BatchExecItemResult } from "../../lib/types";
import { StatusBadge } from "../ui/Primitives";

export const FleetOpsView: React.FC = () => {
  const { servers, snippets, hideIps, lang, pushToast } = useAppStore();
  const connectedServers = useMemo(() => servers.filter((s) => s.connected), [servers]);

  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    servers.filter((s) => s.connected).map((s) => s.id)
  );
  const [command, setCommand] = useState("uname -a && uptime && df -h /");
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<BatchExecItemResult[]>([]);

  const effectiveSelected = selectedIds.filter((id) =>
    connectedServers.some((s) => s.id === id)
  );

  const toggleId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleRunBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    const targets =
      effectiveSelected.length > 0
        ? effectiveSelected
        : connectedServers.map((s) => s.id);
    if (targets.length === 0) {
      pushToast("warning", lang === "vi" ? "Kết nối ít nhất một VPS trước." : "Connect at least one VPS first.");
      return;
    }
    setRunning(true);
    try {
      const res = await api.fleetBatchExec(targets, command);
      setResults(res);
      const okCount = res.filter((r) => r.ok).length;
      pushToast(
        okCount === res.length ? "success" : "warning",
        lang === "vi"
          ? `Đã chạy trên ${res.length} máy: ${okCount} thành công, ${res.length - okCount} lỗi.`
          : `Ran on ${res.length} server(s): ${okCount} ok, ${res.length - okCount} failed.`
      );
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="h-full space-y-4 overflow-y-auto p-5">
      <div className="flex items-center gap-2">
        <Radio className="size-4 text-primary" />
        <h1 className="text-sm font-semibold text-foreground">
          {lang === "vi" ? "Chạy lệnh hàng loạt" : "Batch Commands"}
        </h1>
      </div>

      {/* Target Node Selector */}
      <div className="space-y-3 rounded-xl border border-border bg-surface p-4">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-foreground">
            {lang === "vi" ? "Máy chủ đích" : "Target Servers"} ({effectiveSelected.length}/{connectedServers.length})
          </span>
          <div className="flex items-center gap-3 text-xs">
            <button
              type="button"
              onClick={() => setSelectedIds(connectedServers.map((s) => s.id))}
              className="cursor-pointer text-muted hover:text-foreground"
            >
              {lang === "vi" ? "Chọn tất cả" : "Select all"}
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="cursor-pointer text-muted hover:text-foreground"
            >
              {lang === "vi" ? "Bỏ chọn" : "Clear"}
            </button>
          </div>
        </div>

        {connectedServers.length === 0 ? (
          <div className="rounded-lg bg-warning-bg p-3 text-xs text-warning">
            {lang === "vi"
              ? "Chưa có VPS nào đang kết nối."
              : "No connected VPS servers."}
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {connectedServers.map((srv) => {
              const checked = effectiveSelected.includes(srv.id);
              return (
                <button
                  key={srv.id}
                  type="button"
                  onClick={() => toggleId(srv.id)}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                    checked
                      ? "border-primary/40 bg-primary-light text-foreground"
                      : "border-border bg-background text-muted hover:text-foreground"
                  }`}
                >
                  {checked ? (
                    <CheckSquare className="size-3.5 text-primary" />
                  ) : (
                    <Square className="size-3.5 text-muted" />
                  )}
                  <Server className="size-3" />
                  <span>{srv.name}</span>
                  {!hideIps && (
                    <span className="font-mono-code text-[10px] text-muted">{srv.host}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Command Input + Snippets */}
      <form onSubmit={handleRunBatch} className="space-y-3 rounded-xl border border-border bg-surface p-4">
        {snippets.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11px] text-muted">
              {lang === "vi" ? "Lệnh mẫu:" : "Snippets:"}
            </span>
            {snippets.slice(0, 6).map((sn) => (
              <button
                key={sn.id}
                type="button"
                onClick={() => setCommand(sn.command)}
                className="np-btn cursor-pointer rounded-md px-2 py-0.5 text-[11px]"
              >
                {sn.name}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-col gap-2.5 sm:flex-row">
          <textarea
            rows={2}
            required
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={lang === "vi" ? "Nhập lệnh Linux cần chạy..." : "Enter shell command..."}
            className="np-input flex-1 rounded-lg px-3 py-2 font-mono-code text-xs"
          />
          <button
            type="submit"
            disabled={running || connectedServers.length === 0}
            className="np-btn-primary inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg px-4 py-2 text-xs font-medium disabled:opacity-40"
          >
            {running ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
            <span>{lang === "vi" ? "Chạy lệnh" : "Run"}</span>
          </button>
        </div>
      </form>

      {/* Concurrent Results */}
      {results.length > 0 && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {results.map((r) => (
            <div
              key={r.serverId}
              className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
                <div className="flex items-center gap-2">
                  {r.ok ? (
                    <CheckCircle2 className="size-4 text-success" />
                  ) : (
                    <XCircle className="size-4 text-danger" />
                  )}
                  <span className="text-xs font-semibold text-foreground">{r.serverName}</span>
                </div>
                <div className="flex items-center gap-2 font-mono-code text-[11px]">
                  <span className="flex items-center gap-1 text-muted">
                    <Clock className="size-3" /> {r.durationMs}ms
                  </span>
                  <StatusBadge tone={r.ok ? "success" : "error"}>
                    exit {r.exitCode}
                  </StatusBadge>
                </div>
              </div>
              <pre className="term-panel max-h-64 overflow-auto p-4 font-mono-code text-xs whitespace-pre-wrap text-[#e6edf3]">
                {r.error
                  ? `[Error] ${r.error}`
                  : `${r.stdout}${r.stderr ? `\n[stderr]\n${r.stderr}` : ""}`.trim() || "(trống)"}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
