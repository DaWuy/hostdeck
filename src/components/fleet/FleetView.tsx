import React, { useMemo, useState } from "react";
import {
  Plus,
  Server,
  Plug,
  Unplug,
  Terminal,
  Pencil,
  Trash2,
  FlaskConical,
  Search,
  Loader2,
  HardDrive,
  Download,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage, formatBytes } from "../../lib/format";
import type { DiskPartition, ServerMetrics, ServerRecord } from "../../lib/types";
import { CustomSelect, ProgressBar, StatusBadge } from "../ui/Primitives";
import { SshConfigImportModal } from "./SshConfigImportModal";
import { useFleetMetrics } from "./useFleetMetrics";

const FleetResourceUsage: React.FC<{ percent: number; detail?: string; title?: string }> = ({ percent, detail, title }) => {
  const value = Math.max(0, Math.min(100, percent));
  return (
    <div className="w-full min-w-0 space-y-1.5 md:w-[130px]" title={title}>
      <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
        {detail && <span className="text-muted">{detail}</span>}
        <span className={`ml-auto shrink-0 ${value >= 85 ? "font-medium text-error-strong" : "text-foreground"}`}>{value.toFixed(0)}%</span>
      </div>
      <div className="w-full">
        <ProgressBar value={value} />
      </div>
    </div>
  );
};

const FleetMemoryUsage: React.FC<{ metrics: ServerMetrics }> = ({ metrics }) => {
  if (metrics.memTotalMb <= 0) return <span className="text-xs text-muted">—</span>;
  return <FleetResourceUsage
    percent={metrics.memUsedMb / metrics.memTotalMb * 100}
    detail={`${formatBytes(metrics.memUsedMb * 1048576)} / ${formatBytes(metrics.memTotalMb * 1048576)}`}
  />;
};

const FleetDiskUsage: React.FC<{ disks: DiskPartition[]; lang: "vi" | "en" }> = ({ disks, lang }) => {
  const disk = disks.find((partition) => partition.mountPoint === "/") ?? disks[0];
  if (!disk || disk.totalBytes <= 0) return <span className="text-xs text-muted">—</span>;
  return <FleetResourceUsage
    percent={disk.usedPct}
    detail={`${formatBytes(disk.usedBytes)} / ${formatBytes(disk.totalBytes)}`}
    title={`${lang === "vi" ? "Phân vùng" : "Mount"}: ${disk.mountPoint}`}
  />;
};

export const FleetView: React.FC = () => {
  useFleetMetrics();
  const {
    servers,
    metricsByServer,
    dockerCountByServer,
    connectingServerIds,
    setSelectedServerId,
    setActiveSection,
    openAddServerModal,
    deleteServerById,
    setHostKeyPrompt,
    refreshServers,
    refreshDemoStatus,
    demoStatus,
    hideIps,
    pushToast,
  } = useAppStore();
  const { t, lang } = useT();

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "online" | "offline">("all");
  const [groupFilter, setGroupFilter] = useState("ALL");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const groups = useMemo(() => {
    const set = new Set<string>(servers.map((s) => s.groupName));
    return ["ALL", ...Array.from(set).sort()];
  }, [servers]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return servers.filter((s) => {
      if (statusFilter === "online" && !s.connected) return false;
      if (statusFilter === "offline" && s.connected) return false;
      if (groupFilter !== "ALL" && s.groupName !== groupFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.host.toLowerCase().includes(q) ||
        s.groupName.toLowerCase().includes(q) ||
        s.tags.some((tg) => tg.toLowerCase().includes(q)) ||
        (s.osInfo ?? "").toLowerCase().includes(q)
      );
    });
  }, [servers, search, statusFilter, groupFilter]);

  const onlineCount = servers.filter((s) => s.connected).length;
  const offlineCount = servers.length - onlineCount;

  const handleConnectToggle = async (srv: ServerRecord) => {
    setBusyId(srv.id);
    try {
      if (srv.connected) {
        await api.disconnectServer(srv.id);
        await refreshServers();
      } else {
        const res = await api.connectServer(srv.id, false);
        if (res.hostKeyStatus === "unknown" || res.hostKeyStatus === "mismatch") {
          setHostKeyPrompt({
            serverId: srv.id,
            serverName: srv.name,
            action: "connect",
            result: res,
          });
        } else if (res.ok) {
          setSelectedServerId(srv.id);
          await refreshServers();
          pushToast("success", `${srv.name} (${res.latencyMs}ms)`);
        } else {
          pushToast("error", res.message);
        }
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenNode = (srv: ServerRecord, section: "monitor" | "terminal" = "monitor") => {
    setSelectedServerId(srv.id);
    setActiveSection(section);
  };

  const handleLaunchDemo = async () => {
    setDemoBusy(true);
    try {
      const status = await api.startDemoVps();
      await refreshDemoStatus();
      await refreshServers();
      if (status.serverId) {
        setSelectedServerId(status.serverId);
      }
      pushToast("success", `Demo VPS :${status.port}`);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setDemoBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 lg:p-5 space-y-4">
      {/* Compact filter & search bar */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="seg-track inline-flex self-start rounded-lg p-0.5" role="tablist">
          {[
            { id: "all" as const, label: `${lang === "vi" ? "Tất cả" : "All"} ${servers.length}` },
            { id: "online" as const, label: `Online ${onlineCount}` },
            { id: "offline" as const, label: `Offline ${offlineCount}` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={statusFilter === tab.id}
              onClick={() => setStatusFilter(tab.id)}
              className={`h-7 cursor-pointer rounded-md px-2.5 text-xs whitespace-nowrap transition-colors ${
                statusFilter === tab.id
                  ? "seg-active"
                  : "text-muted hover:text-foreground"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-56">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={lang === "vi" ? "Tìm VPS..." : "Search..."}
              className="h-9 w-full rounded-lg border border-border bg-surface pl-8 pr-3 text-xs text-foreground placeholder:text-muted outline-hidden transition-colors focus:border-focus"
            />
          </div>

          {groups.length > 2 && (
            <CustomSelect
              value={groupFilter}
              onChange={setGroupFilter}
              className="w-36"
              options={groups.map((g) => ({
                value: g,
                label: g === "ALL" ? (lang === "vi" ? "Tất cả nhóm" : "All groups") : g,
              }))}
            />
          )}

          <button
            type="button"
            onClick={() => setImportOpen(true)}
            title={lang === "vi" ? "Nhập hàng loạt từ ~/.ssh/config" : "Import from ~/.ssh/config"}
            className="np-btn inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          >
            <Download className="size-3.5" />
            <span className="hidden sm:inline">
              {lang === "vi" ? "Nhập SSH Config" : "Import SSH"}
            </span>
          </button>
        </div>
      </div>

      {/* Server List */}
      {filtered.length === 0 ? (
        <div className="flex min-h-[320px] flex-col items-center justify-center rounded-xl border border-border bg-surface px-6 py-12 text-center">
          <span className="flex size-10 items-center justify-center rounded-xl bg-background text-muted">
            <Server className="size-5" />
          </span>
          <p className="mt-3 text-sm font-medium text-foreground">
            {servers.length === 0
              ? lang === "vi"
                ? "Chưa có VPS nào"
                : "No servers yet"
              : lang === "vi"
              ? "Không có kết quả"
              : "No results"}
          </p>
          {servers.length === 0 && (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => openAddServerModal(null)}
                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary-hover"
              >
                <Plus className="size-3.5" />
                <span>{t("dash.addServer")}</span>
              </button>
              {!demoStatus.running && (
                <button
                  type="button"
                  onClick={() => void handleLaunchDemo()}
                  disabled={demoBusy}
                  className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-secondary px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary-hover"
                >
                  {demoBusy ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <FlaskConical className="size-3.5" />
                  )}
                  <span>{t("dash.startDemo")}</span>
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-surface">
          {/* Desktop Table */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs font-medium text-muted">
                  <th className="px-4 py-2.5">{lang === "vi" ? "Máy chủ" : "Server"}</th>
                  <th className="px-3 py-2.5 whitespace-nowrap">{lang === "vi" ? "Trạng thái" : "Status"}</th>
                  <th className="px-3 py-2.5 whitespace-nowrap">CPU</th>
                  <th className="px-3 py-2.5 whitespace-nowrap">RAM</th>
                  <th className="px-3 py-2.5 whitespace-nowrap">{lang === "vi" ? "Ổ đĩa" : "Disk"}</th>
                  <th className="hidden px-3 py-2.5 whitespace-nowrap 2xl:table-cell">OS</th>
                  <th className="px-4 py-2.5 text-right whitespace-nowrap"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((srv) => {
                  const isAutoConnecting = connectingServerIds.includes(srv.id);
                  const isBusy = busyId === srv.id || isAutoConnecting;
                  const live = metricsByServer[srv.id];
                  const dockerCount = dockerCountByServer[srv.id];

                  return (
                    <tr
                      key={srv.id}
                      onClick={() => handleOpenNode(srv, "monitor")}
                      className="cursor-pointer transition-colors hover:bg-surface-hover"
                    >
                      <td className="px-4 py-3 align-middle">
                        <div className="flex min-w-0 items-center gap-3">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-muted">
                            <HardDrive className="size-4" />
                          </span>
                          <div className="min-w-0">
                            <p
                              className="max-w-[200px] 2xl:max-w-[260px] truncate text-sm font-medium text-foreground"
                              title={srv.name}
                            >
                              {srv.name}
                            </p>
                            <p
                              className={`mt-0.5 max-w-[220px] 2xl:max-w-[300px] truncate text-xs text-muted ${
                                hideIps ? "" : "font-mono-code"
                              }`}
                            >
                              {hideIps
                                ? `${srv.groupName}${srv.osInfo ? ` · ${srv.osInfo}` : ""}`
                                : `${srv.host}:${srv.port} · ${srv.groupName}`}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-3 align-middle whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <StatusBadge tone={isAutoConnecting ? "warning" : srv.connected ? "success" : "neutral"}>
                            {isAutoConnecting ? (lang === "vi" ? "Đang kết nối…" : "Connecting…") : srv.connected ? "Online" : "Offline"}
                          </StatusBadge>
                          {srv.connected && srv.latencyMs !== null && (
                            <span className="text-xs tabular-nums text-muted">
                              {srv.latencyMs} ms
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-3 py-3 align-middle whitespace-nowrap">
                        {srv.connected && live ? (
                          <FleetResourceUsage percent={live.cpuPct} detail={live.cpuCores > 0 ? `${live.cpuCores} vCPU` : undefined} />
                        ) : (
                          <span className="text-xs text-muted">
                            {srv.connected ? (lang === "vi" ? "Đang lấy số liệu…" : "Loading metrics…") : "—"}
                          </span>
                        )}
                      </td>

                      <td className="px-3 py-3 align-middle whitespace-nowrap">
                        {srv.connected && live ? (
                          <FleetMemoryUsage metrics={live} />
                        ) : (
                          <span className="text-xs text-muted">—</span>
                        )}
                      </td>

                      <td className="px-3 py-3 align-middle whitespace-nowrap">
                        {srv.connected && live ? (
                          <FleetDiskUsage disks={live.disks} lang={lang} />
                        ) : (
                          <span className="text-xs text-muted">—</span>
                        )}
                      </td>

                      <td className="hidden px-3 py-3 align-middle whitespace-nowrap 2xl:table-cell">
                        <div className="text-xs">
                          <p className="text-foreground">{srv.osInfo || "Linux"}</p>
                          {dockerCount !== undefined && (
                            <p className="mt-0.5 tabular-nums text-muted">{dockerCount} Docker</p>
                          )}
                        </div>
                      </td>

                      <td
                        className="px-4 py-3 align-middle text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleConnectToggle(srv)}
                            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-secondary px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary-hover disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : srv.connected ? (
                              <Unplug className="size-3.5 text-muted" />
                            ) : (
                              <Plug className="size-3.5 text-primary" />
                            )}
                            <span>
                              {isAutoConnecting ? (lang === "vi" ? "Đang kết nối…" : "Connecting…") : srv.connected ? t("common.disconnect") : t("common.connect")}
                            </span>
                          </button>

                          {srv.connected && (
                            <button
                              type="button"
                              onClick={() => handleOpenNode(srv, "terminal")}
                              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-secondary px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary-hover"
                            >
                              <Terminal className="size-3.5 text-muted" />
                              <span>SSH</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => openAddServerModal(srv)}
                            title={t("nav.editServer")}
                            aria-label={t("nav.editServer")}
                            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-item-hover hover:text-foreground"
                          >
                            <Pencil className="size-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => void deleteServerById(srv)}
                            title={t("nav.deleteServer")}
                            aria-label={t("nav.deleteServer")}
                            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-danger-bg hover:text-danger"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Card List (< md) */}
          <div className="divide-y divide-border md:hidden">
            {filtered.map((srv) => {
              const isAutoConnecting = connectingServerIds.includes(srv.id);
              const isBusy = busyId === srv.id || isAutoConnecting;
              const live = metricsByServer[srv.id];
              return (
                <div key={srv.id} className="space-y-2.5 p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{srv.name}</p>
                      <p className={`mt-0.5 truncate text-xs text-muted ${hideIps ? "" : "font-mono-code"}`}>
                        {hideIps
                          ? `${srv.groupName}${srv.osInfo ? ` · ${srv.osInfo}` : ""}`
                          : `${srv.host}:${srv.port} · ${srv.groupName}`}
                      </p>
                    </div>
                    <StatusBadge tone={isAutoConnecting ? "warning" : srv.connected ? "success" : "neutral"}>
                      {isAutoConnecting ? (lang === "vi" ? "Đang kết nối…" : "Connecting…") : srv.connected ? "Online" : "Offline"}
                    </StatusBadge>
                  </div>

                  {srv.connected && !live && (
                    <p className="text-xs text-muted">{lang === "vi" ? "Đang lấy số liệu…" : "Loading metrics…"}</p>
                  )}
                  {live && srv.connected && (
                    <div className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-x-3 gap-y-3 text-xs text-muted">
                      <span>CPU</span>
                      <FleetResourceUsage percent={live.cpuPct} detail={live.cpuCores > 0 ? `${live.cpuCores} vCPU` : undefined} />
                      <span>RAM</span>
                      <FleetMemoryUsage metrics={live} />
                      <span>{lang === "vi" ? "Ổ đĩa" : "Disk"}</span>
                      <FleetDiskUsage disks={live.disks} lang={lang} />
                    </div>
                  )}

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleConnectToggle(srv)}
                      className="inline-flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-secondary px-3 text-xs font-medium text-foreground hover:bg-secondary-hover"
                    >
                      {isAutoConnecting && <Loader2 className="size-3.5 animate-spin" />}
                      {isAutoConnecting ? (lang === "vi" ? "Đang kết nối…" : "Connecting…") : srv.connected ? t("common.disconnect") : t("common.connect")}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenNode(srv, "monitor")}
                      className="inline-flex h-8 flex-1 cursor-pointer items-center justify-center rounded-lg bg-secondary px-3 text-xs font-medium text-foreground hover:bg-secondary-hover"
                    >
                      {lang === "vi" ? "Mở" : "Open"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteServerById(srv)}
                      aria-label={t("nav.deleteServer")}
                      className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg bg-danger-bg text-danger hover:bg-danger-bg-hover"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {importOpen && <SshConfigImportModal onClose={() => setImportOpen(false)} />}
    </div>
  );
};
