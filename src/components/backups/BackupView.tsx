import React, { useCallback, useEffect, useState } from "react";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import {
  Archive,
  Database,
  Play,
  RotateCcw,
  Download,
  Trash2,
  Plus,
  RefreshCw,
  CloudUpload,
  Loader2,
  Plug,
  CheckCircle2,
  XCircle,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { api } from "../../lib/api";
import { extractErrorMessage, formatBytes, formatDateTime } from "../../lib/format";
import type { BackupJob, BackupRunRecord } from "../../lib/types";
import { StatusBadge } from "../ui/Primitives";

export const BackupView: React.FC = () => {
  const { servers, selectedServerId, lang, setHostKeyPrompt, refreshServers, pushToast, askConfirm } =
    useAppStore();
  const server = servers.find((s) => s.id === selectedServerId) ?? null;

  const [jobs, setJobs] = useState<BackupJob[]>([]);
  const [runs, setRuns] = useState<BackupRunRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const [name, setName] = useState("");
  const [kind, setKind] = useState<"files" | "postgres" | "mysql" | "mongodb">("mysql");
  const [sourceTarget, setSourceTarget] = useState("app");
  const [dockerContainer, setDockerContainer] = useState("");
  const [dbUser, setDbUser] = useState("root");
  const [destDir, setDestDir] = useState("/var/backups/hostdeck");
  const [rcloneRemote, setRcloneRemote] = useState("");
  const [keepLast, setKeepLast] = useState(7);

  const loadAll = useCallback(async () => {
    if (!server) return;
    setLoading(true);
    try {
      const [j, r] = await Promise.all([
        api.backupListJobs(server.id),
        api.backupListRuns(server.id, 40),
      ]);
      setJobs(j);
      setRuns(r);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [server, pushToast]);

  useEffect(() => {
    if (server) {
      void loadAll();
    } else {
      setJobs([]);
      setRuns([]);
    }
  }, [server?.id, loadAll]);

  const handleCreateJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server) return;
    setBusyId("create");
    try {
      await api.backupUpsertJob({
        serverId: server.id,
        name: name.trim(),
        kind,
        sourceTarget: sourceTarget.trim(),
        dockerContainer: dockerContainer.trim(),
        dbUser: dbUser.trim(),
        destDir: destDir.trim(),
        rcloneRemote: rcloneRemote.trim(),
        keepLast,
      });
      setName("");
      pushToast("success", lang === "vi" ? "Đã lưu tác vụ sao lưu." : "Backup job saved.");
      await loadAll();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRunJob = async (job: BackupJob) => {
    if (!server?.connected) {
      pushToast("warning", lang === "vi" ? "Kết nối VPS trước." : "Connect VPS first.");
      return;
    }
    setBusyId(job.id);
    try {
      const run = await api.backupRunJob(job.id);
      await loadAll();
      if (run.status === "ok") {
        pushToast(
          "success",
          `${job.name}: ${formatBytes(run.sizeBytes)} (${run.durationMs}ms)`
        );
      } else {
        pushToast("error", `${job.name}: ${lang === "vi" ? "Thất bại" : "Failed"}`);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadRun = async (run: BackupRunRecord) => {
    if (!server?.connected) return;
    try {
      const baseName = run.archivePath.split("/").pop() ?? "backup.gz";
      const localPath = await saveFileDialog({ defaultPath: baseName });
      if (!localPath) return;
      const bytes = await api.sftpDownloadFile(server.id, run.archivePath, localPath);
      pushToast("success", `${baseName} (${formatBytes(bytes)})`);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleRestoreRun = async (run: BackupRunRecord) => {
    if (!server?.connected) return;
    const ok = await askConfirm({
      title: lang === "vi" ? `Khôi phục "${run.jobName}"?` : `Restore "${run.jobName}"?`,
      message:
        lang === "vi"
          ? `${run.archivePath} sẽ ghi đè dữ liệu hiện tại.`
          : `${run.archivePath} will overwrite current data.`,
      confirmLabel: lang === "vi" ? "Khôi phục" : "Restore",
      danger: true,
    });
    if (!ok) return;
    setBusyId(run.id);
    try {
      const msg = await api.backupRestoreRun(run.id);
      pushToast("success", msg);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyId(null);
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

  if (!server) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center">
        <div className="max-w-sm rounded-xl border border-border bg-surface p-7">
          <Archive className="mx-auto mb-3 size-8 text-muted" />
          <h3 className="text-sm font-semibold text-foreground">
            {lang === "vi" ? "Sao lưu" : "Backups"}
          </h3>
          <p className="mt-1 text-xs text-muted">
            {lang === "vi" ? "Chọn một VPS bên trái." : "Select a server on the left."}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full space-y-4 overflow-y-auto p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Archive className="size-4 text-primary" />
          <h1 className="text-sm font-semibold text-foreground">
            {lang === "vi" ? "Sao lưu" : "Backups"}
          </h1>
          <span className="text-xs text-muted">{server.name}</span>
        </div>
        <div className="flex items-center gap-2">
          {!server.connected && (
            <button
              type="button"
              onClick={() => void handleConnect()}
              disabled={connecting}
              className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            >
              {connecting ? <Loader2 className="size-3.5 animate-spin" /> : <Plug className="size-3.5" />}
              <span>{lang === "vi" ? "Kết nối" : "Connect"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadAll()}
            className="np-btn inline-flex size-8 cursor-pointer items-center justify-center rounded-lg"
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Create Backup Job Form */}
      <form onSubmit={handleCreateJob} className="space-y-3 rounded-xl border border-border bg-surface p-4">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Plus className="size-3.5 text-muted" />
          <span>{lang === "vi" ? "Tạo tác vụ sao lưu" : "New Backup Job"}</span>
        </h3>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-3">
            <label className="mb-1 block text-[11px] text-muted">
              {lang === "vi" ? "Tên *" : "Name *"}
            </label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="DB Prod"
              className="np-input h-9 w-full rounded-lg px-2.5 text-xs"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] text-muted">
              {lang === "vi" ? "Loại" : "Type"}
            </label>
            <select
              value={kind}
              onChange={(e) => {
                const v = e.target.value as "files" | "postgres" | "mysql" | "mongodb";
                setKind(v);
                if (v === "files") {
                  setSourceTarget("/etc/nginx");
                  setDockerContainer("");
                } else if (v === "postgres") {
                  setSourceTarget("app");
                  setDbUser("postgres");
                } else if (v === "mysql") {
                  setSourceTarget("app");
                  setDbUser("root");
                } else {
                  setSourceTarget("app");
                }
              }}
              className="np-input h-9 w-full rounded-lg px-2.5 text-xs"
            >
              <option value="mysql">MySQL / MariaDB</option>
              <option value="postgres">PostgreSQL</option>
              <option value="mongodb">MongoDB</option>
              <option value="files">{lang === "vi" ? "Thư mục (tar.gz)" : "Folder (tar.gz)"}</option>
            </select>
          </div>

          <div className="sm:col-span-3">
            <label className="mb-1 block text-[11px] text-muted">
              {kind === "files"
                ? lang === "vi" ? "Đường dẫn *" : "Path *"
                : lang === "vi" ? "Tên DB *" : "DB Name *"}
            </label>
            <input
              required
              value={sourceTarget}
              onChange={(e) => setSourceTarget(e.target.value)}
              placeholder={kind === "files" ? "/var/www/app" : "app_db"}
              className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
            />
          </div>

          {kind !== "files" && (
            <>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] text-muted">
                  Container ({lang === "vi" ? "nếu có" : "opt"})
                </label>
                <input
                  value={dockerContainer}
                  onChange={(e) => setDockerContainer(e.target.value)}
                  placeholder="mysql"
                  className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] text-muted">User DB</label>
                <input
                  value={dbUser}
                  onChange={(e) => setDbUser(e.target.value)}
                  placeholder="root"
                  className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
                />
              </div>
            </>
          )}
        </div>

        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-12">
          <div className="sm:col-span-4">
            <label className="mb-1 block text-[11px] text-muted">
              {lang === "vi" ? "Thư mục lưu trên VPS" : "VPS Dest Dir"}
            </label>
            <input
              value={destDir}
              onChange={(e) => setDestDir(e.target.value)}
              className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
            />
          </div>
          <div className="sm:col-span-4">
            <label className="mb-1 flex items-center gap-1 text-[11px] text-muted">
              <CloudUpload className="size-3" />
              <span>rclone remote ({lang === "vi" ? "tùy chọn" : "opt"})</span>
            </label>
            <input
              value={rcloneRemote}
              onChange={(e) => setRcloneRemote(e.target.value)}
              placeholder="r2:backups/prod"
              className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] text-muted">
              {lang === "vi" ? "Giữ tối đa" : "Keep"}
            </label>
            <input
              type="number"
              min={1}
              max={100}
              value={keepLast}
              onChange={(e) => setKeepLast(Number(e.target.value))}
              className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={busyId === "create"}
              className="np-btn-primary h-9 w-full cursor-pointer rounded-lg px-3 text-xs font-medium"
            >
              {lang === "vi" ? "Lưu tác vụ" : "Save"}
            </button>
          </div>
        </div>
      </form>

      {/* Configured Backup Jobs */}
      {jobs.length > 0 && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {jobs.map((job) => (
            <div
              key={job.id}
              className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-surface p-4"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Database className="size-4 text-muted" />
                    <span className="text-xs font-semibold text-foreground">{job.name}</span>
                  </div>
                  <StatusBadge tone="primary">{job.kind}</StatusBadge>
                </div>
                <div className="mt-2 space-y-0.5 font-mono-code text-[11px] text-muted">
                  <div>
                    {job.sourceTarget}
                    {job.dockerContainer && ` (${job.dockerContainer})`}
                  </div>
                  <div>
                    {job.destDir} · {lang === "vi" ? "giữ" : "keep"} {job.keepLast}
                  </div>
                  {job.rcloneRemote && <div className="text-success">{job.rcloneRemote}</div>}
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-border pt-2.5">
                <button
                  type="button"
                  disabled={busyId === job.id || !server.connected}
                  onClick={() => void handleRunJob(job)}
                  className="np-btn inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-40"
                >
                  {busyId === job.id ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Play className="size-3 text-success" />
                  )}
                  <span>{lang === "vi" ? "Chạy ngay" : "Run"}</span>
                </button>

                <button
                  type="button"
                  onClick={async () => {
                    const ok = await askConfirm({
                      title: lang === "vi" ? `Xóa "${job.name}"?` : `Delete "${job.name}"?`,
                      confirmLabel: lang === "vi" ? "Xóa" : "Delete",
                      danger: true,
                    });
                    if (!ok) return;
                    await api.backupDeleteJob(job.id);
                    await loadAll();
                  }}
                  className="cursor-pointer rounded-md p-1.5 text-muted hover:bg-danger-bg hover:text-danger"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Backup Run History */}
      <div className="overflow-hidden rounded-xl border border-border bg-surface">
        <div className="border-b border-border px-4 py-2.5 text-xs font-semibold text-foreground">
          {lang === "vi" ? "Lịch sử sao lưu" : "History"} ({runs.length})
        </div>
        <table className="w-full text-xs">
          <thead className="border-b border-border text-[11px] text-muted">
            <tr>
              <th className="py-2 pl-4 text-left font-medium">{lang === "vi" ? "Thời gian" : "Time"}</th>
              <th className="py-2 text-left font-medium">{lang === "vi" ? "Bản sao lưu" : "Archive"}</th>
              <th className="py-2 text-left font-medium">{lang === "vi" ? "Trạng thái" : "Status"}</th>
              <th className="py-2 text-right font-medium">{lang === "vi" ? "Kích thước" : "Size"}</th>
              <th className="py-2 pr-4 text-right font-medium">{lang === "vi" ? "Thao tác" : "Actions"}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {runs.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-muted">
                  {lang === "vi" ? "Chưa có bản sao lưu nào." : "No backups yet."}
                </td>
              </tr>
            ) : (
              runs.map((run) => (
                <tr key={run.id} className="hover:bg-item-hover">
                  <td className="whitespace-nowrap py-2.5 pl-4 font-mono-code text-[11px] text-muted">
                    {formatDateTime(run.createdAt)}
                  </td>
                  <td className="max-w-md py-2.5">
                    <div className="font-medium text-foreground">{run.jobName}</div>
                    <div className="truncate font-mono-code text-[10px] text-muted">
                      {run.archivePath}
                    </div>
                  </td>
                  <td className="py-2.5">
                    {run.status === "ok" ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-success">
                        <CheckCircle2 className="size-3.5" /> OK ({run.durationMs}ms)
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] text-danger">
                        <XCircle className="size-3.5" /> {lang === "vi" ? "Lỗi" : "Failed"}
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 text-right font-mono-code text-primary">
                    {formatBytes(run.sizeBytes)}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-right">
                    {run.status === "ok" && (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!server.connected}
                          onClick={() => void handleDownloadRun(run)}
                          className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] disabled:opacity-40"
                        >
                          <Download className="size-3" /> {lang === "vi" ? "Tải về" : "Download"}
                        </button>
                        <button
                          type="button"
                          disabled={!server.connected || busyId === run.id}
                          onClick={() => void handleRestoreRun(run)}
                          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-warning-bg px-2 text-[11px] font-medium text-warning disabled:opacity-40"
                        >
                          <RotateCcw className="size-3" /> {lang === "vi" ? "Khôi phục" : "Restore"}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
