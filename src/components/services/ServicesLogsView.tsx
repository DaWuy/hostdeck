import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Cog,
  Play,
  Square,
  RotateCw,
  FileText,
  ScrollText,
  RefreshCw,
  Search,
  Loader2,
  X,
  Pause,
  Plug,
  Power,
  AlertTriangle,
  Zap,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type { SystemdService } from "../../lib/types";
import { StatusBadge } from "../ui/Primitives";
import { Pm2Panel } from "./Pm2Panel";
import { MultiLogPanel } from "./MultiLogPanel";

const LOG_FILE_BOOKMARKS = [
  "/var/log/syslog",
  "/var/log/auth.log",
  "/var/log/nginx/access.log",
  "/var/log/nginx/error.log",
];

export const ServicesLogsView: React.FC = () => {
  const { servers, selectedServerId, lang, setHostKeyPrompt, refreshServers, pushToast } =
    useAppStore();
  const server = servers.find((s) => s.id === selectedServerId) ?? null;

  const [tab, setTab] = useState<"services" | "pm2" | "logs" | "multilog">("services");
  const [services, setServices] = useState<SystemdService[]>([]);
  const [loadingSvcs, setLoadingSvcs] = useState(false);
  const [svcFilter, setSvcFilter] = useState<"all" | "running" | "failed" | "inactive">("all");
  const [svcSearch, setSvcSearch] = useState("");
  const [busyUnit, setBusyUnit] = useState<string | null>(null);
  const [unitFileModal, setUnitFileModal] = useState<{ unit: string; content: string } | null>(
    null
  );

  // Log Center state
  const [logMode, setLogMode] = useState<"journal" | "file">("journal");
  const [logUnit, setLogUnit] = useState("");
  const [logFilePath, setLogFilePath] = useState("/var/log/syslog");
  const [logPriority, setLogPriority] = useState("all");
  const [logGrep, setLogGrep] = useState("");
  const [logLines, setLogLines] = useState<string[]>([]);
  const [logSource, setLogSource] = useState("systemd-journal");
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [followLogs, setFollowLogs] = useState(false);
  const [connecting, setConnecting] = useState(false);

  const loadServices = useCallback(async () => {
    if (!server?.connected) return;
    setLoadingSvcs(true);
    try {
      const list = await api.systemdListServices(server.id);
      setServices(list);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoadingSvcs(false);
    }
  }, [server, pushToast]);

  const loadLogs = useCallback(async () => {
    if (!server?.connected) return;
    setLoadingLogs(true);
    try {
      const res =
        logMode === "journal"
          ? await api.logsQueryJournal(server.id, {
              unit: logUnit || null,
              lines: 120,
              priority: logPriority,
              grep: logGrep || null,
            })
          : await api.logsTailFile(server.id, logFilePath, 120, logGrep || null);
      setLogSource(res.source);
      setLogLines(res.lines);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
      setFollowLogs(false);
    } finally {
      setLoadingLogs(false);
    }
  }, [server, logMode, logUnit, logFilePath, logPriority, logGrep, pushToast]);

  useEffect(() => {
    if (server?.connected) {
      void loadServices();
    } else {
      setServices([]);
      setLogLines([]);
    }
  }, [server?.id, server?.connected, loadServices]);

  useEffect(() => {
    if (server?.connected && tab === "logs") {
      void loadLogs();
    }
  }, [server?.id, server?.connected, tab, logMode, logUnit, logPriority]);

  useEffect(() => {
    if (!server?.connected || tab !== "logs" || !followLogs) return;
    const id = window.setInterval(() => {
      void loadLogs();
    }, 2500);
    return () => window.clearInterval(id);
  }, [server?.connected, tab, followLogs, loadLogs]);

  const handleControl = async (
    unit: string,
    action: "start" | "stop" | "restart" | "reload" | "enable" | "disable"
  ) => {
    if (!server) return;
    setBusyUnit(unit);
    try {
      const msg = await api.systemdControlService(server.id, unit, action);
      pushToast("success", msg);
      await loadServices();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyUnit(null);
    }
  };

  const handleInspectUnit = async (unit: string) => {
    if (!server) return;
    try {
      const content = await api.systemdGetUnitFile(server.id, unit);
      setUnitFileModal({ unit, content });
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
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
      all: services.length,
      running: services.filter((s) => s.activeState === "active" && s.subState === "running")
        .length,
      failed: services.filter((s) => s.activeState === "failed").length,
      inactive: services.filter((s) => s.activeState !== "active" && s.activeState !== "failed")
        .length,
    }),
    [services]
  );

  const filteredServices = useMemo(() => {
    const q = svcSearch.trim().toLowerCase();
    return services.filter((s) => {
      if (svcFilter === "running" && !(s.activeState === "active" && s.subState === "running"))
        return false;
      if (svcFilter === "failed" && s.activeState !== "failed") return false;
      if (svcFilter === "inactive" && (s.activeState === "active" || s.activeState === "failed"))
        return false;
      if (!q) return true;
      return s.unit.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
    });
  }, [services, svcFilter, svcSearch]);

  if (!server || !server.connected) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center">
        <div className="max-w-sm rounded-xl border border-border bg-surface p-7">
          <Cog className="mx-auto mb-3 size-8 text-muted" />
          <h3 className="text-sm font-semibold text-foreground">
            {lang === "vi" ? "Dịch vụ & PM2" : "Services & PM2"}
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
    <div className="flex h-full min-h-0 flex-col">
      {/* Header & Tabs */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
        <div className="flex items-center gap-2.5">
          <h1 className="text-sm font-semibold text-foreground">
            {lang === "vi" ? "Dịch vụ & PM2" : "Services & PM2"}
          </h1>
          <span className="text-xs text-muted">{server.name}</span>
        </div>

        <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setTab("services")}
            className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 font-medium transition ${
              tab === "services" ? "seg-active" : "text-muted hover:text-foreground"
            }`}
          >
            <Cog className="size-3.5" />
            <span>Systemd ({services.length})</span>
            {counts.failed > 0 && (
              <span className="rounded-full bg-danger-bg px-1.5 text-[10px] text-danger">
                {counts.failed}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab("pm2")}
            className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 font-medium transition ${
              tab === "pm2" ? "seg-active" : "text-muted hover:text-foreground"
            }`}
          >
            <Zap className="size-3.5" />
            <span>PM2</span>
          </button>
          <button
            type="button"
            onClick={() => setTab("logs")}
            className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 font-medium transition ${
              tab === "logs" ? "seg-active" : "text-muted hover:text-foreground"
            }`}
          >
            <ScrollText className="size-3.5" />
            <span>Logs</span>
          </button>
          <button
            type="button"
            onClick={() => setTab("multilog")}
            className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 font-medium transition ${
              tab === "multilog" ? "seg-active" : "text-muted hover:text-foreground"
            }`}
          >
            <ScrollText className="size-3.5" />
            <span>{lang === "vi" ? "Gộp Log" : "Multi-Log"}</span>
          </button>
        </div>
      </div>

      {tab === "pm2" ? (
        <Pm2Panel serverId={server.id} serverName={server.name} />
      ) : tab === "multilog" ? (
        <MultiLogPanel serverId={server.id} />
      ) : tab === "services" ? (
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Filters */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
              {(
                [
                  ["all", `${lang === "vi" ? "Tất cả" : "All"} (${counts.all})`],
                  ["running", `${lang === "vi" ? "Đang chạy" : "Running"} (${counts.running})`],
                  ["failed", `${lang === "vi" ? "Lỗi" : "Failed"} (${counts.failed})`],
                  ["inactive", `${lang === "vi" ? "Dừng" : "Stopped"} (${counts.inactive})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSvcFilter(key)}
                  className={`h-7 cursor-pointer rounded-md px-2.5 font-medium transition ${
                    svcFilter === key ? "seg-active" : "text-muted hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
                <input
                  value={svcSearch}
                  onChange={(e) => setSvcSearch(e.target.value)}
                  placeholder={lang === "vi" ? "Tìm dịch vụ..." : "Filter unit..."}
                  className="np-input h-8 rounded-lg pl-8 pr-3 text-xs"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadServices()}
                className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
              >
                <RefreshCw className={`size-3.5 ${loadingSvcs ? "animate-spin" : ""}`} />
                <span>{lang === "vi" ? "Làm mới" : "Refresh"}</span>
              </button>
            </div>
          </div>

          {/* Services Table */}
          <div className="overflow-x-auto rounded-xl border border-border bg-surface">
            <table className="w-full text-xs">
              <thead className="border-b border-border text-[11px] text-muted">
                <tr>
                  <th className="py-2.5 pl-4 text-left font-medium">Unit</th>
                  <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Trạng thái" : "Status"}</th>
                  <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Khởi động" : "Boot"}</th>
                  <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Mô tả" : "Description"}</th>
                  <th className="py-2.5 pr-4 text-right font-medium">{lang === "vi" ? "Thao tác" : "Actions"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {filteredServices.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-muted">
                      {loadingSvcs
                        ? lang === "vi"
                          ? "Đang tải..."
                          : "Loading..."
                        : lang === "vi"
                          ? "Không có dịch vụ phù hợp."
                          : "No matching services."}
                    </td>
                  </tr>
                ) : (
                  filteredServices.map((svc) => {
                    const isBusy = busyUnit === svc.unit;
                    const isRunning = svc.activeState === "active";
                    const isFailed = svc.activeState === "failed";
                    const isEnabled = svc.enabledState === "enabled";
                    return (
                      <tr key={svc.unit} className="hover:bg-item-hover">
                        <td className="whitespace-nowrap py-2.5 pl-4 font-mono-code font-medium text-foreground">
                          <div className="flex items-center gap-1.5">
                            {isFailed && <AlertTriangle className="size-3.5 shrink-0 text-danger" />}
                            {svc.unit}
                          </div>
                        </td>
                        <td className="whitespace-nowrap py-2.5">
                          <StatusBadge
                            tone={isFailed ? "error" : isRunning ? "success" : "neutral"}
                          >
                            {svc.activeState} ({svc.subState})
                          </StatusBadge>
                        </td>
                        <td className="whitespace-nowrap py-2.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleControl(svc.unit, isEnabled ? "disable" : "enable")
                            }
                            className={`cursor-pointer rounded-md px-2 py-0.5 font-mono-code text-[11px] transition ${
                              isEnabled
                                ? "bg-primary-light text-primary"
                                : "bg-background text-muted hover:text-foreground"
                            }`}
                          >
                            {svc.enabledState}
                          </button>
                        </td>
                        <td className="max-w-sm truncate py-2.5 text-muted">{svc.description}</td>
                        <td className="whitespace-nowrap py-2.5 pr-4 text-right">
                          <div className="inline-flex items-center gap-1">
                            {isBusy ? (
                              <Loader2 className="mr-2 size-4 animate-spin text-muted" />
                            ) : (
                              <>
                                {!isRunning && (
                                  <button
                                    type="button"
                                    onClick={() => void handleControl(svc.unit, "start")}
                                    title={lang === "vi" ? "Chạy" : "Start"}
                                    className="cursor-pointer rounded-md p-1.5 text-success hover:bg-success-bg"
                                  >
                                    <Play className="size-3.5" />
                                  </button>
                                )}
                                {isRunning && (
                                  <button
                                    type="button"
                                    onClick={() => void handleControl(svc.unit, "stop")}
                                    title={lang === "vi" ? "Dừng" : "Stop"}
                                    className="cursor-pointer rounded-md p-1.5 text-danger hover:bg-danger-bg"
                                  >
                                    <Square className="size-3.5" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => void handleControl(svc.unit, "restart")}
                                  title="Restart"
                                  className="cursor-pointer rounded-md p-1.5 text-warning hover:bg-warning-bg"
                                >
                                  <RotateCw className="size-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setLogMode("journal");
                                    setLogUnit(svc.unit);
                                    setTab("logs");
                                  }}
                                  title="Logs"
                                  className="cursor-pointer rounded-md p-1.5 text-primary hover:bg-primary-light"
                                >
                                  <ScrollText className="size-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleInspectUnit(svc.unit)}
                                  title="Unit file"
                                  className="cursor-pointer rounded-md p-1.5 text-muted hover:bg-item-hover hover:text-foreground"
                                >
                                  <FileText className="size-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* Log Center Tab */
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-5">
          {/* Controls */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-3">
            <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setLogMode("journal")}
                className={`h-7 cursor-pointer rounded-md px-2.5 font-medium ${
                  logMode === "journal" ? "seg-active" : "text-muted hover:text-foreground"
                }`}
              >
                journalctl
              </button>
              <button
                type="button"
                onClick={() => setLogMode("file")}
                className={`h-7 cursor-pointer rounded-md px-2.5 font-medium ${
                  logMode === "file" ? "seg-active" : "text-muted hover:text-foreground"
                }`}
              >
                /var/log
              </button>
            </div>

            {logMode === "journal" ? (
              <>
                <select
                  value={logUnit}
                  onChange={(e) => setLogUnit(e.target.value)}
                  className="np-input h-8 rounded-lg px-2.5 font-mono-code text-xs"
                >
                  <option value="">{lang === "vi" ? "Tất cả unit" : "All units"}</option>
                  {services.map((s) => (
                    <option key={s.unit} value={s.unit}>
                      {s.unit}
                    </option>
                  ))}
                </select>
                <select
                  value={logPriority}
                  onChange={(e) => setLogPriority(e.target.value)}
                  className="np-input h-8 rounded-lg px-2.5 text-xs"
                >
                  <option value="all">{lang === "vi" ? "Mọi mức" : "All levels"}</option>
                  <option value="err">Error+</option>
                  <option value="warning">Warning+</option>
                  <option value="info">Info+</option>
                </select>
              </>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                {LOG_FILE_BOOKMARKS.map((fp) => (
                  <button
                    key={fp}
                    type="button"
                    onClick={() => {
                      setLogFilePath(fp);
                      setTimeout(() => void loadLogs(), 0);
                    }}
                    className={`cursor-pointer rounded-md px-2 py-1 font-mono-code text-[11px] ${
                      logFilePath === fp
                        ? "bg-primary-light font-medium text-primary"
                        : "bg-background text-muted hover:text-foreground"
                    }`}
                  >
                    {fp}
                  </button>
                ))}
              </div>
            )}

            <form
              className="flex min-w-[180px] flex-1 items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                void loadLogs();
              }}
            >
              <input
                value={logGrep}
                onChange={(e) => setLogGrep(e.target.value)}
                placeholder={lang === "vi" ? "Lọc nội dung (grep)..." : "Filter text (grep)..."}
                className="np-input h-8 w-full rounded-lg px-2.5 text-xs"
              />
              <button
                type="submit"
                className="np-btn h-8 shrink-0 cursor-pointer rounded-lg px-3 text-xs font-medium"
              >
                {lang === "vi" ? "Lọc" : "Query"}
              </button>
            </form>

            <button
              type="button"
              onClick={() => setFollowLogs((v) => !v)}
              className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium ${
                followLogs ? "bg-success-bg text-success" : "np-btn"
              }`}
            >
              {followLogs ? <Pause className="size-3.5" /> : <Power className="size-3.5" />}
              <span>{followLogs ? "Live (2.5s)" : "Live"}</span>
            </button>
          </div>

          {/* Log Output Console */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface">
            <div className="flex items-center justify-between border-b border-border px-4 py-2 text-[11px] text-muted">
              <span className="font-mono-code">
                {logSource} · {logLines.length} {lang === "vi" ? "dòng" : "lines"}
              </span>
              {loadingLogs && <Loader2 className="size-3.5 animate-spin text-muted" />}
            </div>
            <div className="term-panel flex-1 space-y-1 overflow-y-auto p-4 font-mono-code text-[12px] leading-relaxed">
              {logLines.length === 0 ? (
                <div className="py-10 text-center text-[#8b949e]">
                  {lang === "vi" ? "Không có dòng log phù hợp." : "No matching log lines."}
                </div>
              ) : (
                logLines.map((line, i) => {
                  const lower = line.toLowerCase();
                  const cls =
                    lower.includes("fatal") ||
                    lower.includes("error") ||
                    lower.includes("failed") ||
                    lower.includes("failure")
                      ? "rounded bg-rose-500/15 px-1.5 text-[#fda4af]"
                      : lower.includes("warn") || lower.includes("ban ") || lower.includes("block")
                        ? "text-[#fcd34d]"
                        : "text-[#e6edf3]";
                  return (
                    <div key={i} className={`break-all ${cls}`}>
                      <span className="mr-3 select-none text-[#6e7681]">
                        {String(i + 1).padStart(3, " ")}
                      </span>
                      {line}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Unit File Inspector Modal */}
      {unitFileModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setUnitFileModal(null)}
        >
          <div
            className="flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-surface-overlay shadow-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-3">
              <span className="font-mono-code text-xs font-semibold text-foreground">
                systemctl cat {unitFileModal.unit}
              </span>
              <button
                type="button"
                onClick={() => setUnitFileModal(null)}
                className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
            <pre className="term-panel overflow-y-auto p-5 font-mono-code text-xs leading-relaxed text-[#e6edf3]">
              {unitFileModal.content}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
