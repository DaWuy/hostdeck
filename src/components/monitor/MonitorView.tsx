import React, { useCallback, useEffect, useState } from "react";
import {
  Cpu,
  HardDrive,
  MemoryStick,
  Globe,
  Terminal,
  FolderOpen,
  RotateCcw,
  Wrench,
  ShieldCheck,
  Play,
  Plug,
  Plus,
  Server,
  Loader2,
  X,
  CheckCircle2,
  AlertTriangle,
  Pencil,
  Trash2,
  ArrowUpDown,
  Activity,
  Search,
  Skull,
} from "lucide-react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import {
  extractErrorMessage,
  formatSpeed,
  formatTime,
  formatUptime,
  maskHost,
} from "../../lib/format";
import type {
  AuditLogRecord,
  CloudflareOverview,
  DockerOverview,
  Fail2BanStatus,
  MetricHistoryPoint,
  ProxyOverview,
  UfwStatus,
} from "../../lib/types";
import { ProgressBar, StatusBadge } from "../ui/Primitives";

function timeAgo(tsSec: number, lang: "vi" | "en"): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - tsSec);
  if (diff < 60) return lang === "vi" ? `${diff} giây trước` : `${diff}s ago`;
  if (diff < 3600) return lang === "vi" ? `${Math.floor(diff / 60)} phút trước` : `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return lang === "vi" ? `${Math.floor(diff / 3600)} giờ trước` : `${Math.floor(diff / 3600)}h ago`;
  return lang === "vi" ? `${Math.floor(diff / 86400)} ngày trước` : `${Math.floor(diff / 86400)}d ago`;
}

export const MonitorView: React.FC = () => {
  const {
    servers,
    selectedServerId,
    metricsByServer,
    appSettings,
    theme,
    hideIps,
    setServerMetrics,
    setDockerCount,
    setActiveSection,
    openAddServerModal,
    deleteServerById,
    setHostKeyPrompt,
    refreshServers,
    refreshDemoStatus,
    setSelectedServerId,
    pushToast,
  } = useAppStore();
  const { t, lang } = useT();

  const server = servers.find((s) => s.id === selectedServerId) ?? null;
  const metrics = server ? metricsByServer[server.id] ?? null : null;

  const [history, setHistory] = useState<MetricHistoryPoint[]>([]);
  const [range, setRange] = useState<"15m" | "1h" | "6h" | "24h">("1h");
  const [connecting, setConnecting] = useState(false);
  const [demoStarting, setDemoStarting] = useState(false);

  const [dockerOv, setDockerOv] = useState<DockerOverview | null>(null);
  const [proxyOv, setProxyOv] = useState<ProxyOverview | null>(null);
  const [cfOv, setCfOv] = useState<CloudflareOverview | null>(null);
  const [ufwStatus, setUfwStatus] = useState<UfwStatus | null>(null);
  const [f2bStatus, setF2bStatus] = useState<Fail2BanStatus | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [backupCount, setBackupCount] = useState<number>(0);
  const [busyContainer, setBusyContainer] = useState<string | null>(null);

  const [cmdModalOpen, setCmdModalOpen] = useState(false);
  const [quickCmd, setQuickCmd] = useState("uptime && free -h && df -h /");
  const [quickCmdRunning, setQuickCmdRunning] = useState(false);
  const [quickCmdOut, setQuickCmdOut] = useState<string | null>(null);
  const [procModalOpen, setProcModalOpen] = useState(false);
  const [procQuery, setProcQuery] = useState("");
  const [killingPid, setKillingPid] = useState<number | null>(null);

  const historyLimit = range === "15m" ? 20 : range === "1h" ? 40 : range === "6h" ? 80 : 120;

  const fetchMetrics = useCallback(async () => {
    if (!server || !server.connected) return;
    try {
      const m = await api.collectServerMetrics(server.id);
      setServerMetrics(server.id, m);
      const hist = await api.getMetricHistory(server.id, historyLimit);
      setHistory(hist);
    } catch {
      // transient poll error ignored
    }
  }, [server, historyLimit, setServerMetrics]);

  const fetchOverviewPanels = useCallback(async () => {
    if (!server || !server.connected) return;
    const [dRes, pRes, cRes, uRes, fRes, aRes, bRes] = await Promise.allSettled([
      api.dockerOverview(server.id),
      api.proxyOverview(server.id),
      api.cfTunnelOverview(server.id),
      api.securityUfwStatus(server.id),
      api.securityFail2banStatus(server.id),
      api.listAuditLogs(6),
      api.backupListJobs(server.id),
    ]);
    if (dRes.status === "fulfilled") {
      setDockerOv(dRes.value);
      setDockerCount(server.id, dRes.value.containers.length);
    }
    if (pRes.status === "fulfilled") setProxyOv(pRes.value);
    if (cRes.status === "fulfilled") setCfOv(cRes.value);
    if (uRes.status === "fulfilled") setUfwStatus(uRes.value);
    if (fRes.status === "fulfilled") setF2bStatus(fRes.value);
    if (aRes.status === "fulfilled") setAuditLogs(aRes.value);
    if (bRes.status === "fulfilled") setBackupCount(bRes.value.length);
  }, [server, setDockerCount]);

  useEffect(() => {
    if (!server) return;
    setDockerOv(null);
    setProxyOv(null);
    setCfOv(null);
    setUfwStatus(null);
    setF2bStatus(null);
    if (server.connected) {
      void fetchMetrics();
      void fetchOverviewPanels();
    } else {
      void api.getMetricHistory(server.id, historyLimit).then(setHistory).catch(() => setHistory([]));
      void api.listAuditLogs(5).then(setAuditLogs).catch(() => {});
    }
  }, [server?.id, server?.connected, historyLimit]);

  useEffect(() => {
    if (!server?.connected) return;
    const intervalMs = Math.max(2, appSettings.defaultMonitorIntervalSecs) * 1000;
    const timer = window.setInterval(() => {
      void fetchMetrics();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [server?.id, server?.connected, fetchMetrics, appSettings.defaultMonitorIntervalSecs]);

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
        pushToast(
          "success",
          lang === "vi"
            ? `Đã kết nối ${server.name} (${res.latencyMs}ms).`
            : `Connected to ${server.name} (${res.latencyMs}ms).`
        );
      } else {
        pushToast("error", res.message);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setConnecting(false);
    }
  };

  const handleStartDemo = async () => {
    setDemoStarting(true);
    try {
      const st = await api.startDemoVps();
      await refreshDemoStatus();
      await refreshServers();
      if (st.serverId) {
        setSelectedServerId(st.serverId);
        const res = await api.connectServer(st.serverId, true);
        if (res.ok) {
          await refreshServers();
          pushToast(
            "success",
            lang === "vi"
              ? `Đã kết nối VPS thử nghiệm (${res.latencyMs}ms).`
              : `Demo server connected (${res.latencyMs}ms).`
          );
        }
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setDemoStarting(false);
    }
  };

  const handleContainerQuickAction = async (id: string, action: "restart" | "start") => {
    if (!server) return;
    setBusyContainer(id);
    try {
      await api.dockerContainerAction(server.id, id, action);
      const ov = await api.dockerOverview(server.id);
      setDockerOv(ov);
      setDockerCount(server.id, ov.containers.length);
      pushToast(
        "success",
        lang === "vi" ? "Đã cập nhật trạng thái container." : `Container ${action} completed.`
      );
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyContainer(null);
    }
  };

  const handleKillProcess = async (pid: number, command: string, force: boolean) => {
    if (!server) return;
    const ok = await useAppStore.getState().askConfirm({
      title: force
        ? lang === "vi"
          ? `Buộc dừng tiến trình #${pid}?`
          : `Force kill PID #${pid}?`
        : lang === "vi"
        ? `Dừng tiến trình #${pid}?`
        : `Stop PID #${pid}?`,
      message: `${force ? "SIGKILL (-9)" : "SIGTERM (-15)"} · ${command}`,
      confirmLabel: force ? "SIGKILL" : "SIGTERM",
      danger: true,
    });
    if (!ok) return;
    setKillingPid(pid);
    try {
      const msg = await api.processKill(server.id, pid, force);
      pushToast("success", msg);
      const fresh = await api.collectServerMetrics(server.id);
      setServerMetrics(server.id, fresh);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setKillingPid(null);
    }
  };

  const handleReboot = async () => {
    if (!server) return;
    const msg =
      lang === "vi"
        ? `Khởi động lại máy chủ ${server.name} (${maskHost(server.host, hideIps)})? Các phiên đang mở sẽ tạm ngắt.`
        : `Reboot ${server.name} (${maskHost(server.host, hideIps)})? Active connections will drop.`;
    if (
      !(await useAppStore.getState().askConfirm({
        title: lang === "vi" ? `Khởi động lại ${server.name}?` : `Reboot ${server.name}?`,
        message: msg,
        confirmLabel: lang === "vi" ? "Khởi động lại" : "Reboot",
        danger: true,
      }))
    ) return;
    try {
      // Delayed, so that the command can report success before the connection drops
      await api.execQuickCommand(
        server.id,
        "nohup sh -c 'sleep 1; sudo -n reboot || reboot' >/dev/null 2>&1 &"
      );
      pushToast("warning", lang === "vi" ? `Đã gửi lệnh khởi động lại tới ${server.name}.` : `Reboot signal sent to ${server.name}.`);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleRunQuickCmd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server || !quickCmd.trim()) return;
    setQuickCmdRunning(true);
    try {
      const res = await api.execQuickCommand(server.id, quickCmd.trim());
      setQuickCmdOut(
        [res.stdout, res.stderr ? `STDERR:\n${res.stderr}` : ""]
          .filter(Boolean)
          .join("\n") || `(exit code ${res.exitCode})`
      );
    } catch (err) {
      setQuickCmdOut(`Error: ${extractErrorMessage(err)}`);
    } finally {
      setQuickCmdRunning(false);
    }
  };

  if (!server) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-surface p-6 text-center">
          <span className="mx-auto flex size-10 items-center justify-center rounded-xl bg-background text-muted">
            <Server className="size-5" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-foreground">{t("dash.noServerTitle")}</h2>
            <p className="mt-1 text-xs text-muted">{t("dash.noServerDesc")}</p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => openAddServerModal(null)}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground hover:bg-primary-hover"
            >
              <Plus className="size-3.5" />
              <span>{t("dash.addServer")}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleStartDemo()}
              disabled={demoStarting}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-secondary px-3.5 text-xs font-medium text-foreground hover:bg-secondary-hover"
            >
              {demoStarting ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
              <span>{t("dash.startDemo")}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!server.connected) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-surface p-6 text-center">
          <span className="mx-auto flex size-10 items-center justify-center rounded-xl bg-background text-muted">
            <Plug className="size-5" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              {server.name} · Offline
            </h2>
            <p className={`mt-1 text-xs text-muted ${hideIps ? "" : "font-mono-code"}`}>
              {hideIps
                ? `${server.groupName}${server.osInfo ? ` · ${server.osInfo}` : ""}`
                : `${server.username}@${server.host}:${server.port}`}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void handleConnect()}
              disabled={connecting}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground hover:bg-primary-hover"
            >
              {connecting ? <Loader2 className="size-3.5 animate-spin" /> : <Plug className="size-3.5" />}
              <span>{t("common.connectSsh")}</span>
            </button>
            <button
              type="button"
              onClick={() => openAddServerModal(server)}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-secondary px-3 text-xs font-medium text-foreground hover:bg-secondary-hover"
            >
              <Pencil className="size-3.5" />
              <span>{t("common.editConfig")}</span>
            </button>
            <button
              type="button"
              onClick={() => void deleteServerById(server)}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-danger-bg px-3 text-xs font-medium text-danger hover:bg-danger-bg-hover"
            >
              <Trash2 className="size-3.5" />
              <span>{t("common.deleteServer")}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const memUsedGb = (metrics?.memUsedMb ?? 0) / 1024;
  const memTotalGb = (metrics?.memTotalMb ?? 0) / 1024;
  const memCachedGb = (metrics?.memCachedMb ?? 0) / 1024;
  const memPct = memTotalGb > 0 ? Math.min(100, (memUsedGb / memTotalGb) * 100) : 0;

  const rootDisk =
    metrics?.disks.find((d) => d.mountPoint === "/") ?? metrics?.disks[0] ?? null;
  const diskPct = rootDisk ? Math.min(100, rootDisk.usedPct) : 0;
  const diskUsedGb = rootDisk ? rootDisk.usedBytes / 1073741824 : 0;
  const diskTotalGb = rootDisk ? rootDisk.totalBytes / 1073741824 : 0;
  const diskAvailGb = rootDisk ? rootDisk.availBytes / 1073741824 : 0;
  const primaryIface = metrics?.netInterfaces[0]?.name || "eth0";

  const chartData = history.map((h) => ({
    time: formatTime(h.ts),
    cpu: Number(h.cpuPct.toFixed(1)),
    mem: h.memTotalMb > 0 ? Number(((h.memUsedMb / h.memTotalMb) * 100).toFixed(1)) : 0,
  }));

  const runningContainers = dockerOv?.containers.filter((c) => c.state === "running").length ?? 0;
  const totalContainers = dockerOv?.containers.length ?? 0;
  const ufwPorts = (ufwStatus?.rules ?? [])
    .filter((r) => r.action.toUpperCase().includes("ALLOW"))
    .slice(0, 4)
    .map((r) => r.to.split("/")[0])
    .join(", ");

  const isDark = theme === "dark";
  const primaryStroke = isDark ? "#60a5fa" : "#2563eb";
  const mutedStroke = isDark ? "#8b93a7" : "#6b6b70";
  const gridStroke = isDark ? "rgba(160,180,220,0.12)" : "#eaeaea";

  return (
    <div className="h-full overflow-y-auto p-4 lg:p-5 space-y-4">
      {/* Node Quick Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span className="text-sm font-semibold text-foreground">{server.name}</span>
          <StatusBadge tone="success">Online</StatusBadge>
          <span>{server.osInfo || metrics?.osPretty || "Linux"}</span>
          {metrics && (
            <>
              <span>·</span>
              <span>
                {metrics.cpuCores} vCPU · {memTotalGb.toFixed(1)} GB
              </span>
              <span>·</span>
              <span>Up {formatUptime(metrics.uptimeSecs)}</span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setProcQuery("");
              setProcModalOpen(true);
            }}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-secondary px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary-hover"
          >
            <Activity className="size-3.5 text-muted" />
            <span>
              {lang === "vi" ? "Tiến trình" : "Processes"}
              {metrics?.processes?.length ? ` (${metrics.processes.length})` : ""}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSection("files")}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-secondary px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary-hover"
          >
            <FolderOpen className="size-3.5 text-muted" />
            <span>{t("dash.openSftp")}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setQuickCmdOut(null);
              setCmdModalOpen(true);
            }}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-secondary px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary-hover"
          >
            <Wrench className="size-3.5 text-muted" />
            <span>{t("dash.runCmd")}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleReboot()}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-secondary px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary-hover"
          >
            <RotateCcw className="size-3.5 text-muted" />
            <span>{t("dash.reboot")}</span>
          </button>
          <button
            type="button"
            onClick={() => openAddServerModal(server)}
            title={t("nav.editServer")}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-item-hover hover:text-foreground"
          >
            <Pencil className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void deleteServerById(server)}
            title={t("nav.deleteServer")}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-danger-bg hover:text-danger"
          >
            <Trash2 className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Unified 4-KPI Strip */}
      <div className="overflow-hidden rounded-xl border border-border bg-border">
        <div className="grid grid-cols-2 gap-px lg:grid-cols-4">
          <div className="bg-surface p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted">{t("dash.cpuUsage")}</span>
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-muted">
                <Cpu className="size-4" />
              </span>
            </div>
            <p className="mt-2.5 text-2xl font-semibold tabular-nums text-foreground">
              {metrics ? `${metrics.cpuPct.toFixed(1)}%` : "—"}
            </p>
            <div className="mt-2">
              <ProgressBar value={metrics?.cpuPct ?? 0} />
            </div>
            <p className="mt-2 truncate text-xs tabular-nums text-muted">
              Load:{" "}
              {metrics
                ? `${metrics.load1.toFixed(2)} · ${metrics.load5.toFixed(2)}`
                : "—"}
            </p>
          </div>

          <div className="bg-surface p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted">{t("dash.memory")}</span>
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-muted">
                <MemoryStick className="size-4" />
              </span>
            </div>
            <p className="mt-2.5 text-2xl font-semibold tabular-nums text-foreground">
              {memUsedGb.toFixed(2)}{" "}
              <span className="text-sm font-normal text-muted">/ {memTotalGb.toFixed(1)} GB</span>
            </p>
            <div className="mt-2">
              <ProgressBar value={memPct} />
            </div>
            <p className="mt-2 truncate text-xs tabular-nums text-muted">
              {memPct.toFixed(0)}% · Cache {memCachedGb.toFixed(1)} GB
            </p>
          </div>

          <div className="bg-surface p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted">
                {t("dash.disk")} ({rootDisk?.mountPoint || "/"})
              </span>
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-muted">
                <HardDrive className="size-4" />
              </span>
            </div>
            <p className="mt-2.5 text-2xl font-semibold tabular-nums text-foreground">
              {rootDisk ? diskUsedGb.toFixed(1) : "—"}{" "}
              <span className="text-sm font-normal text-muted">
                {rootDisk ? `/ ${diskTotalGb.toFixed(0)} GB` : ""}
              </span>
            </p>
            <div className="mt-2">
              <ProgressBar value={diskPct} />
            </div>
            <p className="mt-2 truncate text-xs tabular-nums text-muted">
              {lang === "vi" ? "Còn trống" : "Avail"} {diskAvailGb.toFixed(1)} GB
            </p>
          </div>

          <div className="bg-surface p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted">
                {t("dash.network")} ({primaryIface})
              </span>
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-muted">
                <ArrowUpDown className="size-4" />
              </span>
            </div>
            <p className="mt-2.5 text-xl font-semibold tabular-nums text-foreground">
              {metrics ? formatSpeed(metrics.totalRxBps) : "—"}
            </p>
            <p className="mt-1.5 truncate text-xs tabular-nums text-muted">
              ↑ {metrics ? formatSpeed(metrics.totalTxBps) : "—"}
            </p>
            <p className="mt-1 truncate text-xs tabular-nums text-muted">
              {lang === "vi" ? "Cập nhật mỗi" : "Poll every"}{" "}
              {appSettings.defaultMonitorIntervalSecs}s
            </p>
          </div>
        </div>
      </div>

      {/* 2:1 Asymmetric Grid */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        {/* Left 2 Columns: Resource History Chart + Docker Containers */}
        <div className="min-w-0 space-y-4 xl:col-span-2">
          <section className="rounded-xl border border-border bg-surface p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <h2 className="text-sm font-semibold text-foreground">
                  {t("dash.resourceHistory")}
                </h2>
                <span className="flex items-center gap-2 text-[11px] text-muted">
                  <span className="inline-flex items-center gap-1">
                    <span className="size-2 rounded-full bg-primary" /> CPU
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-0.5 w-2.5 bg-muted" /> RAM
                  </span>
                </span>
              </div>
              <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
                {(["15m", "1h", "6h", "24h"] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRange(r)}
                    className={`h-7 cursor-pointer rounded-md px-2 whitespace-nowrap transition-colors ${
                      range === r ? "seg-active" : "text-muted hover:text-foreground"
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>

            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 6, right: 8, bottom: 0, left: -18 }}>
                  <defs>
                    <linearGradient id="histCpuFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={primaryStroke} stopOpacity={0.22} />
                      <stop offset="100%" stopColor={primaryStroke} stopOpacity={0.0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke={gridStroke} strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="time"
                    tick={{ fill: mutedStroke, fontSize: 11 }}
                    axisLine={{ stroke: gridStroke }}
                    tickLine={false}
                  />
                  <YAxis
                    domain={[0, 100]}
                    ticks={[0, 25, 50, 75, 100]}
                    tickFormatter={(v) => `${v}%`}
                    tick={{ fill: mutedStroke, fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: isDark ? "#171a26" : "#ffffff",
                      border: `1px solid ${isDark ? "rgba(160,180,220,0.18)" : "#e2e2e7"}`,
                      borderRadius: "12px",
                      fontSize: "12px",
                      color: isDark ? "#e9edf5" : "#2c2c2c",
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="mem"
                    name="RAM %"
                    stroke={mutedStroke}
                    strokeWidth={1.6}
                    strokeDasharray="4 3"
                    fill="none"
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="cpu"
                    name="CPU %"
                    stroke={primaryStroke}
                    strokeWidth={2}
                    fill="url(#histCpuFill)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="overflow-hidden rounded-xl border border-border bg-surface">
            <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-3.5">
              <h2 className="text-sm font-semibold text-foreground">
                {t("sec.docker")} ({runningContainers}/{totalContainers} {t("dash.running")})
              </h2>
              <button
                type="button"
                onClick={() => setActiveSection("docker")}
                className="inline-flex h-8 cursor-pointer items-center rounded-lg px-2 text-xs font-medium text-primary hover:bg-item-hover"
              >
                {t("dash.manage")}
              </button>
            </div>

            {dockerOv && dockerOv.containers.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-border text-xs font-medium text-muted">
                      <th className="px-5 py-2.5">Container</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">{lang === "vi" ? "Cổng" : "Ports"}</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">RAM</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">{lang === "vi" ? "Trạng thái" : "Status"}</th>
                      <th className="px-5 py-2.5 text-right whitespace-nowrap">{lang === "vi" ? "Thao tác" : "Actions"}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {dockerOv.containers.slice(0, 6).map((c) => {
                      const isRunning = c.state === "running";
                      const busy = busyContainer === c.id;
                      return (
                        <tr key={c.id} className="transition-colors hover:bg-surface-hover">
                          <td className="px-5 py-3 font-medium whitespace-nowrap text-foreground">
                            {c.name}
                          </td>
                          <td className="max-w-[140px] truncate px-3 py-3 font-mono-code text-xs text-muted">
                            {c.ports || "—"}
                          </td>
                          <td className="px-3 py-3 text-xs whitespace-nowrap tabular-nums text-foreground">
                            {c.memUsage ? c.memUsage.split("/")[0].trim() : "0 MB"}
                          </td>
                          <td className="px-3 py-3 whitespace-nowrap">
                            <StatusBadge tone={isRunning ? "success" : "error"}>
                              {isRunning ? (lang === "vi" ? "Đang chạy" : "Running") : c.state}
                            </StatusBadge>
                          </td>
                          <td className="px-5 py-3 text-right whitespace-nowrap">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void handleContainerQuickAction(
                                  c.id,
                                  isRunning ? "restart" : "start"
                                )
                              }
                              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-secondary px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary-hover disabled:opacity-50"
                            >
                              {isRunning ? (
                                <RotateCcw className="size-3.5 text-muted" />
                              ) : (
                                <Play className="size-3.5 text-success" />
                              )}
                              <span>{isRunning ? t("dash.restart") : t("dash.start")}</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="flex h-36 items-center justify-center text-sm text-muted">
                {dockerOv === null
                  ? lang === "vi"
                    ? "Đang tải danh sách container..."
                    : "Loading containers..."
                  : lang === "vi"
                  ? "Không có container Docker nào."
                  : "No Docker containers found."}
              </div>
            )}
          </section>
        </div>

        {/* Right 1 Column */}
        <div className="min-w-0 space-y-4">
          <section className="rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">{t("dash.websitesSsl")}</h2>
              <button
                type="button"
                onClick={() => setActiveSection("proxy")}
                className="inline-flex h-8 cursor-pointer items-center rounded-lg px-2 text-xs font-medium text-primary hover:bg-item-hover"
              >
                {lang === "vi" ? "Mở" : "Open"}
              </button>
            </div>
            {(cfOv?.installed || (proxyOv && proxyOv.sites.length > 0)) ? (
              <div className="mt-2 divide-y divide-border">
                {cfOv?.installed && (
                  <div className="flex items-center justify-between gap-2 py-2.5 text-xs">
                    <span className="truncate font-medium text-foreground">
                      Cloudflare Tunnel
                      {cfOv.edgeLocations.length > 0 ? ` (${cfOv.edgeLocations.slice(0, 2).join(", ")})` : ""}
                    </span>
                    <span
                      className={`shrink-0 font-medium ${
                        cfOv.serviceState === "active" ? "text-success" : "text-muted"
                      }`}
                    >
                      {cfOv.serviceState === "active"
                        ? cfOv.activeConnections > 0
                          ? `Online · ${cfOv.activeConnections}`
                          : "Online"
                        : "Offline"}
                    </span>
                  </div>
                )}
                {(proxyOv?.sites ?? []).slice(0, 4).map((site) => (
                  <div key={site.name} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                    <span className="truncate font-medium text-foreground">
                      {site.domains[0] || site.name}
                    </span>
                    <span className={`shrink-0 font-medium ${site.sslEnabled ? "text-success" : "text-muted"}`}>
                      {site.sslEnabled ? "SSL" : "HTTP"}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-xs text-muted">
                {lang === "vi" ? "Chưa bật Cloudflare Tunnel hoặc Nginx." : "No tunnel or Nginx site."}
              </p>
            )}
          </section>

          <section className="rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">{t("dash.securityFirewall")}</h2>
              <button
                type="button"
                onClick={() => setActiveSection("security")}
                className="inline-flex h-8 cursor-pointer items-center rounded-lg px-2 text-xs font-medium text-primary hover:bg-item-hover"
              >
                {lang === "vi" ? "Cấu hình" : "Configure"}
              </button>
            </div>
            <ul className="mt-3 space-y-2.5 text-xs text-foreground">
              <li className="flex items-center gap-2">
                {ufwStatus?.active ? (
                  <CheckCircle2 className="size-4 shrink-0 text-success" />
                ) : (
                  <AlertTriangle className="size-4 shrink-0 text-warning" />
                )}
                <span className="truncate">
                  {ufwStatus?.active
                    ? `UFW ${t("fw.active")}${ufwPorts ? ` (${ufwPorts})` : ""}`
                    : `UFW ${t("fw.inactive")}`}
                </span>
              </li>
              <li className="flex items-center gap-2">
                {f2bStatus?.running ? (
                  <ShieldCheck className="size-4 shrink-0 text-success" />
                ) : (
                  <AlertTriangle className="size-4 shrink-0 text-muted" />
                )}
                <span>
                  {f2bStatus?.running
                    ? `Fail2ban (${f2bStatus.jails.length} jail)`
                    : lang === "vi"
                    ? "Fail2ban chưa chạy"
                    : "Fail2ban stopped"}
                </span>
              </li>
              <li className="flex items-center gap-2">
                <Globe className="size-4 shrink-0 text-muted" />
                <span>
                  {lang === "vi" ? `Sao lưu: ${backupCount} tác vụ` : `Backups: ${backupCount} job(s)`}
                </span>
              </li>
            </ul>
          </section>

          <section className="rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">{t("dash.recentActions")}</h2>
              <button
                type="button"
                onClick={() => setActiveSection("audit")}
                className="inline-flex h-8 cursor-pointer items-center rounded-lg px-2 text-xs font-medium text-primary hover:bg-item-hover"
              >
                {lang === "vi" ? "Xem hết" : "View all"}
              </button>
            </div>
            {auditLogs.length > 0 ? (
              <div className="mt-2 divide-y divide-border text-xs">
                {auditLogs.slice(0, 4).map((ev) => (
                  <div key={ev.id} className="py-2.5">
                    <p className="truncate font-medium text-foreground">
                      {ev.action} · {ev.target}
                    </p>
                    <p className="mt-0.5 text-muted">{timeAgo(ev.createdAt, lang)}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-xs text-muted">
                {lang === "vi" ? "Chưa có nhật ký thao tác nào." : "No recorded actions yet."}
              </p>
            )}
          </section>
        </div>
      </div>

      {/* Quick Command Runner Modal */}
      {cmdModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setCmdModalOpen(false)}
        >
          <div
            className="w-full max-w-2xl space-y-4 rounded-2xl border border-border bg-surface p-5 shadow-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
                <Terminal className="size-4 text-primary" />
                <span>
                  {lang === "vi" ? `Chạy lệnh trên ${server.name}` : `Run Command on ${server.name}`}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => setCmdModalOpen(false)}
                aria-label={t("common.close")}
                className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-item-hover hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleRunQuickCmd(e)} className="flex gap-2">
              <input
                type="text"
                autoFocus
                value={quickCmd}
                onChange={(e) => setQuickCmd(e.target.value)}
                placeholder={lang === "vi" ? "Nhập lệnh shell..." : "Enter shell command..."}
                className="h-10 flex-1 rounded-xl border border-border-strong bg-surface px-3.5 font-mono-code text-xs text-foreground outline-hidden focus:border-focus focus:ring-2 focus:ring-focus"
              />
              <button
                type="submit"
                disabled={quickCmdRunning}
                className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary-hover disabled:opacity-50"
              >
                {quickCmdRunning ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
                <span>{t("common.run")}</span>
              </button>
            </form>
            {quickCmdOut !== null && (
              <pre className="term-panel max-h-72 overflow-auto whitespace-pre-wrap rounded-xl p-4 text-xs leading-relaxed text-[#e6edf3]">
                {quickCmdOut}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* Process Manager Modal */}
      {procModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setProcModalOpen(false)}
        >
          <div
            className="flex max-h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Activity className="size-4 text-primary" />
                <h3 className="text-sm font-semibold text-foreground">
                  {lang === "vi"
                    ? `Tiến trình đang chạy · ${server.name}`
                    : `Running Processes · ${server.name}`}
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
                  <input
                    type="text"
                    value={procQuery}
                    onChange={(e) => setProcQuery(e.target.value)}
                    placeholder={lang === "vi" ? "Lọc PID, user, lệnh..." : "Filter PID, user, command..."}
                    className="np-input h-8 w-56 rounded-lg pl-8 pr-2.5 text-xs"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setProcModalOpen(false)}
                  aria-label={t("common.close")}
                  className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-item-hover hover:text-foreground"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-surface">
                  <tr className="border-b border-border text-[11px] font-medium text-muted">
                    <th className="px-4 py-2.5">PID</th>
                    <th className="px-3 py-2.5">User</th>
                    <th className="px-3 py-2.5 text-right">CPU %</th>
                    <th className="px-3 py-2.5 text-right">RAM %</th>
                    <th className="px-3 py-2.5">{lang === "vi" ? "Lệnh" : "Command"}</th>
                    <th className="px-4 py-2.5 text-right">{lang === "vi" ? "Thao tác" : "Action"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {(metrics?.processes ?? [])
                    .filter((p) => {
                      const q = procQuery.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        String(p.pid).includes(q) ||
                        p.user.toLowerCase().includes(q) ||
                        p.command.toLowerCase().includes(q)
                      );
                    })
                    .map((p) => {
                      const busy = killingPid === p.pid;
                      return (
                        <tr key={p.pid} className="hover:bg-surface-hover">
                          <td className="px-4 py-2 font-mono-code font-medium tabular-nums text-foreground">
                            {p.pid}
                          </td>
                          <td className="px-3 py-2 font-mono-code text-muted">{p.user}</td>
                          <td className="px-3 py-2 text-right font-mono-code tabular-nums text-foreground">
                            {p.cpuPct.toFixed(1)}%
                          </td>
                          <td className="px-3 py-2 text-right font-mono-code tabular-nums text-foreground">
                            {p.memPct.toFixed(1)}%
                          </td>
                          <td className="max-w-[360px] truncate px-3 py-2 font-mono-code text-muted" title={p.command}>
                            {p.command}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleKillProcess(p.pid, p.command, false)}
                                className="np-btn h-7 cursor-pointer rounded-md px-2 text-[11px] font-medium disabled:opacity-50"
                                title="SIGTERM (-15)"
                              >
                                {busy ? <Loader2 className="size-3 animate-spin" /> : "Stop"}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleKillProcess(p.pid, p.command, true)}
                                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-danger-bg px-2 text-[11px] font-medium text-danger hover:bg-danger-bg-hover disabled:opacity-50"
                                title="SIGKILL (-9)"
                              >
                                <Skull className="size-3" />
                                <span>Kill</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  {(metrics?.processes ?? []).length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-muted">
                        {lang === "vi" ? "Chưa có dữ liệu tiến trình." : "No process data yet."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
