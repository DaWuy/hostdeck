import React, { useCallback, useEffect, useState } from "react";
import {
  Shield,
  ArrowDownLeft,
  ArrowUpRight,
  Ban,
  RefreshCw,
  Plus,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  Plug,
  Loader2,
  X,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import { PortsView } from "../ports/PortsView";
import { SshKeysView } from "../keys/SshKeysView";
import { UsersAndConnectionsPanel } from "./UsersAndConnectionsPanel";
import type {
  Fail2BanStatus,
  SecurityAuditReport,
  UfwStatus,
} from "../../lib/types";

export const SecurityView: React.FC = () => {
  const { servers, selectedServerId, hideIps, setHostKeyPrompt, refreshServers, pushToast } =
    useAppStore();
  const { t, lang } = useT();
  const server = servers.find((s) => s.id === selectedServerId) ?? null;

  const [tab, setTab] = useState<
    "rules" | "ports" | "fail2ban" | "connections" | "users" | "keys" | "audit"
  >("rules");
  const [ufw, setUfw] = useState<UfwStatus | null>(null);
  const [f2b, setF2b] = useState<Fail2BanStatus | null>(null);
  const [audit, setAudit] = useState<SecurityAuditReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);

  // 60s auto-rollback timer banner
  const [rollbackToken, setRollbackToken] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(0);

  // Add Rule Modal
  const [addOpen, setAddOpen] = useState(false);
  const [ruleAction, setRuleAction] = useState<"allow" | "deny" | "limit">("allow");
  const [rulePort, setRulePort] = useState("443");
  const [ruleProto, setRuleProto] = useState<"tcp" | "udp" | "any">("tcp");
  const [ruleFrom, setRuleFrom] = useState("any");
  const [ruleComment, setRuleComment] = useState("");
  const [antiLockout, setAntiLockout] = useState(true);
  const [addingRule, setAddingRule] = useState(false);

  // Fail2ban quick ban
  const [banJail, setBanJail] = useState("sshd");
  const [banIp, setBanIp] = useState("");

  const loadAll = useCallback(async () => {
    if (!server?.connected) return;
    setLoading(true);
    try {
      const [uRes, fRes] = await Promise.all([
        api.securityUfwStatus(server.id),
        api.securityFail2banStatus(server.id),
      ]);
      setUfw(uRes);
      setF2b(fRes);
      if (fRes.jails[0]?.name) setBanJail(fRes.jails[0].name);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [server, pushToast]);

  useEffect(() => {
    if (server?.connected) {
      void loadAll();
    } else {
      setUfw(null);
      setF2b(null);
      setAudit(null);
    }
  }, [server?.id, server?.connected, loadAll]);

  useEffect(() => {
    if (tab === "audit" && server?.connected && !audit) {
      void api.securityRunAudit(server.id).then(setAudit).catch(() => {});
    }
  }, [tab, server?.id, server?.connected, audit]);

  useEffect(() => {
    if (!rollbackToken || countdown <= 0) return;
    const t = window.setInterval(() => {
      setCountdown((c) => {
        if (c <= 1) {
          setRollbackToken(null);
          void loadAll();
          return 0;
        }
        return c - 1;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [rollbackToken, countdown, loadAll]);

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server) return;
    setAddingRule(true);
    try {
      const res = await api.securityUfwAddRule(server.id, {
        action: ruleAction,
        port: rulePort.trim(),
        protocol: ruleProto,
        fromIp: ruleFrom.trim() || "any",
        comment: ruleComment.trim(),
        antiLockout,
      });
      setAddOpen(false);
      setRuleComment("");
      await loadAll();
      if (res.rollbackToken) {
        setRollbackToken(res.rollbackToken);
        setCountdown(res.rollbackSecs || 60);
      }
      pushToast("success", res.message);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setAddingRule(false);
    }
  };

  const handleConfirmKeep = async () => {
    if (!server || !rollbackToken) return;
    try {
      await api.securityUfwConfirmKeep(server.id, rollbackToken);
      setRollbackToken(null);
      setCountdown(0);
      pushToast("success", "Firewall rule confirmed and saved.");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleDeleteRule = async (num: number) => {
    if (!server) return;
    if (
      !(await useAppStore.getState().askConfirm({
        title: `Xóa luật UFW #${num}?`,
        confirmLabel: "Xóa",
        danger: true,
      }))
    ) return;
    try {
      await api.securityUfwDeleteRule(server.id, num);
      await loadAll();
      pushToast("success", `Deleted rule #${num}.`);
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
        Select a server from the sidebar.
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

  const totalBanned = (f2b?.jails ?? []).reduce((sum, j) => sum + j.currentlyBanned, 0);
  const sshdJail = (f2b?.jails ?? []).find((j) => j.name === "sshd") ?? f2b?.jails[0] ?? null;

  return (
    <div className="h-full flex flex-col p-5 gap-4 overflow-y-auto">
      {/* Header matching Screenshot 6 */}
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-base font-semibold text-foreground">{t("fw.title")}</h1>
            {ufw && (
              <span
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                  ufw.active
                    ? "bg-success-bg text-success"
                    : "bg-danger-bg text-danger"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    ufw.active ? "bg-emerald-400" : "bg-red-400"
                  }`}
                />
                {ufw.active ? t("fw.active") : t("fw.inactive")}
              </span>
            )}
          </div>
          <div className="text-xs text-muted mt-0.5">
            {server.name} · {server.groupName}
            {!hideIps ? ` (${server.host})` : ""} · {server.osInfo || "Linux"}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => void loadAll()}
            disabled={loading}
            className="px-3 py-1.5 rounded-md text-xs font-medium np-btn flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            {t("fw.reload")}
          </button>
          <button
            onClick={() => setAddOpen(true)}
            className="px-3 py-1.5 rounded-md text-xs font-medium np-btn-primary flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            {t("fw.addRule")}
          </button>
        </div>
      </div>

      {/* 60s Auto-Rollback Confirmation Banner */}
      {rollbackToken && countdown > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-warning-bg px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-warning">
            <AlertTriangle className="size-4 shrink-0 text-warning" />
            <span>
              {lang === "vi" ? (
                <>
                  Tự hoàn tác sau <strong className="font-mono-code">{countdown}s</strong> nếu không xác nhận.
                </>
              ) : (
                <>
                  Auto-reverts in <strong className="font-mono-code">{countdown}s</strong> unless confirmed.
                </>
              )}
            </span>
          </div>
          <button
            onClick={() => void handleConfirmKeep()}
            className="px-3 py-1 rounded-md text-xs font-medium np-btn-green cursor-pointer"
          >
            {lang === "vi" ? "Giữ luật này" : "Keep Rule Now"}
          </button>
        </div>
      )}

      {/* 4 Summary Cards matching Screenshot 6 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 shrink-0">
        <div className="bg-surface border border-border-strong rounded-lg p-4">
          <div className="flex items-center gap-1.5 text-[11px] text-muted">
            <Shield className="w-3.5 h-3.5 text-muted" />
            {t("fw.status")}
          </div>
          <div className="text-lg font-semibold text-foreground mt-2">
            {ufw?.active ? t("fw.active") : t("fw.inactive")}
          </div>
          <div className="text-[11px] text-muted mt-0.5">
            {ufw?.rules.length ?? 0} {lang === "vi" ? "luật đang áp dụng" : "rules applied"}
          </div>
        </div>

        <div className="bg-surface border border-border-strong rounded-lg p-4">
          <div className="flex items-center gap-1.5 text-[11px] text-muted">
            <ArrowDownLeft className="w-3.5 h-3.5 text-muted" />
            {t("fw.incoming")}
          </div>
          <div className="text-lg font-semibold text-foreground mt-2 capitalize">
            {ufw?.defaultIncoming || "Deny"}
          </div>
          <div className="text-[11px] text-muted mt-0.5">IPv4 &amp; IPv6</div>
        </div>

        <div className="bg-surface border border-border-strong rounded-lg p-4">
          <div className="flex items-center gap-1.5 text-[11px] text-muted">
            <ArrowUpRight className="w-3.5 h-3.5 text-muted" />
            {t("fw.outgoing")}
          </div>
          <div className="text-lg font-semibold text-foreground mt-2 capitalize">
            {ufw?.defaultOutgoing || "Allow"}
          </div>
          <div className="text-[11px] text-muted mt-0.5">
            {lang === "vi" ? "Mọi giao diện" : "All interfaces"}
          </div>
        </div>

        <div className="bg-surface border border-border-strong rounded-lg p-4">
          <div className="flex items-center gap-1.5 text-[11px] text-muted">
            <Ban className="w-3.5 h-3.5 text-muted" />
            Fail2ban Jails
          </div>
          <div className="text-lg font-semibold text-foreground mt-2">
            {f2b?.jails.length ?? 0} {lang === "vi" ? "đang bật" : "Active"}
          </div>
          <div className="text-[11px] text-muted mt-0.5">
            {totalBanned} {lang === "vi" ? "IP đang chặn" : "IPs currently banned"}
          </div>
        </div>
      </div>

      {/* Sub-Tabs matching Screenshot 6 */}
      <div className="border-b border-border flex items-center gap-6 text-xs shrink-0">
        {(
          [
            ["rules", t("fw.tabRules")],
            ["ports", t("fw.tabPorts")],
            ["fail2ban", t("fw.tabFail2ban")],
            ["connections", lang === "vi" ? "Kết nối (DDoS)" : "Connections"],
            ["users", lang === "vi" ? "User & SSHD" : "Users & SSHD"],
            ["keys", t("fw.tabKeys")],
            ["audit", t("fw.tabAudit")],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`pb-2.5 border-b-2 font-medium transition cursor-pointer ${
              tab === id
                ? "border-primary text-foreground"
                : "border-transparent text-muted hover:text-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tab 1: Firewall Rules Table matching Screenshot 6 */}
      {tab === "rules" && (
        <div className="flex flex-col gap-3.5 flex-1 min-h-0">
          <div className="bg-surface border border-border-strong rounded-lg overflow-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border text-[11px] text-muted">
                  <th className="py-2.5 pl-4 pr-3 font-medium">#</th>
                  <th className="py-2.5 pr-3 font-medium">Port / Protocol</th>
                  <th className="py-2.5 pr-3 font-medium">Action</th>
                  <th className="py-2.5 pr-3 font-medium">Direction</th>
                  <th className="py-2.5 pr-3 font-medium">Source</th>
                  <th className="py-2.5 pr-3 font-medium">Comment</th>
                  <th className="py-2.5 pr-3 font-medium">Status</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-xs">
                {(ufw?.rules ?? []).map((r) => {
                  const isAllow = r.action.toUpperCase().includes("ALLOW");
                  const isLimit = r.action.toUpperCase().includes("LIMIT");
                  return (
                    <tr key={r.number} className="hover:bg-surface-hover">
                      <td className="py-2.5 pl-4 pr-3 font-mono-code text-muted">
                        {r.number}
                      </td>
                      <td className="py-2.5 pr-3 font-mono-code text-foreground">{r.to}</td>
                      <td className="py-2.5 pr-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase ${
                            isAllow
                              ? "bg-success-bg text-success"
                              : isLimit
                              ? "bg-warning-bg text-warning"
                              : "bg-danger-bg text-danger"
                          }`}
                        >
                          {r.action.split(" ")[0]}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3 font-mono-code text-muted">IN</td>
                      <td className="py-2.5 pr-3 font-mono-code text-foreground">{r.from}</td>
                      <td className="py-2.5 pr-3 text-muted">{r.comment || "—"}</td>
                      <td className="py-2.5 pr-3">
                        <span className="inline-flex w-8 h-4 rounded-full bg-emerald-500 p-0.5 items-center justify-end">
                          <span className="w-3 h-3 rounded-full bg-white" />
                        </span>
                      </td>
                      <td className="py-2.5 pr-4 text-right">
                        <button
                          onClick={() => void handleDeleteRule(r.number)}
                          className="inline-flex items-center gap-1 text-muted hover:text-danger cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {(ufw?.rules.length ?? 0) === 0 && (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-xs text-muted">
                      No UFW rules found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Bottom Amber Fail2ban Alert Banner matching Screenshot 6 */}
          {sshdJail && (
            <div
              onClick={() => setTab("fail2ban")}
              className="px-4 py-2.5 rounded-lg bg-warning-bg border border-warning/30 flex items-center justify-between gap-3 text-xs text-warning/90 cursor-pointer hover:border-amber-500/50 transition"
            >
              <div className="flex items-center gap-2 truncate">
                <AlertTriangle className="w-4 h-4 text-warning shrink-0" />
                <span className="truncate">
                  Fail2ban: <strong className="font-mono-code">{sshdJail.name}</strong> jail ·{" "}
                  {sshdJail.currentlyBanned} banned now ({sshdJail.totalBanned} total)
                  {sshdJail.bannedIps[0] ? ` · Recent IP: ${sshdJail.bannedIps[0]}` : ""}
                </span>
              </div>
              <span className="text-[11px] text-warning shrink-0">Inspect →</span>
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Listening Ports */}
      {tab === "ports" && (
        <div className="-m-5 mt-0 flex-1 min-h-[420px]">
          <PortsView />
        </div>
      )}

      {/* Tab 3: Fail2ban */}
      {tab === "fail2ban" && (
        <div className="space-y-4">
          <div className="bg-surface border border-border-strong rounded-lg p-4 flex flex-wrap items-center gap-2.5">
            <select
              value={banJail}
              onChange={(e) => setBanJail(e.target.value)}
              className="px-2.5 py-1.5 rounded-md np-input text-xs font-mono-code"
            >
              {(f2b?.jails ?? []).map((j) => (
                <option key={j.name} value={j.name}>
                  {j.name}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={banIp}
              onChange={(e) => setBanIp(e.target.value)}
              placeholder="IP address to ban (e.g. 203.0.113.42)"
              className="w-64 px-2.5 py-1.5 rounded-md np-input text-xs font-mono-code"
            />
            <button
              onClick={async () => {
                if (!banIp.trim()) return;
                await api.securityFail2banAction(server.id, banJail, banIp.trim(), "ban");
                setBanIp("");
                await loadAll();
                pushToast("success", `Banned ${banIp.trim()} in ${banJail}.`);
              }}
              className="px-3 py-1.5 rounded-md text-xs font-medium np-btn-danger cursor-pointer"
            >
              Ban IP
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {(f2b?.jails ?? []).map((j) => (
              <div
                key={j.name}
                className="bg-surface border border-border-strong rounded-lg p-4 space-y-2.5"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-foreground font-mono-code">
                    {j.name}
                  </span>
                  <span className="text-[11px] text-muted">
                    {j.currentlyBanned} banned / {j.totalFailed} failed
                  </span>
                </div>
                {j.bannedIps.length === 0 ? (
                  <div className="text-xs text-muted">No banned IPs in this jail.</div>
                ) : (
                  <div className="space-y-1">
                    {j.bannedIps.map((ip) => (
                      <div
                        key={ip}
                        className="flex items-center justify-between px-2.5 py-1.5 rounded bg-background text-xs font-mono-code"
                      >
                        <span className="text-foreground">{ip}</span>
                        <button
                          onClick={async () => {
                            await api.securityFail2banAction(server.id, j.name, ip, "unban");
                            await loadAll();
                            pushToast("success", `Unbanned ${ip}.`);
                          }}
                          className="text-[11px] text-primary hover:text-primary cursor-pointer"
                        >
                          Unban
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab 4: SSH Keys */}
      {tab === "keys" && (
        <div className="-m-5 mt-0 flex-1 min-h-[420px]">
          <SshKeysView />
        </div>
      )}

      {/* Tab 5: Security Checks */}
      {tab === "audit" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-xs text-muted">
              {audit
                ? `Score: ${audit.score}/100 (Grade ${audit.grade}) · SSH Port ${audit.sshPort} · Failed logins: ${audit.failedLoginsRecent}`
                : "Running SSH & firewall configuration check..."}
            </div>
            <button
              onClick={async () => {
                const rep = await api.securityRunAudit(server.id);
                setAudit(rep);
              }}
              className="px-3 py-1 rounded-md text-xs np-btn cursor-pointer"
            >
              Re-run Check
            </button>
          </div>

          <div className="bg-surface border border-border-strong rounded-lg divide-y divide-border">
            {(audit?.checks ?? []).map((chk) => (
              <div key={chk.id} className="p-3.5 flex items-start justify-between gap-4 text-xs">
                <div className="flex items-start gap-2.5">
                  {chk.status === "pass" ? (
                    <CheckCircle2 className="w-4 h-4 text-success shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        chk.status === "critical" ? "text-danger" : "text-warning"
                      }`}
                    />
                  )}
                  <div>
                    <div className="font-medium text-foreground">{chk.title}</div>
                    <div className="text-muted mt-0.5">{chk.detail}</div>
                    {chk.status !== "pass" && chk.recommendation && (
                      <div className="text-[11px] text-muted mt-1">
                        Fix: {chk.recommendation}
                      </div>
                    )}
                  </div>
                </div>
                <span className="text-[10px] uppercase font-mono-code text-muted shrink-0">
                  {chk.category}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab: Active Connections & Users/SSHD */}
      {tab === "connections" && (
        <div className="flex-1 min-h-0 overflow-auto">
          <UsersAndConnectionsPanel serverId={server.id} mode="connections" />
        </div>
      )}
      {tab === "users" && (
        <div className="flex-1 min-h-0 overflow-auto">
          <UsersAndConnectionsPanel serverId={server.id} mode="users" />
        </div>
      )}

      {/* Add Firewall Rule Modal */}
      {addOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          onClick={() => setAddOpen(false)}
        >
          <form
            onSubmit={(e) => void handleAddRule(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-surface border border-border-strong rounded-lg p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">Add UFW Rule</h3>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="text-muted hover:text-foreground cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-muted mb-1">Action</label>
                <select
                  value={ruleAction}
                  onChange={(e) => setRuleAction(e.target.value as "allow" | "deny" | "limit")}
                  className="w-full px-2.5 py-1.5 rounded-md np-input text-xs"
                >
                  <option value="allow">ALLOW</option>
                  <option value="deny">DENY</option>
                  <option value="limit">LIMIT (Rate Limit)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-muted mb-1">Protocol</label>
                <select
                  value={ruleProto}
                  onChange={(e) => setRuleProto(e.target.value as "tcp" | "udp" | "any")}
                  className="w-full px-2.5 py-1.5 rounded-md np-input text-xs"
                >
                  <option value="tcp">TCP</option>
                  <option value="udp">UDP</option>
                  <option value="any">Any</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-muted mb-1">Port or Range</label>
                <input
                  type="text"
                  required
                  value={rulePort}
                  onChange={(e) => setRulePort(e.target.value)}
                  placeholder="443 or 8000:8100"
                  className="w-full px-2.5 py-1.5 rounded-md np-input text-xs font-mono-code"
                />
              </div>
              <div>
                <label className="block text-[11px] text-muted mb-1">Source IP / CIDR</label>
                <input
                  type="text"
                  value={ruleFrom}
                  onChange={(e) => setRuleFrom(e.target.value)}
                  placeholder="any or 10.0.0.0/24"
                  className="w-full px-2.5 py-1.5 rounded-md np-input text-xs font-mono-code"
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-muted mb-1">Comment</label>
              <input
                type="text"
                value={ruleComment}
                onChange={(e) => setRuleComment(e.target.value)}
                placeholder="e.g. HTTPS (Nginx)"
                className="w-full px-2.5 py-1.5 rounded-md np-input text-xs"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={antiLockout}
                onChange={(e) => setAntiLockout(e.target.checked)}
                className="rounded"
              />
              Auto-revert after 60s if SSH connection is lost
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="px-3 py-1.5 rounded-md text-xs np-btn cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={addingRule}
                className="px-4 py-1.5 rounded-md text-xs font-medium np-btn-primary cursor-pointer"
              >
                {addingRule ? "Applying..." : "Add Rule"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
