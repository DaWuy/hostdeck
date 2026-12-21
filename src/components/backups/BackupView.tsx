import React, { useCallback, useEffect, useState } from "react";
import { open as openFileDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import {
  Archive,
  Database,
  Play,
  RotateCcw,
  Download,
  Upload,
  Trash2,
  Plus,
  RefreshCw,
  HardDrive,
  FolderOpen,
  Loader2,
  Plug,
  CheckCircle2,
  XCircle,
  FileArchive,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { api } from "../../lib/api";
import { extractErrorMessage, formatBytes, formatDateTime } from "../../lib/format";
import type { BackupJob, BackupRunRecord, LocalBackupFile } from "../../lib/types";
import { StatusBadge } from "../ui/Primitives";

export const BackupView: React.FC = () => {
  const { servers, selectedServerId, lang, setHostKeyPrompt, refreshServers, pushToast, askConfirm } =
    useAppStore();
  const server = servers.find((s) => s.id === selectedServerId) ?? null;

  const [jobs, setJobs] = useState<BackupJob[]>([]);
  const [runs, setRuns] = useState<BackupRunRecord[]>([]);
  const [localFiles, setLocalFiles] = useState<LocalBackupFile[]>([]);
  const [tab, setTab] = useState<"jobs" | "local">("jobs");
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingLocal, setLoadingLocal] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const [name, setName] = useState("");
  const [kind, setKind] = useState<"files" | "postgres" | "mysql" | "mongodb">("mysql");
  const [sourceTarget, setSourceTarget] = useState("app");
  const [dockerContainer, setDockerContainer] = useState("");
  const [dbUser, setDbUser] = useState("root");
  const [destDir, setDestDir] = useState("/var/backups/hostdeck");
  const [localDir, setLocalDir] = useState("");
  const [keepLast, setKeepLast] = useState(7);

  // Load default local PC backup folder once on mount
  useEffect(() => {
    const saved = localStorage.getItem("hostdeck_local_backup_dir");
    if (saved) {
      setLocalDir(saved);
      return;
    }
    void api
      .backupDefaultLocalDir()
      .then((d) => {
        if (d) setLocalDir(d);
      })
      .catch(() => {});
  }, []);

  const refreshLocalFiles = useCallback(async (dirOverride?: string) => {
    const target = (dirOverride ?? localDir).trim();
    if (!target) return;
    setLoadingLocal(true);
    try {
      const files = await api.backupListLocalFiles(target);
      setLocalFiles(files);
    } catch {
      setLocalFiles([]);
    } finally {
      setLoadingLocal(false);
    }
  }, [localDir]);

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
      if (localDir.trim()) {
        void refreshLocalFiles(localDir);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [server, pushToast, localDir, refreshLocalFiles]);

  useEffect(() => {
    if (server) {
      void loadAll();
    } else {
      setJobs([]);
      setRuns([]);
    }
  }, [server?.id, loadAll]);

  useEffect(() => {
    if (localDir.trim()) {
      void refreshLocalFiles(localDir);
    }
  }, [localDir, refreshLocalFiles]);

  const handlePickLocalDir = async () => {
    try {
      const picked = await openFileDialog({
        directory: true,
        multiple: false,
        defaultPath: localDir || undefined,
      });
      if (typeof picked === "string" && picked.trim()) {
        setLocalDir(picked);
        localStorage.setItem("hostdeck_local_backup_dir", picked);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleOpenLocalDir = async (dirPath: string) => {
    try {
      await api.backupOpenLocalDir(dirPath);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleCreateJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server) return;
    setBusyId("create");
    try {
      const trimmedLocal = localDir.trim();
      if (trimmedLocal) {
        localStorage.setItem("hostdeck_local_backup_dir", trimmedLocal);
      }
      await api.backupUpsertJob({
        serverId: server.id,
        name: name.trim(),
        kind,
        sourceTarget: sourceTarget.trim(),
        dockerContainer: dockerContainer.trim(),
        dbUser: dbUser.trim(),
        destDir: destDir.trim(),
        localDir: trimmedLocal,
        rcloneRemote: "",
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
          run.localPath
            ? `${job.name}: ${formatBytes(run.sizeBytes)} · ${lang === "vi" ? "Đã lưu về máy" : "Saved locally"}`
            : `${job.name}: ${formatBytes(run.sizeBytes)} (${run.durationMs}ms)`
        );
      } else {
        setExpandedLogId(run.id);
        pushToast("error", `${job.name}: ${lang === "vi" ? "Thất bại (xem log bên dưới)" : "Failed"}`);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handlePullRunToLocal = async (run: BackupRunRecord) => {
    if (!server?.connected) return;
    const targetDir = localDir.trim();
    if (!targetDir) {
      await handlePickLocalDir();
      return;
    }
    setBusyId(`pull:${run.id}`);
    try {
      const saved = await api.backupPullRunToLocal(run.id, targetDir);
      pushToast("success", `${lang === "vi" ? "Đã tải về máy" : "Saved to PC"}: ${saved}`);
      await loadAll();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadRunAs = async (run: BackupRunRecord) => {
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

  const handleRestoreFromLocal = async (job: BackupJob) => {
    if (!server?.connected) {
      pushToast("warning", lang === "vi" ? "Kết nối VPS trước." : "Connect VPS first.");
      return;
    }
    try {
      const picked = await openFileDialog({
        multiple: false,
        defaultPath: job.localDir || localDir || undefined,
        filters: [{ name: "Backup Archives", extensions: ["gz", "tgz", "zip"] }],
      });
      if (typeof picked !== "string" || !picked) return;
      const ok = await askConfirm({
        title: lang === "vi" ? `Khôi phục "${job.name}" từ máy?` : `Restore "${job.name}" from PC?`,
        message:
          lang === "vi"
            ? `Sẽ tải ${picked} lên VPS và ghi đè dữ liệu ${job.sourceTarget}.`
            : `Uploads ${picked} to VPS and overwrites ${job.sourceTarget}.`,
        confirmLabel: lang === "vi" ? "Khôi phục" : "Restore",
        danger: true,
      });
      if (!ok) return;
      setBusyId(`locres:${job.id}`);
      const msg = await api.backupRestoreFromLocal(job.id, picked);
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
          <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setTab("jobs")}
              className={`h-7 cursor-pointer rounded-md px-3 transition-colors ${
                tab === "jobs" ? "seg-active" : "text-muted hover:text-foreground"
              }`}
            >
              {lang === "vi" ? "Tác vụ & Lịch sử" : "Jobs & History"}
            </button>
            <button
              type="button"
              onClick={() => setTab("local")}
              className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 transition-colors ${
                tab === "local" ? "seg-active" : "text-muted hover:text-foreground"
              }`}
            >
              <HardDrive className="size-3.5" />
              <span>
                {lang === "vi" ? "Trên máy" : "Local PC"} ({localFiles.length})
              </span>
            </button>
          </div>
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

      {tab === "local" ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface p-4">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <HardDrive className="size-4 shrink-0 text-primary" />
              <input
                value={localDir}
                onChange={(e) => {
                  setLocalDir(e.target.value);
                  localStorage.setItem("hostdeck_local_backup_dir", e.target.value);
                }}
                placeholder="D:\VPS-Backups"
                className="np-input h-8 min-w-0 flex-1 rounded-lg px-2.5 font-mono-code text-xs"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handlePickLocalDir()}
                className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
              >
                <FolderOpen className="size-3.5 text-muted" />
                <span>{lang === "vi" ? "Chọn thư mục" : "Browse"}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleOpenLocalDir(localDir)}
                className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
              >
                <span>{lang === "vi" ? "Mở Explorer" : "Open Folder"}</span>
              </button>
              <button
                type="button"
                onClick={() => void refreshLocalFiles(localDir)}
                className="np-btn inline-flex size-8 cursor-pointer items-center justify-center rounded-lg"
                title={lang === "vi" ? "Quét lại" : "Refresh"}
              >
                <RefreshCw className={`size-3.5 ${loadingLocal ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-border bg-surface">
            <div className="flex items-center justify-between border-b border-border px-4 py-2.5 text-xs font-semibold text-foreground">
              <span className="flex items-center gap-2">
                <FileArchive className="size-3.5 text-primary" />
                {lang === "vi" ? "Bản sao lưu đã tải về máy" : "Backups Stored Locally"} ({localFiles.length})
              </span>
            </div>
            <table className="w-full text-xs">
              <thead className="border-b border-border text-[11px] text-muted">
                <tr>
                  <th className="py-2 pl-4 text-left font-medium">{lang === "vi" ? "Tệp sao lưu" : "Archive"}</th>
                  <th className="py-2 text-left font-medium">{lang === "vi" ? "Thư mục VPS" : "Server"}</th>
                  <th className="py-2 text-left font-medium">{lang === "vi" ? "Thời gian" : "Modified"}</th>
                  <th className="py-2 text-right font-medium">{lang === "vi" ? "Kích thước" : "Size"}</th>
                  <th className="py-2 pr-4 text-right font-medium"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {localFiles.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-muted">
                      {lang === "vi"
                        ? "Chưa có tệp sao lưu nào trong thư mục này. Tạo tác vụ và bấm Chạy ngay để tự động tải về máy."
                        : "No local backup archives in this folder yet. Run a backup job to download automatically."}
                    </td>
                  </tr>
                ) : (
                  localFiles.map((f) => (
                    <tr key={f.path} className="hover:bg-item-hover">
                      <td className="py-2.5 pl-4">
                        <div className="font-mono-code font-medium text-foreground">{f.name}</div>
                        <div className="max-w-md truncate font-mono-code text-[10px] text-muted">
                          {f.path}
                        </div>
                      </td>
                      <td className="py-2.5">
                        {f.serverFolder ? (
                          <StatusBadge tone="neutral">{f.serverFolder}</StatusBadge>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                      <td className="py-2.5 font-mono-code text-[11px] text-muted">
                        {formatDateTime(f.modifiedAt)}
                      </td>
                      <td className="py-2.5 text-right font-mono-code text-primary">
                        {formatBytes(f.sizeBytes)}
                      </td>
                      <td className="py-2.5 pr-4 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            const parentDir = f.path.replace(/[\\/][^\\/]+$/, "");
                            void handleOpenLocalDir(parentDir || localDir);
                          }}
                          className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-[11px]"
                        >
                          <FolderOpen className="size-3 text-muted" />
                          <span>{lang === "vi" ? "Mở thư mục" : "Reveal"}</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <>
          {/* Create Backup Job Form */}
          <form onSubmit={handleCreateJob} className="space-y-3 rounded-xl border border-border bg-surface p-4">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Plus className="size-3.5 text-muted" />
              <span>{lang === "vi" ? "Tạo tác vụ sao lưu về máy" : "New Local Backup Job"}</span>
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
                      setSourceTarget("/var/www/app");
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
                    ? lang === "vi"
                      ? "Đường dẫn trên VPS *"
                      : "VPS Path *"
                    : lang === "vi"
                    ? "Tên DB *"
                    : "DB Name *"}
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
              <div className="sm:col-span-3">
                <label className="mb-1 block text-[11px] text-muted">
                  {lang === "vi" ? "Thư mục tạm trên VPS" : "VPS Dest Dir"}
                </label>
                <input
                  value={destDir}
                  onChange={(e) => setDestDir(e.target.value)}
                  className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
                />
              </div>
              <div className="sm:col-span-5">
                <label className="mb-1 flex items-center gap-1 text-[11px] text-muted">
                  <HardDrive className="size-3" />
                  <span>{lang === "vi" ? "Tự động tải về máy (thư mục Local)" : "Auto-save to Local PC Folder"}</span>
                </label>
                <div className="flex gap-1.5">
                  <input
                    value={localDir}
                    onChange={(e) => setLocalDir(e.target.value)}
                    placeholder="D:\VPS-Backups"
                    className="np-input h-9 min-w-0 flex-1 rounded-lg px-2.5 font-mono-code text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => void handlePickLocalDir()}
                    className="np-btn inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs"
                    title={lang === "vi" ? "Chọn thư mục trên máy" : "Choose folder"}
                  >
                    <FolderOpen className="size-3.5 text-muted" />
                    <span>{lang === "vi" ? "Chọn" : "Pick"}</span>
                  </button>
                </div>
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
                        VPS: {job.destDir} · {lang === "vi" ? "giữ" : "keep"} {job.keepLast}
                      </div>
                      {job.localDir && (
                        <div className="flex items-center gap-1 truncate text-success">
                          <HardDrive className="size-3 shrink-0" />
                          <span className="truncate">{job.localDir}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
                    <div className="flex items-center gap-1.5">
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
                        <span>{lang === "vi" ? "Sao lưu ngay" : "Run Now"}</span>
                      </button>

                      <button
                        type="button"
                        disabled={busyId === `locres:${job.id}` || !server.connected}
                        onClick={() => void handleRestoreFromLocal(job)}
                        className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-[11px] disabled:opacity-40"
                        title={lang === "vi" ? "Chọn tệp backup trên máy để đẩy lên và khôi phục vào VPS" : "Restore from a local backup archive on this PC"}
                      >
                        {busyId === `locres:${job.id}` ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <Upload className="size-3 text-muted" />
                        )}
                        <span>{lang === "vi" ? "Khôi phục từ máy" : "Restore Local"}</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      {job.localDir && (
                        <button
                          type="button"
                          onClick={() => void handleOpenLocalDir(job.localDir)}
                          className="cursor-pointer rounded-md p-1.5 text-muted hover:bg-item-hover hover:text-foreground"
                          title={lang === "vi" ? "Mở thư mục lưu trên máy" : "Open local folder"}
                        >
                          <FolderOpen className="size-3.5" />
                        </button>
                      )}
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
                    <React.Fragment key={run.id}>
                      <tr className="hover:bg-item-hover">
                        <td className="whitespace-nowrap py-2.5 pl-4 font-mono-code text-[11px] text-muted">
                          {formatDateTime(run.createdAt)}
                        </td>
                        <td className="max-w-md py-2.5">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-foreground">{run.jobName}</span>
                            {run.localPath && (
                              <button
                                type="button"
                                onClick={() => {
                                  const parent = run.localPath.replace(/[\\/][^\\/]+$/, "");
                                  void handleOpenLocalDir(parent || localDir);
                                }}
                                title={run.localPath}
                                className="inline-flex cursor-pointer items-center gap-1 rounded bg-success-bg px-1.5 py-0.5 text-[10px] font-medium text-success hover:underline"
                              >
                                <HardDrive className="size-2.5" />
                                <span>{lang === "vi" ? "Đã lưu trên máy" : "On PC"}</span>
                              </button>
                            )}
                          </div>
                          <div className="truncate font-mono-code text-[10px] text-muted">
                            {run.localPath || run.archivePath}
                          </div>
                        </td>
                        <td className="py-2.5">
                          <button
                            type="button"
                            onClick={() => setExpandedLogId((id) => (id === run.id ? null : run.id))}
                            className="inline-flex cursor-pointer items-center gap-1 text-[11px] hover:underline"
                            title={lang === "vi" ? "Xem log" : "Toggle log"}
                          >
                            {run.status === "ok" ? (
                              <span className="inline-flex items-center gap-1 text-success">
                                <CheckCircle2 className="size-3.5" /> OK ({run.durationMs}ms)
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-danger">
                                <XCircle className="size-3.5" /> {lang === "vi" ? "Lỗi (xem log)" : "Failed (log)"}
                              </span>
                            )}
                          </button>
                        </td>
                        <td className="py-2.5 text-right font-mono-code text-primary">
                          {formatBytes(run.sizeBytes)}
                        </td>
                        <td className="whitespace-nowrap py-2.5 pr-4 text-right">
                          {run.status === "ok" && (
                            <div className="inline-flex items-center gap-1.5">
                              {!run.localPath && (
                                <button
                                  type="button"
                                  disabled={!server.connected || busyId === `pull:${run.id}`}
                                  onClick={() => void handlePullRunToLocal(run)}
                                  className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] disabled:opacity-40"
                                  title={lang === "vi" ? "Lưu bản sao lưu này vào thư mục Local trên máy" : "Save to local backup folder"}
                                >
                                  {busyId === `pull:${run.id}` ? (
                                    <Loader2 className="size-3 animate-spin" />
                                  ) : (
                                    <HardDrive className="size-3 text-primary" />
                                  )}
                                  <span>{lang === "vi" ? "Lưu về máy" : "Save Local"}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={!server.connected}
                                onClick={() => void handleDownloadRunAs(run)}
                                className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] disabled:opacity-40"
                              >
                                <Download className="size-3" /> {lang === "vi" ? "Tải khác..." : "Save As"}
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
                      {expandedLogId === run.id && (
                        <tr>
                          <td colSpan={5} className="bg-background px-4 py-2.5">
                            <pre className="term-panel max-h-40 overflow-auto whitespace-pre-wrap rounded-lg p-3 font-mono-code text-[11px] text-[#e6edf3]">
                              {run.outputLog || "(no output)"}
                            </pre>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
