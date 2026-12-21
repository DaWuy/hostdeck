import React, { useCallback, useEffect, useState } from "react";
import {
  RefreshCw,
  Plus,
  Search,
  Lock,
  Trash2,
  Plug,
  Loader2,
  X,
  Cloud,
  Play,
  Square,
  RotateCcw,
  Download,
  KeyRound,
  Save,
  FileCode2,
  Terminal,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type { CloudflareOverview, NginxSite, ProxyOverview } from "../../lib/types";
import { StatusBadge } from "../ui/Primitives";
import { CaddyVpnPanel } from "./CaddyVpnPanel";

function appendIngressRule(rawYaml: string, hostname: string, service: string): string {
  const h = hostname.trim();
  const s = service.trim();
  const entry = `  - hostname: ${h}\n    service: ${s}\n`;
  if (!rawYaml.trim()) {
    return `ingress:\n${entry}  - service: http_status:404\n`;
  }
  const lines = rawYaml.split("\n");
  // Insert right before catch-all `service: http_status:404` if present
  const catchAllIdx = lines.findIndex((l) => /^\s*-\s*service:\s*http_status:/i.test(l));
  if (catchAllIdx !== -1) {
    lines.splice(catchAllIdx, 0, `  - hostname: ${h}`, `    service: ${s}`);
    return lines.join("\n");
  }
  const ingressIdx = lines.findIndex((l) => /^ingress:\s*$/.test(l.trim()));
  if (ingressIdx !== -1) {
    lines.splice(ingressIdx + 1, 0, `  - hostname: ${h}`, `    service: ${s}`);
    return lines.join("\n");
  }
  return `${rawYaml.trimEnd()}\ningress:\n${entry}  - service: http_status:404\n`;
}

export const ProxySslView: React.FC = () => {
  const { servers, selectedServerId, setHostKeyPrompt, refreshServers, pushToast } =
    useAppStore();
  const { t, lang } = useT();
  const server = servers.find((s) => s.id === selectedServerId) ?? null;

  const [provider, setProvider] = useState<"cloudflare" | "nginx" | "caddy" | "vpn">("cloudflare");
  const [autoSelectedFor, setAutoSelectedFor] = useState<string | null>(null);

  // Nginx state
  const [overview, setOverview] = useState<ProxyOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | "proxy" | "static">("all");
  const [selectedSiteName, setSelectedSiteName] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<"config" | "ssl" | "logs" | "redirects">("config");
  const [configDraft, setConfigDraft] = useState("");
  const [savingConfig, setSavingConfig] = useState(false);
  const [testingConfig, setTestingConfig] = useState(false);
  const [accessLogs, setAccessLogs] = useState("");

  // Add Nginx Website Modal
  const [addOpen, setAddOpen] = useState(false);
  const [newDomain, setNewDomain] = useState("");
  const [newUpstream, setNewUpstream] = useState("http://127.0.0.1:8080");
  const [newWebsocket, setNewWebsocket] = useState(true);
  const [newMaxBody, setNewMaxBody] = useState("50");
  const [creating, setCreating] = useState(false);
  const [sslEmail, setSslEmail] = useState("admin@example.com");
  const [issuingSsl, setIssuingSsl] = useState(false);

  // Cloudflare Tunnel state
  const [cf, setCf] = useState<CloudflareOverview | null>(null);
  const [cfRightTab, setCfRightTab] = useState<"logs" | "config">("logs");
  const [cfToken, setCfToken] = useState("");
  const [cfTokenModalOpen, setCfTokenModalOpen] = useState(false);
  const [cfBusy, setCfBusy] = useState<string | null>(null);
  const [cfYamlDraft, setCfYamlDraft] = useState("");
  const [cfLogs, setCfLogs] = useState("");
  const [cfNewHost, setCfNewHost] = useState("");
  const [cfNewService, setCfNewService] = useState("http://127.0.0.1:3000");

  const loadAll = useCallback(async () => {
    if (!server?.connected) return;
    setLoading(true);
    try {
      const [cfRes, ngRes] = await Promise.allSettled([
        api.cfTunnelOverview(server.id),
        api.proxyOverview(server.id),
      ]);

      const nextCf = cfRes.status === "fulfilled" ? cfRes.value : null;
      const nextNg = ngRes.status === "fulfilled" ? ngRes.value : null;

      if (nextCf) {
        setCf(nextCf);
        setCfYamlDraft(nextCf.rawConfig || "");
        setCfLogs(nextCf.recentLogs || "");
      }
      if (nextNg) {
        setOverview(nextNg);
        setSelectedSiteName((prev) =>
          prev && nextNg.sites.some((s) => s.name === prev)
            ? prev
            : nextNg.sites[0]?.name ?? null
        );
      }

      // Auto-select the active proxy engine once per server
      if (autoSelectedFor !== server.id) {
        if (nextCf && (nextCf.serviceState === "active" || (nextCf.installed && !nextNg?.nginxRunning))) {
          setProvider("cloudflare");
        } else if (nextNg?.nginxRunning && !nextCf?.installed) {
          setProvider("nginx");
        } else if (nextCf?.installed) {
          setProvider("cloudflare");
        } else if (nextNg?.nginxInstalled) {
          setProvider("nginx");
        } else {
          setProvider("cloudflare");
        }
        setAutoSelectedFor(server.id);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [server, pushToast, autoSelectedFor]);

  useEffect(() => {
    if (server?.connected) {
      void loadAll();
    } else {
      setOverview(null);
      setCf(null);
      setAutoSelectedFor(null);
    }
  }, [server?.id, server?.connected, loadAll]);

  const selectedSite: NginxSite | null =
    overview?.sites.find((s) => s.name === selectedSiteName) ?? null;

  useEffect(() => {
    setConfigDraft(selectedSite?.rawConfig ?? "");
  }, [selectedSite?.name, selectedSite?.rawConfig]);

  useEffect(() => {
    if (provider === "nginx" && detailTab === "logs" && server?.connected) {
      void api
        .logsTailFile(server.id, "/var/log/nginx/access.log", 80)
        .then((r) => setAccessLogs(r.lines.join("\n") || "(trống)"))
        .catch(() => setAccessLogs("Không đọc được /var/log/nginx/access.log"));
    }
  }, [provider, detailTab, server?.id, server?.connected]);

  // --- Cloudflare Tunnel Handlers ---

  const handleCfInstall = async () => {
    if (!server) return;
    setCfBusy("install");
    try {
      const out = await api.cfTunnelInstallBinary(server.id);
      if (out.exitCode === 0) {
        await loadAll();
        pushToast("success", lang === "vi" ? "Đã cài cloudflared." : "cloudflared installed.");
      } else {
        pushToast("error", out.stderr || out.stdout || "Install failed");
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setCfBusy(null);
    }
  };

  const handleCfSetupToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server || !cfToken.trim()) return;
    // Allow pasting full `cloudflared service install <TOKEN>` command cleanly!
    const raw = cfToken.trim();
    const cleaned = raw.includes(" ") ? raw.split(/\s+/).pop() || raw : raw;
    setCfBusy("token");
    try {
      const out = await api.cfTunnelSetupToken(server.id, cleaned);
      if (out.exitCode === 0) {
        setCfToken("");
        setCfTokenModalOpen(false);
        await loadAll();
        pushToast("success", lang === "vi" ? "Đã chạy Cloudflare Tunnel." : "Cloudflare Tunnel running.");
      } else {
        pushToast("error", out.stderr || out.stdout || "Token setup failed");
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setCfBusy(null);
    }
  };

  const handleCfControl = async (action: "start" | "stop" | "restart" | "uninstall") => {
    if (!server) return;
    if (
      action === "uninstall" &&
      !(await useAppStore.getState().askConfirm({
        title: lang === "vi" ? "Gỡ cloudflared?" : "Uninstall cloudflared?",
        message:
          lang === "vi"
            ? "Gỡ systemd service cloudflared trên VPS này."
            : "Uninstall cloudflared service on this server.",
        confirmLabel: lang === "vi" ? "Gỡ" : "Uninstall",
        danger: true,
      }))
    ) {
      return;
    }
    setCfBusy(action);
    try {
      await api.cfTunnelControl(server.id, action, cf?.mode === "docker" ? cf.dockerContainer : null);
      await loadAll();
      pushToast("success", `cloudflared ${action}`);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setCfBusy(null);
    }
  };

  const handleCfRefreshLogs = async () => {
    if (!server) return;
    setCfBusy("logs");
    try {
      const logs = await api.cfTunnelLogs(
        server.id,
        cf?.mode === "docker" ? cf.dockerContainer : null,
        120
      );
      setCfLogs(logs);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setCfBusy(null);
    }
  };

  const handleCfSaveYaml = async (yamlText?: string) => {
    if (!server) return;
    const targetPath = cf?.configPath || "/etc/cloudflared/config.yml";
    const body = yamlText ?? cfYamlDraft;
    setCfBusy("save-yaml");
    try {
      const out = await api.cfTunnelSaveConfig(server.id, targetPath, body);
      if (out.exitCode === 0) {
        await loadAll();
        pushToast("success", lang === "vi" ? "Đã lưu & kiểm tra config.yml." : "Saved config.yml.");
      } else {
        pushToast("error", out.stderr || out.stdout);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setCfBusy(null);
    }
  };

  const handleCfAddIngress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cfNewHost.trim() || !cfNewService.trim()) return;
    const nextYaml = appendIngressRule(cfYamlDraft, cfNewHost, cfNewService);
    setCfYamlDraft(nextYaml);
    await handleCfSaveYaml(nextYaml);
    setCfNewHost("");
  };

  // --- Nginx Handlers ---

  const handleSaveAndReload = async () => {
    if (!server || !selectedSite) return;
    setSavingConfig(true);
    try {
      await api.sftpWriteFile(
        server.id,
        selectedSite.configPath,
        configDraft,
        `Nginx config update for ${selectedSite.name}`
      );
      const out = await api.proxyTestReload(server.id);
      if (out.exitCode === 0) {
        await loadAll();
        pushToast("success", lang === "vi" ? "Đã lưu & reload Nginx." : "Saved & reloaded Nginx.");
      } else {
        pushToast("error", out.stderr || out.stdout || "nginx -t failed");
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setSavingConfig(false);
    }
  };

  const handleTestReload = async () => {
    if (!server) return;
    setTestingConfig(true);
    try {
      const out = await api.proxyTestReload(server.id);
      if (out.exitCode === 0) {
        pushToast("success", "nginx -t ok");
      } else {
        pushToast("error", out.stderr || out.stdout);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setTestingConfig(false);
    }
  };

  const handleToggleSite = async (site: NginxSite) => {
    if (!server) return;
    try {
      await api.proxyToggleSite(server.id, site.name, !site.enabled);
      await loadAll();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleCreateSite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server || !newDomain.trim()) return;
    setCreating(true);
    try {
      const domain = newDomain.trim();
      await api.proxySaveSite(server.id, {
        siteName: `${domain}.conf`,
        domain,
        upstreamUrl: newUpstream.trim(),
        websocket: newWebsocket,
        clientMaxBodyMb: Number(newMaxBody) || 50,
        enableSite: true,
      });
      setAddOpen(false);
      setNewDomain("");
      await loadAll();
      setSelectedSiteName(`${domain}.conf`);
      pushToast("success", domain);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const handleIssueSsl = async (domain: string) => {
    if (!server) return;
    setIssuingSsl(true);
    try {
      const out = await api.proxyIssueSsl(server.id, domain, sslEmail.trim());
      if (out.exitCode === 0) {
        await loadAll();
        pushToast("success", `SSL ${domain}`);
      } else {
        pushToast("error", out.stderr || out.stdout);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setIssuingSsl(false);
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
      <div className="flex h-full items-center justify-center text-xs text-muted">
        {t("common.selectServer")}
      </div>
    );
  }

  if (!server.connected) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-3 rounded-2xl border border-border bg-surface p-6 text-center">
          <div className="text-sm font-semibold text-foreground">{server.name} · Offline</div>
          <button
            onClick={() => void handleConnect()}
            disabled={connecting}
            className="np-btn-primary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-xs font-medium"
          >
            {connecting ? <Loader2 className="size-3.5 animate-spin" /> : <Plug className="size-3.5" />}
            {t("common.connect")}
          </button>
        </div>
      </div>
    );
  }

  const sites = overview?.sites ?? [];
  const filteredSites = sites.filter((s) => {
    const isProxy = Boolean(s.upstream);
    if (typeFilter === "proxy" && !isProxy) return false;
    if (typeFilter === "static" && isProxy) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      s.name.toLowerCase().includes(q) ||
      s.domains.some((d) => d.toLowerCase().includes(q)) ||
      s.upstream.toLowerCase().includes(q)
    );
  });

  const matchingCert = selectedSite
    ? (overview?.certificates ?? []).find((c) =>
        selectedSite.domains.some((d) => c.domains.includes(d) || c.name === d)
      ) ?? null
    : null;

  const lineCount = Math.max(12, configDraft.split("\n").length);
  const cfActive = cf?.serviceState === "active";

  return (
    <div className="flex h-full flex-col gap-4 overflow-hidden p-4 lg:p-5">
      {/* Top Bar: Cloudflare Tunnel <-> Nginx Switcher + Actions */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setProvider("cloudflare")}
              className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 transition-colors ${
                provider === "cloudflare" ? "seg-active" : "text-muted hover:text-foreground"
              }`}
            >
              <span
                className={`size-1.5 rounded-full ${
                  cfActive ? "bg-success" : cf?.installed ? "bg-warning" : "bg-muted/40"
                }`}
              />
              <span>Cloudflare Tunnel</span>
            </button>
            <button
              type="button"
              onClick={() => setProvider("nginx")}
              className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 transition-colors ${
                provider === "nginx" ? "seg-active" : "text-muted hover:text-foreground"
              }`}
            >
              <span
                className={`size-1.5 rounded-full ${
                  overview?.nginxRunning
                    ? "bg-success"
                    : overview?.nginxInstalled
                    ? "bg-warning"
                    : "bg-muted/40"
                }`}
              />
              <span>Nginx</span>
            </button>
            <button
              type="button"
              onClick={() => setProvider("caddy")}
              className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors ${
                provider === "caddy" ? "seg-active" : "text-muted hover:text-foreground"
              }`}
            >
              <span>Caddy</span>
            </button>
            <button
              type="button"
              onClick={() => setProvider("vpn")}
              className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors ${
                provider === "vpn" ? "seg-active" : "text-muted hover:text-foreground"
              }`}
            >
              <span>Tailscale / WG</span>
            </button>
          </div>

          {provider === "cloudflare" && cf && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <StatusBadge tone={cfActive ? "success" : cf.installed ? "neutral" : "warning"}>
                {cfActive
                  ? "Online"
                  : cf.installed
                  ? "Offline"
                  : lang === "vi"
                  ? "Chưa cài"
                  : "Not installed"}
              </StatusBadge>
              {cf.version && <span className="font-mono-code text-[11px] text-muted">{cf.version}</span>}
              {cf.activeConnections > 0 && (
                <span className="text-[11px] text-muted">
                  · {cf.activeConnections} {lang === "vi" ? "kết nối" : "conn"}
                  {cf.edgeLocations.length > 0 ? ` (${cf.edgeLocations.join(", ")})` : ""}
                </span>
              )}
            </div>
          )}

          {provider === "nginx" && overview && (
            <StatusBadge tone={overview.nginxRunning ? "success" : "neutral"}>
              {overview.nginxVersion || "Nginx"} · {overview.nginxRunning ? "Online" : "Offline"}
            </StatusBadge>
          )}
        </div>

        {/* Right actions per provider */}
        {provider === "cloudflare" ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {cf?.serviceInstalled && (
              <>
                <button
                  type="button"
                  onClick={() => void handleCfControl(cfActive ? "stop" : "start")}
                  disabled={cfBusy !== null}
                  className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
                >
                  {cfActive ? <Square className="size-3.5 text-muted" /> : <Play className="size-3.5 text-success" />}
                  <span>{cfActive ? t("dash.stop") : t("dash.start")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCfControl("restart")}
                  disabled={cfBusy !== null}
                  className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
                >
                  <RotateCcw className={`size-3.5 text-muted ${cfBusy === "restart" ? "animate-spin" : ""}`} />
                  <span>Restart</span>
                </button>
              </>
            )}

            {!cf?.installed && (
              <button
                type="button"
                onClick={() => void handleCfInstall()}
                disabled={cfBusy !== null}
                className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
              >
                {cfBusy === "install" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Download className="size-3.5" />
                )}
                <span>{lang === "vi" ? "Cài cloudflared" : "Install cloudflared"}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setCfTokenModalOpen(true)}
              className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            >
              <KeyRound className="size-3.5" />
              <span>{cf?.serviceInstalled ? (lang === "vi" ? "Đổi Token" : "Update Token") : (lang === "vi" ? "Gắn Token" : "Connect Token")}</span>
            </button>

            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              title={t("common.refresh")}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-item-hover hover:text-foreground"
            >
              <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        ) : provider === "nginx" ? (
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => void handleTestReload()}
              disabled={testingConfig || loading}
              className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
            >
              <RefreshCw className={`size-3.5 ${testingConfig || loading ? "animate-spin" : ""}`} />
              {t("proxy.reload")}
            </button>
            <button
              onClick={() => setAddOpen(true)}
              className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            >
              <Plus className="size-3.5" />
              {t("proxy.addWebsite")}
            </button>
          </div>
        ) : null}
      </div>

      {/* BODY: CADDY / VPN / CLOUDFLARE / NGINX */}
      {provider === "caddy" ? (
        <CaddyVpnPanel serverId={server.id} mode="caddy" />
      ) : provider === "vpn" ? (
        <CaddyVpnPanel serverId={server.id} mode="vpn" />
      ) : provider === "cloudflare" ? (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-hidden lg:grid-cols-12">
          {/* Left Column: Setup / Connector Info / Local Ingress */}
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto lg:col-span-5">
            {!cf?.serviceInstalled ? (
              <form
                onSubmit={(e) => void handleCfSetupToken(e)}
                className="space-y-3 rounded-xl border border-border bg-surface p-4"
              >
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Cloud className="size-4 text-primary" />
                  <span>{lang === "vi" ? "Kết nối Cloudflare Tunnel" : "Connect Cloudflare Tunnel"}</span>
                </div>
                <p className="text-xs text-muted">
                  {lang === "vi"
                    ? "Dán token (hoặc cả lệnh cloudflared service install ...) từ Cloudflare Zero Trust → Networks → Tunnels."
                    : "Paste your tunnel token (or full install command) from Cloudflare Zero Trust → Tunnels."}
                </p>
                <textarea
                  rows={3}
                  required
                  value={cfToken}
                  onChange={(e) => setCfToken(e.target.value)}
                  placeholder="eyJhIjoi... hoặc cloudflared service install eyJ..."
                  className="np-input w-full rounded-lg p-2.5 font-mono-code text-xs"
                />
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="submit"
                    disabled={cfBusy !== null || !cfToken.trim()}
                    className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium disabled:opacity-50"
                  >
                    {cfBusy === "token" ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Play className="size-3.5" />
                    )}
                    <span>{lang === "vi" ? "Cài & Chạy Tunnel" : "Install & Start"}</span>
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-3 rounded-xl border border-border bg-surface p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <Cloud className="size-4 text-primary" />
                    <span>
                      {cf.mode === "docker"
                        ? `Docker · ${cf.dockerContainer}`
                        : cf.mode === "config"
                        ? "Local config.yml"
                        : "Zero Trust Token"}
                    </span>
                  </div>
                  {cf.mode !== "docker" && (
                    <button
                      type="button"
                      onClick={() => void handleCfControl("uninstall")}
                      disabled={cfBusy !== null}
                      className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs text-muted hover:bg-danger-bg hover:text-danger"
                    >
                      <Trash2 className="size-3.5" />
                      <span>{lang === "vi" ? "Gỡ service" : "Uninstall"}</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg bg-background p-2.5">
                    <div className="text-[11px] text-muted">
                      {lang === "vi" ? "Trạng thái" : "State"}
                    </div>
                    <div className="mt-0.5 font-medium text-foreground">{cf.serviceState}</div>
                  </div>
                  <div className="rounded-lg bg-background p-2.5">
                    <div className="text-[11px] text-muted">Edge POP</div>
                    <div className="mt-0.5 truncate font-mono-code text-foreground">
                      {cf.edgeLocations.length > 0
                        ? cf.edgeLocations.join(", ")
                        : cf.activeConnections > 0
                        ? `${cf.activeConnections} active`
                        : "—"}
                    </div>
                  </div>
                </div>

                {cf.mode === "token" && (
                  <p className="text-xs text-muted">
                    {lang === "vi"
                      ? "Route domain (Public Hostname → localhost:port) được cấu hình trực tiếp trên Cloudflare Zero Trust Dashboard."
                      : "Public Hostname routes are managed in Cloudflare Zero Trust Dashboard."}
                  </p>
                )}
              </div>
            )}

            {/* Local Ingress Rules (if config.yml present or user wants local routes) */}
            {(cf?.configPath || cf?.ingressRules.length) ? (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface">
                <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
                  <span className="text-xs font-semibold text-foreground">
                    Ingress Routes ({cf.ingressRules.length})
                  </span>
                  <span className="truncate font-mono-code text-[11px] text-muted">
                    {cf.configPath}
                  </span>
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-border text-xs">
                  {cf.ingressRules.map((rule, idx) => (
                    <div key={`${rule.hostname}-${idx}`} className="flex items-center justify-between gap-2 px-4 py-2.5">
                      <div className="min-w-0">
                        <div className="truncate font-medium text-foreground">{rule.hostname}</div>
                        {rule.path && (
                          <div className="font-mono-code text-[11px] text-muted">{rule.path}</div>
                        )}
                      </div>
                      <span className="shrink-0 font-mono-code text-[11px] text-muted">
                        {rule.service}
                      </span>
                    </div>
                  ))}
                </div>

                <form
                  onSubmit={(e) => void handleCfAddIngress(e)}
                  className="flex flex-wrap items-center gap-2 border-t border-border p-3"
                >
                  <input
                    type="text"
                    required
                    value={cfNewHost}
                    onChange={(e) => setCfNewHost(e.target.value)}
                    placeholder="app.domain.com"
                    className="np-input h-8 min-w-[120px] flex-1 rounded-lg px-2.5 font-mono-code text-xs"
                  />
                  <input
                    type="text"
                    required
                    value={cfNewService}
                    onChange={(e) => setCfNewService(e.target.value)}
                    placeholder="http://127.0.0.1:3000"
                    className="np-input h-8 min-w-[140px] flex-1 rounded-lg px-2.5 font-mono-code text-xs"
                  />
                  <button
                    type="submit"
                    disabled={cfBusy !== null}
                    className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-medium"
                  >
                    <Plus className="size-3.5" />
                    <span>{lang === "vi" ? "Thêm" : "Add"}</span>
                  </button>
                </form>
              </div>
            ) : null}

            {/* Named Tunnels (from `cloudflared tunnel list` when cert.pem exists) */}
            {cf && cf.namedTunnels.length > 0 && (
              <div className="overflow-hidden rounded-xl border border-border bg-surface">
                <div className="border-b border-border px-4 py-2.5 text-xs font-semibold text-foreground">
                  Tunnels ({cf.namedTunnels.length})
                </div>
                <div className="divide-y divide-border text-xs">
                  {cf.namedTunnels.map((tun) => (
                    <div key={tun.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                      <div className="min-w-0">
                        <div className="truncate font-medium text-foreground">{tun.name}</div>
                        <div className="truncate font-mono-code text-[11px] text-muted">{tun.id}</div>
                      </div>
                      <span className="shrink-0 font-mono-code text-[11px] text-muted">
                        {tun.connections || "—"}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Live cloudflared Logs & config.yml Editor */}
          <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-surface lg:col-span-7">
            <div className="flex items-center justify-between border-b border-border px-4 py-2">
              <div className="flex items-center gap-4 text-xs">
                <button
                  type="button"
                  onClick={() => setCfRightTab("logs")}
                  className={`flex cursor-pointer items-center gap-1.5 border-b-2 py-1.5 font-medium transition-colors ${
                    cfRightTab === "logs"
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:text-foreground"
                  }`}
                >
                  <Terminal className="size-3.5" />
                  <span>Logs</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCfRightTab("config")}
                  className={`flex cursor-pointer items-center gap-1.5 border-b-2 py-1.5 font-medium transition-colors ${
                    cfRightTab === "config"
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:text-foreground"
                  }`}
                >
                  <FileCode2 className="size-3.5" />
                  <span>config.yml</span>
                </button>
              </div>

              {cfRightTab === "logs" ? (
                <button
                  type="button"
                  onClick={() => void handleCfRefreshLogs()}
                  disabled={cfBusy === "logs"}
                  className="np-btn inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs"
                >
                  <RefreshCw className={`size-3 ${cfBusy === "logs" ? "animate-spin" : ""}`} />
                  <span>{t("common.refresh")}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleCfSaveYaml()}
                  disabled={cfBusy === "save-yaml"}
                  className="np-btn-primary inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
                >
                  {cfBusy === "save-yaml" ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <Save className="size-3" />
                  )}
                  <span>{lang === "vi" ? "Lưu & Kiểm tra" : "Save & Validate"}</span>
                </button>
              )}
            </div>

            <div className="flex min-h-0 flex-1 flex-col p-3.5">
              {cfRightTab === "logs" ? (
                <pre className="term-panel flex-1 overflow-auto whitespace-pre-wrap rounded-lg p-3 font-mono-code text-[11px] leading-relaxed">
                  {cfLogs.trim() ||
                    (lang === "vi"
                      ? "Chưa có log cloudflared."
                      : "No cloudflared logs yet.")}
                </pre>
              ) : (
                <div className="flex min-h-0 flex-1 flex-col gap-2">
                  <div className="font-mono-code text-[11px] text-muted">
                    {cf?.configPath || "/etc/cloudflared/config.yml"}
                  </div>
                  <textarea
                    value={cfYamlDraft}
                    onChange={(e) => setCfYamlDraft(e.target.value)}
                    spellCheck={false}
                    placeholder={"tunnel: <TUNNEL-ID>\ningress:\n  - hostname: app.example.com\n    service: http://127.0.0.1:3000\n  - service: http_status:404"}
                    className="term-panel flex-1 resize-none rounded-lg p-3 font-mono-code text-xs leading-5 focus:outline-none"
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* BODY: NGINX REVERSE PROXY & SSL */
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-hidden lg:grid-cols-12">
          {/* LEFT COLUMN: Site List */}
          <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-surface lg:col-span-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-3">
              <div className="relative min-w-[150px] flex-1">
                <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t("proxy.search")}
                  className="np-input h-8 w-full rounded-lg pl-8 pr-3 text-xs"
                />
              </div>

              <div className="seg-track inline-flex items-center rounded-lg p-0.5 text-[11px]">
                {(
                  [
                    ["all", `${t("proxy.all")} (${sites.length})`],
                    ["proxy", "Proxy"],
                    ["static", "Static"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => setTypeFilter(id)}
                    className={`cursor-pointer rounded-md px-2 py-1 font-medium transition ${
                      typeFilter === id
                        ? "seg-active"
                        : "text-muted hover:text-foreground"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-border text-[11px] text-muted">
                    <th className="py-2.5 pl-4 pr-2 font-medium">Domain</th>
                    <th className="py-2.5 pr-2 font-medium">Target</th>
                    <th className="py-2.5 pr-2 font-medium">SSL</th>
                    <th className="py-2.5 pr-4 text-right font-medium">Bật</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border text-xs">
                  {filteredSites.map((site) => {
                    const selected = site.name === selectedSiteName;
                    const domainLabel = site.domains[0] || site.name;
                    const cert = (overview?.certificates ?? []).find((c) =>
                      site.domains.some((d) => c.domains.includes(d) || c.name === d)
                    );
                    const sslDays = cert?.daysRemaining ?? null;
                    return (
                      <tr
                        key={site.name}
                        onClick={() => setSelectedSiteName(site.name)}
                        className={`cursor-pointer transition ${
                          selected ? "bg-secondary" : "hover:bg-surface-hover"
                        }`}
                      >
                        <td className="max-w-[160px] truncate py-2.5 pl-4 pr-2 font-medium text-foreground">
                          {domainLabel}
                        </td>
                        <td className="max-w-[150px] truncate py-2.5 pr-2 font-mono-code text-[11px] text-muted">
                          {site.upstream ? site.upstream.replace(/^https?:\/\//, "") : "/var/www"}
                        </td>
                        <td className="whitespace-nowrap py-2.5 pr-2">
                          {site.sslEnabled || cert ? (
                            <StatusBadge tone={sslDays !== null && sslDays <= 14 ? "warning" : "success"}>
                              SSL{sslDays !== null ? ` · ${sslDays}d` : ""}
                            </StatusBadge>
                          ) : (
                            <StatusBadge tone="neutral">HTTP</StatusBadge>
                          )}
                        </td>
                        <td
                          className="py-2.5 pr-4 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            onClick={() => void handleToggleSite(site)}
                            className={`inline-flex h-5 w-9 cursor-pointer items-center rounded-full p-0.5 transition ${
                              site.enabled ? "bg-success" : "bg-secondary"
                            }`}
                          >
                            <span
                              className={`size-4 rounded-full bg-white transition-transform ${
                                site.enabled ? "translate-x-4" : "translate-x-0"
                              }`}
                            />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredSites.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-xs text-muted">
                        {overview?.nginxInstalled
                          ? lang === "vi"
                            ? "Chưa có site Nginx nào."
                            : "No Nginx sites."
                          : lang === "vi"
                          ? "VPS chưa cài Nginx."
                          : "Nginx not installed."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* RIGHT COLUMN: Selected Nginx Site Inspector */}
          <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-surface lg:col-span-6">
            {selectedSite ? (
              <>
                <div className="flex items-start justify-between gap-2 px-4 pb-2 pt-3.5">
                  <div>
                    <h2 className="text-sm font-semibold text-foreground">
                      {selectedSite.domains[0] || selectedSite.name}
                    </h2>
                    <div className="mt-0.5 font-mono-code text-[11px] text-muted">
                      {selectedSite.upstream
                        ? selectedSite.upstream.replace(/^https?:\/\//, "")
                        : selectedSite.configPath}
                    </div>
                  </div>
                  <button
                    onClick={async () => {
                      const ok = await useAppStore.getState().askConfirm({
                        title: lang === "vi" ? `Xóa ${selectedSite.name}?` : `Delete ${selectedSite.name}?`,
                        confirmLabel: t("common.delete"),
                        danger: true,
                      });
                      if (!ok) return;
                      await api.proxyDeleteSite(server.id, selectedSite.name);
                      await loadAll();
                    }}
                    className="cursor-pointer rounded-lg p-1.5 text-muted hover:bg-danger-bg hover:text-danger"
                    title={t("common.delete")}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>

                <div className="flex items-center gap-5 border-b border-border px-4 text-xs">
                  {(
                    [
                      ["config", "Config"],
                      ["ssl", "SSL"],
                      ["logs", "Logs"],
                      ["redirects", "Redirect"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      onClick={() => setDetailTab(id)}
                      className={`cursor-pointer border-b-2 py-2 font-medium transition ${
                        detailTab === id
                          ? "border-primary text-foreground"
                          : "border-transparent text-muted hover:text-foreground"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4">
                  {detailTab === "config" && (
                    <>
                      <div className="term-panel flex min-h-0 flex-1 overflow-auto rounded-lg font-mono-code text-xs">
                        <div className="select-none border-r border-white/10 px-2.5 py-3 text-right leading-5 text-muted">
                          {Array.from({ length: lineCount }, (_, i) => (
                            <div key={i}>{i + 1}</div>
                          ))}
                        </div>
                        <textarea
                          value={configDraft}
                          onChange={(e) => setConfigDraft(e.target.value)}
                          spellCheck={false}
                          className="min-h-full flex-1 resize-none bg-transparent p-3 leading-5 text-[#e6edf3] focus:outline-none"
                        />
                      </div>

                      <div className="flex shrink-0 items-center justify-end gap-2">
                        <button
                          onClick={() => void handleTestReload()}
                          disabled={testingConfig}
                          className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs font-medium"
                        >
                          {t("proxy.testConfig")}
                        </button>
                        <button
                          onClick={() => void handleSaveAndReload()}
                          disabled={savingConfig}
                          className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
                        >
                          {savingConfig && <Loader2 className="size-3.5 animate-spin" />}
                          {t("proxy.saveReload")}
                        </button>
                      </div>
                    </>
                  )}

                  {detailTab === "ssl" && (
                    <div className="space-y-4 overflow-y-auto">
                      <div className="space-y-2.5 rounded-xl bg-background p-3.5">
                        <div className="text-xs font-medium text-foreground">
                          Certbot (Let&apos;s Encrypt)
                        </div>
                        <div className="flex gap-2">
                          <input
                            type="email"
                            value={sslEmail}
                            onChange={(e) => setSslEmail(e.target.value)}
                            placeholder="Email"
                            className="np-input h-8 flex-1 rounded-lg px-2.5 text-xs"
                          />
                          <button
                            onClick={() =>
                              void handleIssueSsl(selectedSite.domains[0] || selectedSite.name)
                            }
                            disabled={issuingSsl}
                            className="np-btn-primary h-8 cursor-pointer rounded-lg px-3 text-xs font-medium"
                          >
                            {issuingSsl ? "..." : lang === "vi" ? "Cấp SSL" : "Issue SSL"}
                          </button>
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-foreground">Certificates</span>
                          <button
                            onClick={async () => {
                              await api.proxyRenewSsl(server.id);
                              await loadAll();
                              pushToast("success", "Renewed.");
                            }}
                            className="np-btn h-7 cursor-pointer rounded-lg px-2.5 text-xs"
                          >
                            Renew
                          </button>
                        </div>
                        {(overview?.certificates ?? []).map((cert) => (
                          <div
                            key={cert.name}
                            className="flex items-center justify-between rounded-lg bg-background p-3 text-xs"
                          >
                            <div>
                              <div className="font-mono-code text-foreground">{cert.name}</div>
                              <div className="mt-0.5 text-[11px] text-muted">{cert.expiryDate}</div>
                            </div>
                            <StatusBadge tone="success">{cert.daysRemaining}d</StatusBadge>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {detailTab === "logs" && (
                    <pre className="term-panel flex-1 overflow-auto whitespace-pre-wrap rounded-lg p-3 font-mono-code text-[11px]">
                      {accessLogs || "..."}
                    </pre>
                  )}

                  {detailTab === "redirects" && (
                    <div className="space-y-2 rounded-xl bg-background p-3.5 text-xs text-muted">
                      <div className="font-medium text-foreground">HTTP → HTTPS</div>
                      <code className="block font-mono-code text-foreground">
                        return 301 https://$host$request_uri;
                      </code>
                    </div>
                  )}

                  <div className="flex shrink-0 items-center gap-1.5 rounded-lg bg-background px-3 py-2 text-[11px] text-muted">
                    <Lock className="size-3" />
                    {matchingCert
                      ? `Let's Encrypt · ${matchingCert.expiryDate}`
                      : selectedSite.sslEnabled
                      ? "TLS enabled"
                      : "HTTP only"}
                  </div>
                </div>
              </>
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-muted">
                {lang === "vi" ? "Chọn một site bên trái." : "Select a site on the left."}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Cloudflare Token Modal */}
      {cfTokenModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setCfTokenModalOpen(false)}
        >
          <form
            onSubmit={(e) => void handleCfSetupToken(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-border bg-surface p-5 shadow-modal"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">
                {lang === "vi" ? "Gắn Cloudflare Tunnel Token" : "Cloudflare Tunnel Token"}
              </h3>
              <button
                type="button"
                onClick={() => setCfTokenModalOpen(false)}
                className="cursor-pointer rounded-lg p-1 text-muted hover:bg-item-hover hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
            <textarea
              rows={3}
              required
              autoFocus
              value={cfToken}
              onChange={(e) => setCfToken(e.target.value)}
              placeholder="eyJhIjoi... hoặc cloudflared service install eyJ..."
              className="np-input w-full rounded-lg p-2.5 font-mono-code text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCfTokenModalOpen(false)}
                className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs font-medium"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={cfBusy === "token"}
                className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
              >
                {cfBusy === "token" && <Loader2 className="size-3.5 animate-spin" />}
                <span>{lang === "vi" ? "Lưu & Chạy" : "Install & Run"}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Nginx Website Modal */}
      {addOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setAddOpen(false)}
        >
          <form
            onSubmit={(e) => void handleCreateSite(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-border bg-surface p-5 shadow-modal"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">{t("proxy.addWebsite")}</h3>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="cursor-pointer rounded-lg p-1 text-muted hover:bg-item-hover hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs text-muted">Domain</label>
                <input
                  type="text"
                  required
                  value={newDomain}
                  onChange={(e) => setNewDomain(e.target.value)}
                  placeholder="app.example.com"
                  className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted">Upstream</label>
                <input
                  type="text"
                  required
                  value={newUpstream}
                  onChange={(e) => setNewUpstream(e.target.value)}
                  placeholder="http://127.0.0.1:8080"
                  className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs text-muted">Max Body (MB)</label>
                  <input
                    type="number"
                    value={newMaxBody}
                    onChange={(e) => setNewMaxBody(e.target.value)}
                    className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
                  />
                </div>
                <label className="flex cursor-pointer items-center gap-2 pt-5 text-xs text-foreground">
                  <input
                    type="checkbox"
                    checked={newWebsocket}
                    onChange={(e) => setNewWebsocket(e.target.checked)}
                    className="rounded"
                  />
                  WebSocket
                </label>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs font-medium"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={creating}
                className="np-btn-primary h-8 cursor-pointer rounded-lg px-3.5 text-xs font-medium"
              >
                {creating ? "..." : t("common.save")}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
