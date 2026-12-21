import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  FileText,
  GitBranch,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  XCircle,
} from "lucide-react";
import { api } from "../../lib/api";
import { extractErrorMessage, formatDateTime } from "../../lib/format";
import type {
  DeployProjectRecord,
  DeployRunResult,
  GitRepoStatus,
  UptimeMonitorRecord,
} from "../../lib/types";
import { useAppStore } from "../../stores/appStore";
import { StatusBadge } from "../ui/Primitives";

export const DeployUptimeView: React.FC = () => {
  const { servers, selectedServerId, lang, safeMode, pushToast, askConfirm } = useAppStore();
  const server = servers.find((s) => s.id === selectedServerId) ?? null;

  const [tab, setTab] = useState<"deploy" | "uptime" | "notes">("deploy");

  // Git Deploy state
  const [projects, setProjects] = useState<DeployProjectRecord[]>([]);
  const [repoStatuses, setRepoStatuses] = useState<Record<string, GitRepoStatus>>({});
  const [pName, setPName] = useState("");
  const [pDir, setPDir] = useState("/var/www/app");
  const [pBranch, setPBranch] = useState("main");
  const [pBuildCmd, setPBuildCmd] = useState("npm ci && npm run build && pm2 reload all");
  const [deployingId, setDeployingId] = useState<string | null>(null);
  const [deployOut, setDeployOut] = useState<{ title: string; res: DeployRunResult } | null>(null);

  // Uptime state
  const [monitors, setMonitors] = useState<UptimeMonitorRecord[]>([]);
  const [mName, setMName] = useState("");
  const [mUrl, setMUrl] = useState("https://");
  const [mStatus, setMStatus] = useState("200");
  const [checkingId, setCheckingId] = useState<string | null>(null);

  // Encrypted VPS Notes state
  const [noteText, setNoteText] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  const loadProjects = useCallback(async () => {
    try {
      const list = await api.deployListProjects(server?.id ?? null);
      setProjects(list);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  }, [server?.id, pushToast]);

  const loadMonitors = useCallback(async () => {
    try {
      const list = await api.uptimeListMonitors();
      setMonitors(list);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  }, [pushToast]);

  const loadNote = useCallback(async () => {
    if (!server) {
      setNoteText("");
      return;
    }
    try {
      const text = await api.serverNoteGet(server.id);
      setNoteText(text);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  }, [server, pushToast]);

  useEffect(() => {
    void loadProjects();
    void loadMonitors();
    void loadNote();
  }, [loadProjects, loadMonitors, loadNote]);

  const handleAddProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server) {
      pushToast("warning", lang === "vi" ? "Chọn một VPS bên trái trước." : "Select a server first.");
      return;
    }
    try {
      await api.deployUpsertProject({
        serverId: server.id,
        name: pName.trim(),
        repoDir: pDir.trim(),
        branch: pBranch.trim() || "main",
        buildCmd: pBuildCmd.trim(),
      });
      setPName("");
      await loadProjects();
      pushToast("success", lang === "vi" ? "Đã lưu dự án deploy." : "Deploy project saved.");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleInspectRepo = async (proj: DeployProjectRecord) => {
    try {
      const st = await api.deployInspectRepo(proj.serverId, proj.repoDir);
      setRepoStatuses((prev) => ({ ...prev, [proj.id]: st }));
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleRunDeploy = async (proj: DeployProjectRecord) => {
    if (safeMode) {
      pushToast(
        "warning",
        lang === "vi" ? "Safe Mode đang chặn Deploy." : "Safe Mode blocked deployment."
      );
      return;
    }
    const ok = await askConfirm({
      title: lang === "vi" ? `Deploy "${proj.name}" (${proj.branch})?` : `Deploy "${proj.name}" (${proj.branch})?`,
      message: `${proj.repoDir}\n${proj.buildCmd || "git pull"}`,
      confirmLabel: "Deploy",
    });
    if (!ok) return;
    setDeployingId(proj.id);
    try {
      const res = await api.deployRunProject(
        proj.id,
        proj.serverId,
        proj.repoDir,
        proj.branch,
        proj.buildCmd
      );
      setDeployOut({ title: `${proj.name} (${proj.branch})`, res });
      await loadProjects();
      pushToast(
        res.ok ? "success" : "error",
        res.ok
          ? `Deploy OK (${res.commitHash || "done"} · ${(res.durationMs / 1000).toFixed(1)}s)`
          : `Deploy failed (exit ${res.exitCode})`
      );
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setDeployingId(null);
    }
  };

  const handleDeleteProject = async (proj: DeployProjectRecord) => {
    const ok = await askConfirm({
      title: lang === "vi" ? `Xóa dự án "${proj.name}"?` : `Delete project "${proj.name}"?`,
      confirmLabel: lang === "vi" ? "Xóa" : "Delete",
      danger: true,
    });
    if (!ok) return;
    await api.deployDeleteProject(proj.id);
    await loadProjects();
  };

  const handleAddMonitor = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.uptimeUpsertMonitor({
        name: mName.trim(),
        url: mUrl.trim(),
        expectedStatus: Number(mStatus) || 200,
        intervalSecs: 60,
        enabled: true,
      });
      setMName("");
      setMUrl("https://");
      await loadMonitors();
      pushToast("success", lang === "vi" ? "Đã thêm mục theo dõi." : "Monitor added.");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleCheckMonitor = async (m: UptimeMonitorRecord) => {
    setCheckingId(m.id);
    try {
      await api.uptimeCheckNow(m.id, m.url, m.expectedStatus);
      await loadMonitors();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setCheckingId(null);
    }
  };

  const handleCheckAllMonitors = async () => {
    setCheckingId("__all__");
    try {
      for (const m of monitors) {
        await api.uptimeCheckNow(m.id, m.url, m.expectedStatus);
      }
      await loadMonitors();
    } finally {
      setCheckingId(null);
    }
  };

  const handleDeleteMonitor = async (m: UptimeMonitorRecord) => {
    const ok = await askConfirm({
      title: lang === "vi" ? `Xóa theo dõi "${m.name}"?` : `Delete monitor "${m.name}"?`,
      confirmLabel: lang === "vi" ? "Xóa" : "Delete",
      danger: true,
    });
    if (!ok) return;
    await api.uptimeDeleteMonitor(m.id);
    await loadMonitors();
  };

  const handleSaveNote = async () => {
    if (!server) return;
    setSavingNote(true);
    try {
      await api.serverNoteSave(server.id, noteText);
      pushToast("success", lang === "vi" ? "Đã lưu ghi chú mã hóa." : "Encrypted note saved.");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setSavingNote(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface/60 px-5 py-3">
        <div className="flex items-center gap-2">
          <GitBranch className="size-4 text-primary" />
          <h1 className="text-sm font-semibold text-foreground">Deploy &amp; Uptime</h1>
          {server && <span className="text-xs text-muted">{server.name}</span>}
        </div>

        <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
          {[
            { id: "deploy" as const, label: "Git Deploy", icon: GitBranch },
            { id: "uptime" as const, label: "Uptime HTTP", icon: Activity },
            { id: "notes" as const, label: lang === "vi" ? "Ghi chú VPS" : "Runbook Notes", icon: FileText },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 font-medium transition ${
                  tab === item.id ? "seg-active" : "text-muted hover:text-foreground"
                }`}
              >
                <Icon className="size-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4 lg:p-5">
        {tab === "deploy" && (
          <>
            <form
              onSubmit={(e) => void handleAddProject(e)}
              className="grid grid-cols-1 gap-2.5 rounded-xl border border-border bg-surface p-4 md:grid-cols-12"
            >
              <input
                required
                value={pName}
                onChange={(e) => setPName(e.target.value)}
                placeholder={lang === "vi" ? "Tên dự án (vd: Web App)" : "Project name"}
                className="np-input h-9 rounded-lg px-2.5 text-xs md:col-span-2"
              />
              <input
                required
                value={pDir}
                onChange={(e) => setPDir(e.target.value)}
                placeholder="/var/www/app"
                className="np-input h-9 rounded-lg px-2.5 font-mono-code text-xs md:col-span-3"
              />
              <input
                value={pBranch}
                onChange={(e) => setPBranch(e.target.value)}
                placeholder="main"
                className="np-input h-9 rounded-lg px-2.5 font-mono-code text-xs md:col-span-1"
              />
              <input
                value={pBuildCmd}
                onChange={(e) => setPBuildCmd(e.target.value)}
                placeholder="npm ci && npm run build && pm2 reload app"
                className="np-input h-9 rounded-lg px-2.5 font-mono-code text-xs md:col-span-4"
              />
              <button
                type="submit"
                className="np-btn-primary inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium md:col-span-2"
              >
                <Plus className="size-3.5" />
                <span>{lang === "vi" ? "Lưu dự án" : "Add Project"}</span>
              </button>
            </form>

            <div className="space-y-2.5">
              {projects.length === 0 ? (
                <div className="rounded-xl border border-border bg-surface py-10 text-center text-xs text-muted">
                  {lang === "vi" ? "Chưa có dự án Git Deploy nào." : "No deploy projects yet."}
                </div>
              ) : (
                projects.map((proj) => {
                  const st = repoStatuses[proj.id];
                  const srv = servers.find((s) => s.id === proj.serverId);
                  return (
                    <div
                      key={proj.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-4"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">{proj.name}</span>
                          <StatusBadge tone="primary">{proj.branch}</StatusBadge>
                          {proj.lastCommit && (
                            <span className="rounded bg-background px-1.5 py-0.5 font-mono-code text-[11px] text-muted">
                              {proj.lastCommit}
                            </span>
                          )}
                          {proj.lastStatus && (
                            <StatusBadge tone={proj.lastStatus === "ok" ? "success" : "error"}>
                              {proj.lastStatus}
                            </StatusBadge>
                          )}
                        </div>
                        <div className="font-mono-code text-[11px] text-muted">
                          {proj.repoDir}
                          {proj.buildCmd ? ` · ${proj.buildCmd}` : ""}
                        </div>
                        {st && (
                          <div className="text-[11px] text-foreground">
                            <span className="font-mono-code text-primary">{st.commitHash}</span> ·{" "}
                            {st.commitMessage} ({st.commitDate})
                            {st.dirtyFiles > 0 && (
                              <span className="ml-2 text-warning">· {st.dirtyFiles} uncommitted</span>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!srv?.connected}
                          onClick={() => void handleInspectRepo(proj)}
                          className="np-btn inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs disabled:opacity-40"
                        >
                          <RefreshCw className="size-3" />
                          <span>Git Status</span>
                        </button>
                        <button
                          type="button"
                          disabled={!srv?.connected || deployingId !== null}
                          onClick={() => void handleRunDeploy(proj)}
                          className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-40"
                        >
                          {deployingId === proj.id ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Play className="size-3.5" />
                          )}
                          <span>Deploy</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteProject(proj)}
                          className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-danger-bg hover:text-danger"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {deployOut && (
              <div className="overflow-hidden rounded-xl border border-border bg-surface">
                <div className="flex items-center justify-between border-b border-border px-4 py-2.5 text-xs">
                  <div className="flex items-center gap-2 font-medium text-foreground">
                    {deployOut.res.ok ? (
                      <CheckCircle2 className="size-3.5 text-success" />
                    ) : (
                      <XCircle className="size-3.5 text-danger" />
                    )}
                    <span>{deployOut.title}</span>
                  </div>
                  <span className="font-mono-code text-[11px] text-muted">
                    exit {deployOut.res.exitCode} · {(deployOut.res.durationMs / 1000).toFixed(1)}s
                  </span>
                </div>
                <pre className="term-panel max-h-72 overflow-auto p-3.5 font-mono-code text-[11px] leading-relaxed whitespace-pre-wrap text-[#e6edf3]">
                  {deployOut.res.output}
                </pre>
              </div>
            )}
          </>
        )}

        {tab === "uptime" && (
          <>
            <form
              onSubmit={(e) => void handleAddMonitor(e)}
              className="grid grid-cols-1 gap-2.5 rounded-xl border border-border bg-surface p-4 md:grid-cols-12"
            >
              <input
                required
                value={mName}
                onChange={(e) => setMName(e.target.value)}
                placeholder={lang === "vi" ? "Tên website / API" : "Site / API name"}
                className="np-input h-9 rounded-lg px-2.5 text-xs md:col-span-3"
              />
              <input
                required
                value={mUrl}
                onChange={(e) => setMUrl(e.target.value)}
                placeholder="https://api.example.com/health"
                className="np-input h-9 rounded-lg px-2.5 font-mono-code text-xs md:col-span-5"
              />
              <input
                type="number"
                value={mStatus}
                onChange={(e) => setMStatus(e.target.value)}
                placeholder="200"
                className="np-input h-9 rounded-lg px-2.5 font-mono-code text-xs md:col-span-1"
              />
              <button
                type="submit"
                className="np-btn-primary inline-flex h-9 cursor-pointer items-center justify-center gap-1 rounded-lg px-3 text-xs font-medium md:col-span-1"
              >
                <Plus className="size-3.5" />
                <span>{lang === "vi" ? "Thêm" : "Add"}</span>
              </button>
              <button
                type="button"
                disabled={monitors.length === 0 || checkingId !== null}
                onClick={() => void handleCheckAllMonitors()}
                className="np-btn inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-40 md:col-span-2"
              >
                <RefreshCw className={`size-3.5 ${checkingId === "__all__" ? "animate-spin" : ""}`} />
                <span>{lang === "vi" ? "Kiểm tra hết" : "Check all"}</span>
              </button>
            </form>

            <div className="overflow-x-auto rounded-xl border border-border bg-surface">
              <table className="w-full text-xs">
                <thead className="border-b border-border text-[11px] text-muted">
                  <tr>
                    <th className="py-2.5 pl-4 text-left font-medium">{lang === "vi" ? "Tên" : "Name"}</th>
                    <th className="py-2.5 text-left font-medium">URL</th>
                    <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Trạng thái" : "Status"}</th>
                    <th className="py-2.5 text-right font-medium">Latency</th>
                    <th className="py-2.5 text-right font-medium">{lang === "vi" ? "Lần cuối" : "Last check"}</th>
                    <th className="py-2.5 pr-4 text-right font-medium">{lang === "vi" ? "Thao tác" : "Actions"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {monitors.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-muted">
                        {lang === "vi" ? "Chưa có URL theo dõi nào." : "No HTTP monitors yet."}
                      </td>
                    </tr>
                  ) : (
                    monitors.map((m) => (
                      <tr key={m.id} className="hover:bg-item-hover">
                        <td className="py-2.5 pl-4 font-medium text-foreground">{m.name}</td>
                        <td className="max-w-xs truncate py-2.5 font-mono-code text-muted">{m.url}</td>
                        <td className="py-2.5">
                          {m.lastOk === null ? (
                            <StatusBadge tone="neutral">—</StatusBadge>
                          ) : m.lastOk ? (
                            <StatusBadge tone="success">HTTP {m.lastStatus}</StatusBadge>
                          ) : (
                            <StatusBadge tone="error">
                              {m.lastStatus ? `HTTP ${m.lastStatus}` : "DOWN"}
                            </StatusBadge>
                          )}
                        </td>
                        <td className="py-2.5 text-right font-mono-code tabular-nums text-foreground">
                          {m.lastLatencyMs !== null ? `${m.lastLatencyMs} ms` : "—"}
                        </td>
                        <td className="py-2.5 text-right font-mono-code text-[11px] text-muted">
                          {m.lastCheckedAt ? formatDateTime(m.lastCheckedAt) : "—"}
                        </td>
                        <td className="py-2.5 pr-4 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={checkingId !== null}
                              onClick={() => void handleCheckMonitor(m)}
                              className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px]"
                            >
                              <RefreshCw className={`size-3 ${checkingId === m.id ? "animate-spin" : ""}`} />
                              <span>Ping</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteMonitor(m)}
                              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-danger-bg hover:text-danger"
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
          </>
        )}

        {tab === "notes" && (
          <div className="space-y-3 rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-foreground">
                {server
                  ? lang === "vi"
                    ? `Ghi chú & Runbook · ${server.name} (mã hóa AES-256)`
                    : `Encrypted Runbook · ${server.name}`
                  : lang === "vi"
                    ? "Chọn một VPS bên trái để viết ghi chú."
                    : "Select a server on the left."}
              </div>
              <button
                type="button"
                disabled={!server || savingNote}
                onClick={() => void handleSaveNote()}
                className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-40"
              >
                {savingNote ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
                <span>{lang === "vi" ? "Lưu ghi chú" : "Save"}</span>
              </button>
            </div>
            <textarea
              rows={16}
              disabled={!server}
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  void handleSaveNote();
                }
              }}
              placeholder={
                lang === "vi"
                  ? "# Ghi chú cấu trúc thư mục, DB, lệnh restart nhanh...\n- Code: /var/www/app\n- DB: MySQL 127.0.0.1:3306\n- Restart: pm2 reload app"
                  : "# Server architecture, paths, DB credentials, restart steps..."
              }
              className="np-input w-full rounded-lg p-3 font-mono-code text-xs leading-relaxed"
            />
          </div>
        )}
      </div>
    </div>
  );
};
