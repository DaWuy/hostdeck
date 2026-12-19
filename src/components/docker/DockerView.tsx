import React, { useCallback, useEffect, useState } from "react";
import {
  Play,
  Square,
  RotateCcw,
  Trash2,
  Terminal,
  RefreshCw,
  Plus,
  Search,
  Download,
  Eraser,
  Plug,
  Loader2,
  X,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type { DockerContainer, DockerOverview } from "../../lib/types";

const COMPOSE_TEMPLATES = [
  {
    name: "postgres",
    label: "PostgreSQL 16",
    yaml: `services:\n  postgres:\n    image: postgres:16-alpine\n    restart: unless-stopped\n    ports:\n      - "127.0.0.1:5432:5432"\n    environment:\n      POSTGRES_PASSWORD: changeme\n      POSTGRES_DB: app\n    volumes:\n      - pgdata:/var/lib/postgresql/data\nvolumes:\n  pgdata:\n`,
  },
  {
    name: "redis",
    label: "Redis 7",
    yaml: `services:\n  redis:\n    image: redis:7-alpine\n    restart: unless-stopped\n    ports:\n      - "127.0.0.1:6379:6379"\n    command: redis-server --appendonly yes\n`,
  },
  {
    name: "uptime-kuma",
    label: "Uptime Kuma",
    yaml: `services:\n  uptime-kuma:\n    image: louislam/uptime-kuma:1\n    restart: unless-stopped\n    ports:\n      - "3001:3001"\n    volumes:\n      - uptime-kuma:/app/data\nvolumes:\n  uptime-kuma:\n`,
  },
  {
    name: "n8n",
    label: "n8n Workflow",
    yaml: `services:\n  n8n:\n    image: docker.n8n.io/n8nio/n8n:latest\n    restart: unless-stopped\n    ports:\n      - "5678:5678"\n    volumes:\n      - n8n_data:/home/node/.n8n\nvolumes:\n  n8n_data:\n`,
  },
];

export const DockerView: React.FC = () => {
  const {
    servers,
    selectedServerId,
    setDockerCount,
    addTerminalTab,
    setActiveSection,
    setHostKeyPrompt,
    refreshServers,
    pushToast,
  } = useAppStore();
  const { t, lang } = useT();
  const server = servers.find((s) => s.id === selectedServerId) ?? null;

  const [tab, setTab] = useState<"containers" | "images" | "volumes" | "networks" | "compose">(
    "containers"
  );
  const [overview, setOverview] = useState<DockerOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [filter, setFilter] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  // Selected container + bottom docked panel matching Screenshot 4
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [bottomTab, setBottomTab] = useState<"logs" | "exec" | "inspect" | "env" | "stats">("logs");
  const [followLogs, setFollowLogs] = useState(false);
  const [logFilter, setLogFilter] = useState("");
  const [logsText, setLogsText] = useState("");
  const [inspectText, setInspectText] = useState("");
  const [execCmd, setExecCmd] = useState("ls -la");
  const [execOutput, setExecOutput] = useState("");
  const [execBusy, setExecBusy] = useState(false);

  // Pull image input
  const [pullImageName, setPullImageName] = useState("");
  const [pulling, setPulling] = useState(false);

  // Deploy Compose Modal
  const [deployOpen, setDeployOpen] = useState(false);
  const [stackName, setStackName] = useState("my-stack");
  const [stackDir, setStackDir] = useState("/opt/stacks/my-stack");
  const [composeYaml, setComposeYaml] = useState(COMPOSE_TEMPLATES[0].yaml);
  const [envContent, setEnvContent] = useState("");
  const [deploying, setDeploying] = useState(false);

  const loadOverview = useCallback(async () => {
    if (!server?.connected) return;
    setLoading(true);
    try {
      const ov = await api.dockerOverview(server.id);
      setOverview(ov);
      setDockerCount(server.id, ov.containers.length);
      setSelectedId((prev) =>
        prev && ov.containers.some((c) => c.id === prev)
          ? prev
          : ov.containers[0]?.id ?? null
      );
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [server, setDockerCount, pushToast]);

  useEffect(() => {
    if (server?.connected) {
      void loadOverview();
    } else {
      setOverview(null);
    }
  }, [server?.id, server?.connected, loadOverview]);

  const selectedContainer: DockerContainer | null =
    overview?.containers.find((c) => c.id === selectedId) ?? null;

  const loadLogs = useCallback(async () => {
    if (!server?.connected || !selectedContainer) return;
    try {
      const txt = await api.dockerContainerLogs(server.id, selectedContainer.id, 120);
      setLogsText(txt || "(no log output)");
    } catch (err) {
      setLogsText(`Error loading logs: ${extractErrorMessage(err)}`);
    }
  }, [server, selectedContainer]);

  useEffect(() => {
    if (!selectedContainer || !server?.connected) return;
    if (bottomTab === "logs") {
      void loadLogs();
    } else if (bottomTab === "inspect") {
      void api
        .execQuickCommand(server.id, `docker inspect ${selectedContainer.id}`)
        .then((r) => setInspectText(r.stdout || r.stderr))
        .catch((e) => setInspectText(extractErrorMessage(e)));
    } else if (bottomTab === "env") {
      void api
        .execQuickCommand(
          server.id,
          `docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' ${selectedContainer.id}`
        )
        .then((r) => setInspectText(r.stdout || "(no environment variables)"))
        .catch((e) => setInspectText(extractErrorMessage(e)));
    }
  }, [selectedContainer?.id, bottomTab, server?.connected, loadLogs]);

  useEffect(() => {
    if (!followLogs || bottomTab !== "logs" || !selectedContainer || !server?.connected) return;
    const id = window.setInterval(() => {
      void loadLogs();
    }, 2500);
    return () => window.clearInterval(id);
  }, [followLogs, bottomTab, selectedContainer?.id, server?.connected, loadLogs]);

  const handleContainerAction = async (
    c: DockerContainer,
    action: "start" | "stop" | "restart" | "remove"
  ) => {
    if (!server) return;
    if (
      action === "remove" &&
      !(await useAppStore.getState().askConfirm({
        title: `Xóa container "${c.name}"?`,
        confirmLabel: "Xóa",
        danger: true,
      }))
    ) return;
    setBusyId(c.id);
    try {
      await api.dockerContainerAction(server.id, c.id, action);
      await loadOverview();
      pushToast("success", `${c.name}: ${action} completed.`);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenContainerShell = async (c: DockerContainer) => {
    if (!server) return;
    try {
      const sessionId = await api.terminalOpen(server.id, 120, 34);
      addTerminalTab({
        sessionId,
        serverId: server.id,
        title: `docker:${c.name}`,
        closed: false,
      });
      setActiveSection("terminal");
      setTimeout(() => {
        void api.terminalWrite(
          sessionId,
          `docker exec -it ${c.name} /bin/sh -c "command -v bash >/dev/null && exec bash || exec sh"\n`
        );
      }, 350);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handlePrune = async () => {
    if (!server) return;
    if (
      !(await useAppStore.getState().askConfirm({
        title: "Dọn rác Docker?",
        message: "Xóa các container đã dừng, network và image không dùng.",
        confirmLabel: "Dọn rác",
        danger: true,
      }))
    ) return;
    setBusyId("prune");
    try {
      await api.dockerPruneSystem(server.id);
      await loadOverview();
      pushToast("success", "Docker system prune completed.");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeployCompose = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server) return;
    setDeploying(true);
    try {
      const out = await api.dockerDeployCompose(server.id, {
        stackName: stackName.trim(),
        stackDir: stackDir.trim(),
        composeYaml,
        envContent,
        pullFirst: true,
      });
      if (out.exitCode === 0) {
        setDeployOpen(false);
        await loadOverview();
        pushToast("success", `Deployed stack "${stackName}".`);
      } else {
        pushToast("error", out.stderr || out.stdout || "Compose deploy failed.");
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setDeploying(false);
    }
  };

  const handleRunExec = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server || !selectedContainer || !execCmd.trim()) return;
    setExecBusy(true);
    try {
      const res = await api.execQuickCommand(
        server.id,
        `docker exec ${selectedContainer.id} sh -c ${JSON.stringify(execCmd.trim())}`
      );
      setExecOutput([res.stdout, res.stderr].filter(Boolean).join("\n") || `(exit ${res.exitCode})`);
    } catch (err) {
      setExecOutput(extractErrorMessage(err));
    } finally {
      setExecBusy(false);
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
      <div className="h-full flex items-center justify-center text-xs text-muted">
        Select a server from the sidebar to manage Docker.
      </div>
    );
  }

  if (!server.connected) {
    return (
      <div className="h-full flex items-center justify-center p-6">
        <div className="bg-surface border border-border-strong rounded-lg p-6 text-center space-y-3 max-w-sm w-full">
          <div className="text-sm font-semibold text-foreground">{server.name} is offline</div>
          <button
            onClick={() => void handleConnect()}
            disabled={connecting}
            className="px-4 py-1.5 rounded-md text-xs font-medium np-btn-primary inline-flex items-center gap-1.5 cursor-pointer"
          >
            {connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plug className="w-3.5 h-3.5" />}
            Connect
          </button>
        </div>
      </div>
    );
  }

  const q = filter.trim().toLowerCase();
  const containers = (overview?.containers ?? []).filter(
    (c) =>
      !q ||
      c.name.toLowerCase().includes(q) ||
      c.image.toLowerCase().includes(q) ||
      c.ports.toLowerCase().includes(q)
  );

  const filteredLogs = logFilter.trim()
    ? logsText
        .split("\n")
        .filter((l) => l.toLowerCase().includes(logFilter.trim().toLowerCase()))
        .join("\n")
    : logsText;

  return (
    <div className="h-full flex flex-col p-4 gap-3.5 overflow-hidden">
      {/* Top Bar matching Screenshot 4 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="inline-flex items-center bg-surface border border-border-strong rounded-md p-0.5 gap-0.5">
          {(
            [
              ["containers", `${t("docker.containers")} (${overview?.containers.length ?? 0})`],
              ["images", `${t("docker.images")} (${overview?.images.length ?? 0})`],
              ["volumes", `${t("docker.volumes")} (${overview?.volumes.length ?? 0})`],
              ["networks", `${t("docker.networks")} (${overview?.networks.length ?? 0})`],
              ["compose", `${t("docker.compose")} (${overview?.stacks.length ?? 0})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`px-3 py-1 rounded text-xs font-medium transition cursor-pointer ${
                tab === id
                  ? "bg-secondary text-foreground"
                  : "text-muted hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t("docker.filter")}
              className="w-48 pl-8 pr-3 py-1.5 rounded-md np-input text-xs"
            />
          </div>
          <button
            onClick={() => void loadOverview()}
            disabled={loading}
            className="p-1.5 rounded-md np-btn cursor-pointer"
            title={t("common.refresh")}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
          <button
            onClick={() => void handlePrune()}
            disabled={busyId === "prune"}
            className="px-2.5 py-1.5 rounded-md text-xs font-medium np-btn flex items-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5 text-muted" />
            {t("docker.prune")}
          </button>
          <button
            onClick={() => setDeployOpen(true)}
            className="px-3 py-1.5 rounded-md text-xs font-medium np-btn-primary flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            {t("docker.deploy")}
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      {tab === "containers" && (
        <div className="flex-1 min-h-0 flex flex-col gap-3.5 overflow-hidden">
          {/* Containers Table */}
          <div className="flex-1 min-h-0 bg-surface border border-border-strong rounded-lg overflow-auto">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 bg-surface z-10">
                <tr className="border-b border-border text-[11px] text-muted">
                  <th className="py-2.5 pl-4 pr-3 font-medium">Name</th>
                  <th className="py-2.5 pr-3 font-medium">Image</th>
                  <th className="py-2.5 pr-3 font-medium">State</th>
                  <th className="py-2.5 pr-3 font-medium">Ports</th>
                  <th className="py-2.5 pr-3 font-medium">CPU</th>
                  <th className="py-2.5 pr-3 font-medium">Memory</th>
                  <th className="py-2.5 pr-3 font-medium">Uptime</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-xs">
                {containers.map((c) => {
                  const running = c.state === "running";
                  const selected = c.id === selectedId;
                  const busy = busyId === c.id;
                  return (
                    <tr
                      key={c.id}
                      onClick={() => setSelectedId(c.id)}
                      className={`cursor-pointer transition ${
                        selected
                          ? "bg-secondary border-l-2 border-l-blue-500"
                          : "hover:bg-surface-hover"
                      }`}
                    >
                      <td className="py-2.5 pl-4 pr-3 font-mono-code text-foreground whitespace-nowrap">
                        {c.name}
                      </td>
                      <td className="py-2.5 pr-3 font-mono-code text-muted whitespace-nowrap">
                        {c.image}
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 text-xs ${
                            running ? "text-success" : "text-muted"
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              running ? "bg-emerald-400" : "bg-[#60687d]"
                            }`}
                          />
                          {running ? "Running" : c.state}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 font-mono-code text-[11px] text-muted max-w-[160px] truncate">
                        {c.ports || "—"}
                      </td>
                      <td className="py-2.5 pr-3 font-mono-code text-foreground whitespace-nowrap">
                        {c.cpuPct || "0.0%"}
                      </td>
                      <td className="py-2.5 pr-3 font-mono-code text-foreground whitespace-nowrap">
                        {c.memUsage ? c.memUsage.split("/")[0].trim() : "0 MB"}
                      </td>
                      <td className="py-2.5 pr-3 text-muted whitespace-nowrap">
                        {c.status}
                      </td>
                      <td
                        className="py-2.5 pr-4 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1">
                          {running ? (
                            <button
                              onClick={() => void handleContainerAction(c, "stop")}
                              disabled={busy}
                              className="px-2 py-1 rounded text-[11px] np-btn inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Square className="w-2.5 h-2.5 text-danger fill-red-400" />
                              Stop
                            </button>
                          ) : (
                            <button
                              onClick={() => void handleContainerAction(c, "start")}
                              disabled={busy}
                              className="px-2 py-1 rounded text-[11px] np-btn inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Play className="w-2.5 h-2.5 text-success fill-emerald-400" />
                              Start
                            </button>
                          )}
                          <button
                            onClick={() => void handleContainerAction(c, "restart")}
                            disabled={busy}
                            className="px-2 py-1 rounded text-[11px] np-btn inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="w-2.5 h-2.5" />
                            Restart
                          </button>
                          <button
                            onClick={() => void handleOpenContainerShell(c)}
                            className="px-2 py-1 rounded text-[11px] np-btn inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Terminal className="w-2.5 h-2.5" />
                            Terminal
                          </button>
                          <button
                            onClick={() => void handleContainerAction(c, "remove")}
                            disabled={busy}
                            className="p-1.5 rounded text-muted hover:text-danger hover:bg-secondary cursor-pointer"
                            title="Remove container"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {containers.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-xs text-muted">
                      {loading
                        ? lang === "vi"
                          ? "Đang tải container..."
                          : "Loading containers..."
                        : lang === "vi"
                          ? "Chưa có container nào."
                          : "No containers found."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Bottom Docked Inspector Panel matching Screenshot 4 */}
          <div className="h-64 shrink-0 bg-surface border border-border-strong rounded-lg flex flex-col overflow-hidden">
            <div className="h-10 px-3.5 border-b border-border flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-5 h-full">
                {(["logs", "exec", "inspect", "env", "stats"] as const).map((bt) => (
                  <button
                    key={bt}
                    onClick={() => setBottomTab(bt)}
                    className={`h-full text-xs font-medium capitalize border-b-2 transition cursor-pointer ${
                      bottomTab === bt
                        ? "border-primary text-foreground"
                        : "border-transparent text-muted hover:text-foreground"
                    }`}
                  >
                    {bt}
                  </button>
                ))}
              </div>

              {bottomTab === "logs" && (
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-2 text-xs text-muted cursor-pointer">
                    <button
                      type="button"
                      onClick={() => setFollowLogs((f) => !f)}
                      className={`w-8 h-4 rounded-full p-0.5 transition cursor-pointer ${
                        followLogs ? "bg-primary" : "bg-secondary-hover"
                      }`}
                    >
                      <div
                        className={`w-3 h-3 rounded-full bg-white transition-transform ${
                          followLogs ? "translate-x-4" : "translate-x-0"
                        }`}
                      />
                    </button>
                    <span>{t("docker.follow")}</span>
                  </label>
                  <button
                    onClick={() => {
                      const blob = new Blob([filteredLogs], { type: "text/plain" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = `${selectedContainer?.name || "container"}.log`;
                      a.click();
                      URL.revokeObjectURL(url);
                    }}
                    className="px-2 py-1 rounded text-[11px] np-btn inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    {t("sftp.download")}
                  </button>
                  <button
                    onClick={() => setLogsText("")}
                    className="px-2 py-1 rounded text-[11px] np-btn inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Eraser className="w-3 h-3" />
                    {t("term.clear")}
                  </button>
                  <input
                    type="text"
                    value={logFilter}
                    onChange={(e) => setLogFilter(e.target.value)}
                    placeholder={t("docker.filterLogs")}
                    className="w-36 px-2.5 py-1 rounded np-input text-[11px]"
                  />
                </div>
              )}
            </div>

            <div className="flex-1 min-h-0 overflow-auto term-panel p-3">
              {!selectedContainer ? (
                <div className="text-xs text-[#8b949e]">
                  {lang === "vi" ? "Chọn một container để xem." : "Select a container to inspect."}
                </div>
              ) : bottomTab === "logs" ? (
                <pre className="text-[11px] leading-relaxed font-mono-code text-[#e6edf3] whitespace-pre-wrap">
                  {filteredLogs || "(trống)"}
                </pre>
              ) : bottomTab === "exec" ? (
                <div className="space-y-2.5">
                  <form onSubmit={(e) => void handleRunExec(e)} className="flex gap-2">
                    <input
                      type="text"
                      value={execCmd}
                      onChange={(e) => setExecCmd(e.target.value)}
                      placeholder={`Command inside ${selectedContainer.name}...`}
                      className="flex-1 px-2.5 py-1.5 rounded np-input font-mono-code text-xs"
                    />
                    <button
                      type="submit"
                      disabled={execBusy}
                      className="px-3 py-1.5 rounded text-xs font-medium np-btn-primary cursor-pointer"
                    >
                      {execBusy ? "Running..." : "Exec"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOpenContainerShell(selectedContainer)}
                      className="px-3 py-1.5 rounded text-xs np-btn cursor-pointer"
                    >
                      Open Interactive PTY
                    </button>
                  </form>
                  {execOutput && (
                    <pre className="text-[11px] font-mono-code text-[#e6edf3] whitespace-pre-wrap">
                      {execOutput}
                    </pre>
                  )}
                </div>
              ) : bottomTab === "stats" ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono-code">
                  <div className="p-3 rounded bg-surface border border-border-strong">
                    <div className="text-muted text-[11px]">Container</div>
                    <div className="text-foreground mt-1">{selectedContainer.name}</div>
                  </div>
                  <div className="p-3 rounded bg-surface border border-border-strong">
                    <div className="text-muted text-[11px]">CPU Usage</div>
                    <div className="text-foreground mt-1">{selectedContainer.cpuPct || "0.0%"}</div>
                  </div>
                  <div className="p-3 rounded bg-surface border border-border-strong">
                    <div className="text-muted text-[11px]">Memory</div>
                    <div className="text-foreground mt-1">{selectedContainer.memUsage || "0 MB"}</div>
                  </div>
                  <div className="p-3 rounded bg-surface border border-border-strong">
                    <div className="text-muted text-[11px]">Ports</div>
                    <div className="text-foreground mt-1 truncate">{selectedContainer.ports || "—"}</div>
                  </div>
                </div>
              ) : (
                <pre className="text-[11px] font-mono-code text-[#e6edf3] whitespace-pre-wrap">
                  {inspectText || (lang === "vi" ? "Đang tải..." : "Loading...")}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Images Tab */}
      {tab === "images" && (
        <div className="flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
          <div className="flex gap-2">
            <input
              type="text"
              value={pullImageName}
              onChange={(e) => setPullImageName(e.target.value)}
              placeholder="Image to pull (e.g. nginx:1.27-alpine)"
              className="w-80 px-3 py-1.5 rounded-md np-input text-xs font-mono-code"
            />
            <button
              onClick={async () => {
                if (!pullImageName.trim()) return;
                setPulling(true);
                try {
                  await api.dockerPullImage(server.id, pullImageName.trim());
                  setPullImageName("");
                  await loadOverview();
                  pushToast("success", "Image pulled.");
                } catch (err) {
                  pushToast("error", extractErrorMessage(err));
                } finally {
                  setPulling(false);
                }
              }}
              disabled={pulling}
              className="px-3 py-1.5 rounded-md text-xs font-medium np-btn-primary cursor-pointer"
            >
              {pulling ? "Pulling..." : "Pull Image"}
            </button>
          </div>

          <div className="flex-1 min-h-0 bg-surface border border-border-strong rounded-lg overflow-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border text-[11px] text-muted">
                  <th className="py-2.5 pl-4 font-medium">Repository</th>
                  <th className="py-2.5 font-medium">Tag</th>
                  <th className="py-2.5 font-medium">Image ID</th>
                  <th className="py-2.5 font-medium">Size</th>
                  <th className="py-2.5 font-medium">Created</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-xs font-mono-code">
                {(overview?.images ?? []).map((img) => (
                  <tr key={img.id} className="hover:bg-surface-hover">
                    <td className="py-2 pl-4 text-foreground">{img.repository}</td>
                    <td className="py-2 text-muted">{img.tag}</td>
                    <td className="py-2 text-muted">{img.id.slice(0, 12)}</td>
                    <td className="py-2 text-foreground">{img.size}</td>
                    <td className="py-2 text-muted">{img.createdSince}</td>
                    <td className="py-2 pr-4 text-right">
                      <button
                        onClick={async () => {
                          const ok = await useAppStore.getState().askConfirm({
                            title: `Xóa image ${img.repository}:${img.tag}?`,
                            confirmLabel: "Xóa",
                            danger: true,
                          });
                          if (!ok) return;
                          await api.dockerRemoveImage(server.id, img.id);
                          await loadOverview();
                        }}
                        className="p-1 text-muted hover:text-danger cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Volumes Tab */}
      {tab === "volumes" && (
        <div className="flex-1 min-h-0 bg-surface border border-border-strong rounded-lg overflow-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-border text-[11px] text-muted">
                <th className="py-2.5 pl-4 font-medium">Name</th>
                <th className="py-2.5 font-medium">Driver</th>
                <th className="py-2.5 pr-4 font-medium">Mountpoint</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-xs font-mono-code">
              {(overview?.volumes ?? []).map((v) => (
                <tr key={v.name} className="hover:bg-surface-hover">
                  <td className="py-2 pl-4 text-foreground">{v.name}</td>
                  <td className="py-2 text-muted">{v.driver}</td>
                  <td className="py-2 pr-4 text-muted">{v.mountpoint}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Networks Tab */}
      {tab === "networks" && (
        <div className="flex-1 min-h-0 bg-surface border border-border-strong rounded-lg overflow-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-border text-[11px] text-muted">
                <th className="py-2.5 pl-4 font-medium">Name</th>
                <th className="py-2.5 font-medium">Driver</th>
                <th className="py-2.5 font-medium">Scope</th>
                <th className="py-2.5 pr-4 font-medium">ID</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-xs font-mono-code">
              {(overview?.networks ?? []).map((n) => (
                <tr key={n.id} className="hover:bg-surface-hover">
                  <td className="py-2 pl-4 text-foreground">{n.name}</td>
                  <td className="py-2 text-muted">{n.driver}</td>
                  <td className="py-2 text-muted">{n.scope}</td>
                  <td className="py-2 pr-4 text-muted">{n.id.slice(0, 12)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Compose Stacks Tab */}
      {tab === "compose" && (
        <div className="flex-1 min-h-0 bg-surface border border-border-strong rounded-lg overflow-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-border text-[11px] text-muted">
                <th className="py-2.5 pl-4 font-medium">Stack</th>
                <th className="py-2.5 font-medium">Status</th>
                <th className="py-2.5 font-medium">Config File</th>
                <th className="py-2.5 pr-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-xs">
              {(overview?.stacks ?? []).map((st) => (
                <tr key={st.name} className="hover:bg-surface-hover">
                  <td className="py-2.5 pl-4 font-mono-code text-foreground">{st.name}</td>
                  <td className="py-2.5 text-success">{st.status}</td>
                  <td className="py-2.5 font-mono-code text-muted">{st.configFiles}</td>
                  <td className="py-2.5 pr-4 text-right space-x-1">
                    {(["up", "restart", "down"] as const).map((act) => (
                      <button
                        key={act}
                        onClick={async () => {
                          await api.dockerComposeAction(server.id, st.name, st.configFiles, act);
                          await loadOverview();
                          pushToast("success", `Compose ${act} finished for ${st.name}`);
                        }}
                        className="px-2 py-1 rounded text-[11px] np-btn capitalize cursor-pointer"
                      >
                        {act}
                      </button>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Deploy Compose Modal */}
      {deployOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          onClick={() => setDeployOpen(false)}
        >
          <form
            onSubmit={(e) => void handleDeployCompose(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl bg-surface border border-border-strong rounded-lg p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">Deploy Compose Stack</h3>
              <button
                type="button"
                onClick={() => setDeployOpen(false)}
                className="text-muted hover:text-foreground cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {COMPOSE_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.name}
                  type="button"
                  onClick={() => {
                    setStackName(tpl.name);
                    setStackDir(`/opt/stacks/${tpl.name}`);
                    setComposeYaml(tpl.yaml);
                  }}
                  className="px-2.5 py-1 rounded text-[11px] np-btn cursor-pointer"
                >
                  {tpl.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-muted mb-1">Stack Name</label>
                <input
                  type="text"
                  required
                  value={stackName}
                  onChange={(e) => setStackName(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-md np-input text-xs font-mono-code"
                />
              </div>
              <div>
                <label className="block text-[11px] text-muted mb-1">Remote Directory</label>
                <input
                  type="text"
                  required
                  value={stackDir}
                  onChange={(e) => setStackDir(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-md np-input text-xs font-mono-code"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] text-muted mb-1">docker-compose.yml</label>
              <textarea
                rows={9}
                value={composeYaml}
                onChange={(e) => setComposeYaml(e.target.value)}
                className="w-full p-2.5 rounded-md np-input font-mono-code text-xs"
              />
            </div>

            <div>
              <label className="block text-[11px] text-muted mb-1">.env (optional)</label>
              <textarea
                rows={2}
                value={envContent}
                onChange={(e) => setEnvContent(e.target.value)}
                placeholder="KEY=value"
                className="w-full p-2 rounded-md np-input font-mono-code text-xs"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeployOpen(false)}
                className="px-3 py-1.5 rounded-md text-xs np-btn cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={deploying}
                className="px-4 py-1.5 rounded-md text-xs font-medium np-btn-primary flex items-center gap-1.5 cursor-pointer"
              >
                {deploying && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Deploy Stack
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
