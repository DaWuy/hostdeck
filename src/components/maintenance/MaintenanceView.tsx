import React, { useCallback, useEffect, useState } from "react";
import {
  Wrench,
  Clock,
  Package,
  HardDrive,
  Play,
  Plus,
  Trash2,
  RefreshCw,
  ArrowUp,
  Save,
  Loader2,
  Plug,
  AlertTriangle,
  CheckCircle2,
  Power,
  Layers,
  Terminal,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { api } from "../../lib/api";
import { extractErrorMessage, formatBytes } from "../../lib/format";
import type {
  CronJob,
  DiskUsageEntry,
  PackageStatus,
  SystemMaintenanceInfo,
} from "../../lib/types";
import { PlaybooksPanel } from "./PlaybooksPanel";

const CRON_PRESETS = [
  { label: "Every 5m", expr: "*/5 * * * *" },
  { label: "Hourly", expr: "0 * * * *" },
  { label: "Daily 02:00", expr: "0 2 * * *" },
  { label: "Weekly Sun 03:00", expr: "0 3 * * 0" },
  { label: "On Reboot", expr: "@reboot" },
];

function describeCron(expr: string): string {
  const s = expr.trim();
  if (s === "@reboot") return "Runs once on system startup";
  if (s === "@daily" || s === "0 0 * * *") return "Daily at 00:00";
  if (s === "@hourly" || s === "0 * * * *") return "Every hour on minute 0";
  const parts = s.split(/\s+/);
  if (parts.length !== 5) return "Custom cron schedule";
  const [min, hour, dom, mon, dow] = parts;
  if (min.startsWith("*/") && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
    return `Every ${min.slice(2)} minutes`;
  }
  if (dom === "*" && mon === "*" && dow === "*" && /^\d+$/.test(min) && /^\d+$/.test(hour)) {
    return `Every day at ${hour.padStart(2, "0")}:${min.padStart(2, "0")}`;
  }
  if (dom === "*" && mon === "*" && /^\d+$/.test(dow) && /^\d+$/.test(min) && /^\d+$/.test(hour)) {
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    return `Every ${days[Number(dow) % 7]} at ${hour.padStart(2, "0")}:${min.padStart(2, "0")}`;
  }
  return `Schedule: ${s}`;
}

export const MaintenanceView: React.FC = () => {
  const { servers, selectedServerId, lang, setHostKeyPrompt, refreshServers, pushToast } =
    useAppStore();
  const server = servers.find((s) => s.id === selectedServerId) ?? null;

  const [tab, setTab] = useState<"cron" | "packages" | "disk" | "playbooks">("cron");
  const [connecting, setConnecting] = useState(false);

  // Cron
  const [cronJobs, setCronJobs] = useState<CronJob[]>([]);
  const [loadingCron, setLoadingCron] = useState(false);
  const [newSched, setNewSched] = useState("0 2 * * *");
  const [newCmd, setNewCmd] = useState("");
  const [newComment, setNewComment] = useState("");
  const [cronOutput, setCronOutput] = useState<{ cmd: string; out: string; code: number } | null>(
    null
  );
  const [busyCron, setBusyCron] = useState(false);

  // Packages
  const [pkgStatus, setPkgStatus] = useState<PackageStatus | null>(null);
  const [loadingPkgs, setLoadingPkgs] = useState(false);
  const [upgradingPkgs, setUpgradingPkgs] = useState(false);
  const [pkgLog, setPkgLog] = useState<string | null>(null);

  // Disk Analyzer & System Controls
  const [diskPath, setDiskPath] = useState("/");
  const [diskEntries, setDiskEntries] = useState<DiskUsageEntry[]>([]);
  const [loadingDisk, setLoadingDisk] = useState(false);
  const [sysInfo, setSysInfo] = useState<SystemMaintenanceInfo | null>(null);
  const [hostnameInput, setHostnameInput] = useState("");
  const [tzInput, setTzInput] = useState("");
  const [swapSizeGb, setSwapSizeGb] = useState(2);
  const [busySys, setBusySys] = useState(false);

  const loadCron = useCallback(async () => {
    if (!server?.connected) return;
    setLoadingCron(true);
    try {
      setCronJobs(await api.maintListCron(server.id));
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoadingCron(false);
    }
  }, [server, pushToast]);

  const loadPackages = useCallback(async () => {
    if (!server?.connected) return;
    setLoadingPkgs(true);
    try {
      setPkgStatus(await api.maintListPackages(server.id));
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoadingPkgs(false);
    }
  }, [server, pushToast]);

  const loadDiskAndSys = useCallback(
    async (pathToScan = diskPath) => {
      if (!server?.connected) return;
      setLoadingDisk(true);
      try {
        const [entries, info] = await Promise.all([
          api.maintDiskUsage(server.id, pathToScan),
          api.maintGetInfo(server.id),
        ]);
        setDiskPath(pathToScan);
        setDiskEntries(entries);
        setSysInfo(info);
        setHostnameInput(info.hostname);
        setTzInput(info.timezone);
      } catch (err) {
        pushToast("error", extractErrorMessage(err));
      } finally {
        setLoadingDisk(false);
      }
    },
    [server, diskPath, pushToast]
  );

  useEffect(() => {
    if (!server?.connected) return;
    if (tab === "cron") void loadCron();
    if (tab === "packages") void loadPackages();
    if (tab === "disk") void loadDiskAndSys(diskPath);
  }, [server?.id, server?.connected, tab]);

  const saveCronList = async (next: CronJob[], msg: string) => {
    if (!server) return;
    setBusyCron(true);
    try {
      const updated = await api.maintSaveCron(server.id, next);
      setCronJobs(updated);
      pushToast("success", msg);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyCron(false);
    }
  };

  const handleAddCron = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSched.trim() || !newCmd.trim()) return;
    const next: CronJob[] = [
      ...cronJobs,
      {
        index: cronJobs.length,
        schedule: newSched.trim(),
        command: newCmd.trim(),
        enabled: true,
        comment: newComment.trim(),
      },
    ];
    await saveCronList(next, "Cron job added and installed.");
    setNewCmd("");
    setNewComment("");
  };

  const handleRunCronNow = async (cmd: string) => {
    if (!server) return;
    setBusyCron(true);
    try {
      const res = await api.maintRunCronNow(server.id, cmd);
      setCronOutput({
        cmd,
        out: `${res.stdout}${res.stderr ? `\n[stderr]\n${res.stderr}` : ""}`.trim() || "(no output)",
        code: res.exitCode,
      });
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyCron(false);
    }
  };

  const handleUpgradePackages = async (refreshOnly: boolean) => {
    if (!server) return;
    if (
      !refreshOnly &&
      !(await useAppStore.getState().askConfirm({
        title: `Cập nhật toàn bộ gói trên ${server.name}?`,
        confirmLabel: "Cập nhật",
      }))
    ) {
      return;
    }
    setUpgradingPkgs(true);
    try {
      const res = await api.maintUpgradePackages(server.id, refreshOnly);
      setPkgLog(`${res.stdout}${res.stderr ? `\n${res.stderr}` : ""}`);
      pushToast(
        res.exitCode === 0 ? "success" : "error",
        refreshOnly ? "Package index refreshed." : `Package upgrade exited with code ${res.exitCode}.`
      );
      await loadPackages();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setUpgradingPkgs(false);
    }
  };

  const handleDiskParent = () => {
    if (diskPath === "/") return;
    const parts = diskPath.split("/").filter(Boolean);
    parts.pop();
    const parent = parts.length === 0 ? "/" : `/${parts.join("/")}`;
    void loadDiskAndSys(parent);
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
        pushToast("success", `Connected to ${server.name}.`);
      } else {
        pushToast("error", res.message);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setConnecting(false);
    }
  };

  if (!server || !server.connected) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center">
        <div className="max-w-sm rounded-xl border border-border bg-surface p-7">
          <Wrench className="mx-auto mb-3 size-8 text-muted" />
          <h3 className="text-sm font-semibold text-foreground">
            {lang === "vi" ? "Cron & Công thức" : "Cron & Playbooks"}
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

  const securityPkgCount =
    pkgStatus?.upgradable.filter((p) => p.isSecurity).length ?? 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header & Tabs */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
        <div className="flex items-center gap-2.5">
          <h1 className="text-sm font-semibold text-foreground">
            {lang === "vi" ? "Cron & Công thức" : "Cron & Playbooks"}
          </h1>
          <span className="text-xs text-muted">{server.name}</span>
        </div>

        <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
          {[
            { id: "cron" as const, label: "Cron", icon: Clock },
            { id: "packages" as const, label: lang === "vi" ? "Gói" : "Packages", icon: Package },
            { id: "disk" as const, label: lang === "vi" ? "Ổ đĩa & Swap" : "Disk & Swap", icon: HardDrive },
            { id: "playbooks" as const, label: lang === "vi" ? "Công thức" : "Playbooks", icon: Terminal },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 font-medium transition ${
                  tab === t.id ? "seg-active" : "text-muted hover:text-foreground"
                }`}
              >
                <Icon className="size-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-5">
        {tab === "playbooks" && (
          <PlaybooksPanel serverId={server.id} serverName={server.name} />
        )}

        {tab === "cron" && (
          <>
            <form onSubmit={handleAddCron} className="space-y-3 rounded-xl border border-border bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  {lang === "vi" ? "Thêm lịch Cron" : "Add Cron Job"}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {CRON_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => setNewSched(p.expr)}
                      className="np-btn cursor-pointer rounded-md px-2 py-0.5 text-[11px]"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 items-end gap-2.5 sm:grid-cols-12">
                <div className="sm:col-span-3">
                  <label className="mb-1 block text-[11px] text-muted">
                    {lang === "vi" ? "Lịch chạy *" : "Schedule *"}
                  </label>
                  <input
                    required
                    value={newSched}
                    onChange={(e) => setNewSched(e.target.value)}
                    placeholder="0 2 * * *"
                    className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
                  />
                </div>
                <div className="sm:col-span-5">
                  <label className="mb-1 block text-[11px] text-muted">
                    {lang === "vi" ? "Lệnh *" : "Command *"}
                  </label>
                  <input
                    required
                    value={newCmd}
                    onChange={(e) => setNewCmd(e.target.value)}
                    placeholder="/usr/local/bin/backup.sh"
                    className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] text-muted">
                    {lang === "vi" ? "Ghi chú" : "Label"}
                  </label>
                  <input
                    value={newComment}
                    onChange={(e) => setNewComment(e.target.value)}
                    placeholder="DB dump"
                    className="np-input h-9 w-full rounded-lg px-2.5 text-xs"
                  />
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="submit"
                    disabled={busyCron}
                    className="np-btn-primary inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                  >
                    <Plus className="size-3.5" />
                    <span>{lang === "vi" ? "Thêm" : "Add"}</span>
                  </button>
                </div>
              </div>
              <div className="text-[11px] text-muted">
                {describeCron(newSched)}
              </div>
            </form>

            <div className="overflow-hidden rounded-xl border border-border bg-surface">
              <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
                <span className="text-xs font-semibold text-foreground">
                  Crontab ({cronJobs.length})
                </span>
                <button
                  type="button"
                  onClick={() => void loadCron()}
                  className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
                >
                  <RefreshCw className={`size-3.5 ${loadingCron ? "animate-spin" : ""}`} />
                </button>
              </div>
              <table className="w-full text-xs">
                <thead className="border-b border-border text-[11px] text-muted">
                  <tr>
                    <th className="py-2 pl-4 text-left font-medium">{lang === "vi" ? "Trạng thái" : "State"}</th>
                    <th className="py-2 text-left font-medium">{lang === "vi" ? "Lịch" : "Schedule"}</th>
                    <th className="py-2 text-left font-medium">{lang === "vi" ? "Lệnh" : "Command"}</th>
                    <th className="py-2 pr-4 text-right font-medium">{lang === "vi" ? "Thao tác" : "Actions"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {cronJobs.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-muted">
                        {lang === "vi" ? "Chưa có tác vụ Cron nào." : "No cron jobs configured."}
                      </td>
                    </tr>
                  ) : (
                    cronJobs.map((job, idx) => (
                      <tr key={idx} className="hover:bg-item-hover">
                        <td className="whitespace-nowrap py-2.5 pl-4">
                          <button
                            type="button"
                            disabled={busyCron}
                            onClick={() => {
                              const next = cronJobs.map((j, i) =>
                                i === idx ? { ...j, enabled: !j.enabled } : j
                              );
                              void saveCronList(
                                next,
                                job.enabled
                                  ? lang === "vi" ? "Đã tạm dừng Cron." : "Paused."
                                  : lang === "vi" ? "Đã bật Cron." : "Enabled."
                              );
                            }}
                            className={`cursor-pointer rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              job.enabled
                                ? "bg-success-bg text-success"
                                : "bg-secondary text-muted"
                            }`}
                          >
                            {job.enabled ? (lang === "vi" ? "Đang bật" : "Active") : (lang === "vi" ? "Tạm dừng" : "Paused")}
                          </button>
                        </td>
                        <td className="whitespace-nowrap py-2.5">
                          <div className="font-mono-code font-medium text-primary">
                            {job.schedule}
                          </div>
                          <div className="text-[10px] text-muted">
                            {describeCron(job.schedule)}
                          </div>
                        </td>
                        <td className="max-w-md py-2.5">
                          {job.comment && (
                            <div className="mb-0.5 text-xs font-medium text-foreground">
                              {job.comment}
                            </div>
                          )}
                          <div className="truncate font-mono-code text-[11px] text-muted">
                            {job.command}
                          </div>
                        </td>
                        <td className="whitespace-nowrap py-2.5 pr-4 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busyCron}
                              onClick={() => void handleRunCronNow(job.command)}
                              title={lang === "vi" ? "Chạy ngay" : "Run now"}
                              className="cursor-pointer rounded-md p-1.5 text-success hover:bg-success-bg"
                            >
                              <Play className="size-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={busyCron}
                              onClick={() => {
                                const next = cronJobs.filter((_, i) => i !== idx);
                                void saveCronList(next, lang === "vi" ? "Đã xóa Cron." : "Deleted.");
                              }}
                              title={lang === "vi" ? "Xóa" : "Delete"}
                              className="cursor-pointer rounded-md p-1.5 text-muted hover:bg-danger-bg hover:text-danger"
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {cronOutput && (
              <div className="overflow-hidden rounded-xl border border-border bg-surface">
                <div className="flex items-center justify-between border-b border-border px-4 py-2 text-xs">
                  <span className="truncate font-mono-code text-foreground">
                    {cronOutput.cmd}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      cronOutput.code === 0
                        ? "bg-success-bg text-success"
                        : "bg-danger-bg text-danger"
                    }`}
                  >
                    exit {cronOutput.code}
                  </span>
                </div>
                <pre className="term-panel max-h-52 overflow-y-auto p-4 font-mono-code text-xs text-[#e6edf3]">
                  {cronOutput.out}
                </pre>
              </div>
            )}
          </>
        )}

        {tab === "packages" && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-surface p-4">
              <div className="flex items-center gap-3">
                <Package className="size-5 text-muted" />
                <div>
                  <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <span className="font-mono-code uppercase text-primary">
                      {pkgStatus?.manager ?? "..."}
                    </span>
                    <span>
                      {pkgStatus?.upgradable.length ?? 0}{" "}
                      {lang === "vi" ? "gói có bản cập nhật" : "upgradable"}
                    </span>
                    {securityPkgCount > 0 && (
                      <span className="rounded-full bg-danger-bg px-2 py-0.5 text-[10px] text-danger">
                        {securityPkgCount} {lang === "vi" ? "bảo mật" : "security"}
                      </span>
                    )}
                    {pkgStatus?.rebootRequired && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-warning">
                        <AlertTriangle className="size-3" />{" "}
                        {lang === "vi" ? "Cần khởi động lại" : "Reboot required"}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleUpgradePackages(true)}
                  disabled={upgradingPkgs}
                  className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                >
                  <RefreshCw className={`size-3.5 ${loadingPkgs || upgradingPkgs ? "animate-spin" : ""}`} />
                  <span>{lang === "vi" ? "Kiểm tra" : "Check"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleUpgradePackages(false)}
                  disabled={upgradingPkgs || (pkgStatus?.upgradable.length ?? 0) === 0}
                  className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium disabled:opacity-40"
                >
                  {upgradingPkgs ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Power className="size-3.5" />
                  )}
                  <span>
                    {lang === "vi" ? "Cập nhật tất cả" : "Upgrade All"} ({pkgStatus?.upgradable.length ?? 0})
                  </span>
                </button>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-border bg-surface">
              <table className="w-full text-xs">
                <thead className="border-b border-border text-[11px] text-muted">
                  <tr>
                    <th className="py-2.5 pl-4 text-left font-medium">{lang === "vi" ? "Tên gói" : "Package"}</th>
                    <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Loại" : "Type"}</th>
                    <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Hiện tại" : "Current"}</th>
                    <th className="py-2.5 pr-4 text-left font-medium">{lang === "vi" ? "Bản mới" : "Available"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60 font-mono-code">
                  {(pkgStatus?.upgradable ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-10 text-center font-sans text-success">
                        <CheckCircle2 className="mr-1.5 inline size-4" />
                        {lang === "vi" ? "Hệ thống đã cập nhật mới nhất." : "All packages up to date."}
                      </td>
                    </tr>
                  ) : (
                    pkgStatus!.upgradable.map((pkg) => (
                      <tr key={pkg.name} className="hover:bg-item-hover">
                        <td className="py-2.5 pl-4 font-medium text-foreground">{pkg.name}</td>
                        <td className="py-2.5 font-sans">
                          {pkg.isSecurity ? (
                            <span className="rounded-full bg-danger-bg px-2 py-0.5 text-[10px] font-semibold text-danger">
                              {lang === "vi" ? "Bảo mật" : "Security"}
                            </span>
                          ) : (
                            <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted">
                              {lang === "vi" ? "Thường" : "Standard"}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 text-muted">{pkg.currentVersion}</td>
                        <td className="py-2.5 pr-4 text-primary">{pkg.newVersion}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {pkgLog && (
              <div className="overflow-hidden rounded-xl border border-border bg-surface">
                <div className="border-b border-border px-4 py-2 text-xs text-muted">
                  Output
                </div>
                <pre className="term-panel max-h-56 overflow-y-auto p-4 font-mono-code text-xs text-[#e6edf3]">
                  {pkgLog}
                </pre>
              </div>
            )}
          </>
        )}

        {tab === "disk" && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Disk Space Drill-Down Analyzer */}
            <div className="space-y-3 rounded-xl border border-border bg-surface p-4 lg:col-span-7">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-xs font-semibold text-foreground">
                  <HardDrive className="size-4 text-warning" />
                  <span>{lang === "vi" ? "Dung lượng thư mục" : "Disk Usage"}</span>
                </h3>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleDiskParent}
                    disabled={diskPath === "/"}
                    className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs disabled:opacity-40"
                  >
                    <ArrowUp className="size-3" /> {lang === "vi" ? "Lên" : "Up"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void loadDiskAndSys(diskPath)}
                    className="np-btn inline-flex size-7 cursor-pointer items-center justify-center rounded-md"
                  >
                    <RefreshCw className={`size-3.5 ${loadingDisk ? "animate-spin" : ""}`} />
                  </button>
                </div>
              </div>

              <div className="rounded-lg bg-background px-3 py-1.5 font-mono-code text-xs text-primary">
                {diskPath}
              </div>

              <div className="space-y-2">
                {diskEntries.length === 0 ? (
                  <div className="py-8 text-center text-xs text-muted">
                    {loadingDisk
                      ? lang === "vi" ? "Đang tính dung lượng..." : "Calculating..."
                      : lang === "vi" ? "Không có thư mục con." : "No subdirectories."}
                  </div>
                ) : (
                  diskEntries.map((d) => (
                    <button
                      key={d.path}
                      type="button"
                      onClick={() => void loadDiskAndSys(d.path)}
                      className="w-full cursor-pointer rounded-lg border border-border bg-background p-2.5 text-left transition hover:bg-item-hover"
                    >
                      <div className="mb-1.5 flex items-center justify-between text-xs">
                        <span className="font-mono-code font-medium text-foreground">{d.path}</span>
                        <span className="font-mono-code text-warning">
                          {formatBytes(d.sizeBytes)}{" "}
                          <span className="text-muted">({d.pctOfParent.toFixed(1)}%)</span>
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{ width: `${Math.max(2, d.pctOfParent)}%` }}
                        />
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>

            {/* Hostname, Timezone & Swap */}
            <div className="space-y-4 lg:col-span-5">
              <div className="space-y-3 rounded-xl border border-border bg-surface p-4">
                <h3 className="text-xs font-semibold text-foreground">
                  {lang === "vi" ? "Hostname & Múi giờ" : "Hostname & Timezone"}
                </h3>
                <div className="space-y-3">
                  <div>
                    <label className="mb-1 block text-[11px] text-muted">Hostname</label>
                    <div className="flex gap-2">
                      <input
                        value={hostnameInput}
                        onChange={(e) => setHostnameInput(e.target.value)}
                        className="np-input h-8 flex-1 rounded-lg px-2.5 font-mono-code text-xs"
                      />
                      <button
                        type="button"
                        disabled={busySys}
                        onClick={async () => {
                          setBusySys(true);
                          try {
                            const msg = await api.maintSetHostname(server.id, hostnameInput);
                            pushToast("success", msg);
                            await loadDiskAndSys(diskPath);
                          } catch (err) {
                            pushToast("error", extractErrorMessage(err));
                          } finally {
                            setBusySys(false);
                          }
                        }}
                        className="np-btn inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg px-3 text-xs font-medium"
                      >
                        <Save className="size-3.5" /> {lang === "vi" ? "Lưu" : "Apply"}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] text-muted">
                      {lang === "vi" ? "Múi giờ (vd: Asia/Ho_Chi_Minh)" : "Timezone (e.g. UTC)"}
                    </label>
                    <div className="flex gap-2">
                      <input
                        value={tzInput}
                        onChange={(e) => setTzInput(e.target.value)}
                        className="np-input h-8 flex-1 rounded-lg px-2.5 font-mono-code text-xs"
                      />
                      <button
                        type="button"
                        disabled={busySys}
                        onClick={async () => {
                          setBusySys(true);
                          try {
                            const msg = await api.maintSetTimezone(server.id, tzInput);
                            pushToast("success", msg);
                            await loadDiskAndSys(diskPath);
                          } catch (err) {
                            pushToast("error", extractErrorMessage(err));
                          } finally {
                            setBusySys(false);
                          }
                        }}
                        className="np-btn inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg px-3 text-xs font-medium"
                      >
                        <Save className="size-3.5" /> {lang === "vi" ? "Lưu" : "Apply"}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-3 rounded-xl border border-border bg-surface p-4">
                <h3 className="flex items-center gap-2 text-xs font-semibold text-foreground">
                  <Layers className="size-4 text-primary" />
                  <span>Swap</span>
                </h3>
                <div className="font-mono-code text-xs text-foreground">
                  {sysInfo?.swapUsedMb ?? 0} MB / {sysInfo?.swapTotalMb ?? 0} MB
                </div>
                {(sysInfo?.swapFiles ?? []).length > 0 && (
                  <div className="space-y-1 rounded-lg bg-background p-2.5 font-mono-code text-[11px] text-muted">
                    {sysInfo!.swapFiles.map((sf, i) => (
                      <div key={i}>{sf}</div>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2 pt-1">
                  <select
                    value={swapSizeGb}
                    onChange={(e) => setSwapSizeGb(Number(e.target.value))}
                    className="np-input h-8 rounded-lg px-2.5 text-xs"
                  >
                    {[1, 2, 4, 8].map((gb) => (
                      <option key={gb} value={gb}>
                        {gb} GB
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busySys}
                    onClick={async () => {
                      if (
                        !(await useAppStore.getState().askConfirm({
                          title: `Tạo ${swapSizeGb} GB swapfile trên ${server.name}?`,
                          message: "Đường dẫn: /swapfile",
                          confirmLabel: "Tạo Swap",
                        }))
                      ) {
                        return;
                      }
                      setBusySys(true);
                      try {
                        const msg = await api.maintCreateSwap(server.id, swapSizeGb);
                        pushToast("success", msg);
                        await loadDiskAndSys(diskPath);
                      } catch (err) {
                        pushToast("error", extractErrorMessage(err));
                      } finally {
                        setBusySys(false);
                      }
                    }}
                    className="np-btn-primary h-8 flex-1 cursor-pointer rounded-lg px-3 text-xs font-medium"
                  >
                    {lang === "vi" ? "Tạo /swapfile" : "Create /swapfile"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
