import React, { useCallback, useEffect, useState } from "react";
import { Globe, Loader2, Network, RefreshCw, Save } from "lucide-react";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type { CaddyOverview, VpnOverview } from "../../lib/types";
import { useAppStore } from "../../stores/appStore";
import { StatusBadge } from "../ui/Primitives";

interface Props {
  serverId: string;
  mode: "caddy" | "vpn";
}

export const CaddyVpnPanel: React.FC<Props> = ({ serverId, mode }) => {
  const { lang, safeMode, pushToast } = useAppStore();

  const [caddy, setCaddy] = useState<CaddyOverview | null>(null);
  const [caddyDraft, setCaddyDraft] = useState("");
  const [vpn, setVpn] = useState<VpnOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (mode === "caddy") {
        const ov = await api.caddyOverview(serverId);
        setCaddy(ov);
        setCaddyDraft(ov.caddyfile);
      } else {
        const ov = await api.vpnOverview(serverId);
        setVpn(ov);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [serverId, mode, pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveCaddy = async () => {
    if (safeMode) {
      pushToast("warning", lang === "vi" ? "Safe Mode đang chặn lưu Caddyfile." : "Safe Mode blocked save.");
      return;
    }
    setSaving(true);
    try {
      const msg = await api.caddySaveConfig(serverId, caddyDraft);
      pushToast("success", msg);
      await load();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (mode === "caddy") {
    return (
      <div className="flex-1 space-y-4 overflow-y-auto p-4 lg:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Globe className="size-4 text-primary" />
            <span className="text-sm font-semibold text-foreground">Caddy</span>
            {caddy && (
              <StatusBadge tone={caddy.running ? "success" : caddy.installed ? "warning" : "neutral"}>
                {caddy.running ? "Online" : caddy.installed ? "Stopped" : lang === "vi" ? "Chưa cài" : "Not installed"}
              </StatusBadge>
            )}
            {caddy?.version && <span className="font-mono-code text-xs text-muted">{caddy.version}</span>}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void load()}
              className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs"
            >
              <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>{lang === "vi" ? "Làm mới" : "Refresh"}</span>
            </button>
            {caddy?.installed && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveCaddy()}
                className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
              >
                {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
                <span>{lang === "vi" ? "Kiểm tra & Reload" : "Validate & Reload"}</span>
              </button>
            )}
          </div>
        </div>

        {caddy && !caddy.installed ? (
          <div className="rounded-xl border border-border bg-surface py-12 text-center text-xs text-muted">
            {lang === "vi" ? "Caddy chưa được cài đặt trên VPS này." : "Caddy is not installed on this server."}
          </div>
        ) : (
          <div className="space-y-2 rounded-xl border border-border bg-surface p-4">
            <div className="font-mono-code text-xs text-muted">{caddy?.configPath || "/etc/caddy/Caddyfile"}</div>
            <textarea
              rows={18}
              value={caddyDraft}
              onChange={(e) => setCaddyDraft(e.target.value)}
              className="term-panel w-full rounded-lg p-3 font-mono-code text-xs leading-relaxed text-[#e6edf3] focus:outline-none"
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex-1 space-y-4 overflow-y-auto p-4 lg:p-5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Network className="size-4 text-primary" />
          <span className="text-sm font-semibold text-foreground">Tailscale &amp; WireGuard</span>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void load()}
          className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs"
        >
          <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>{lang === "vi" ? "Làm mới" : "Refresh"}</span>
        </button>
      </div>

      {/* Tailscale Card */}
      <div className="overflow-hidden rounded-xl border border-border bg-surface">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-foreground">Tailscale</span>
            <StatusBadge
              tone={
                vpn?.tailscaleState === "Running"
                  ? "success"
                  : vpn?.tailscaleInstalled
                    ? "warning"
                    : "neutral"
              }
            >
              {vpn?.tailscaleInstalled ? vpn.tailscaleState : lang === "vi" ? "Chưa cài" : "Not installed"}
            </StatusBadge>
          </div>
          {vpn?.tailscaleSelfIp && (
            <span className="font-mono-code text-xs text-primary">{vpn.tailscaleSelfIp}</span>
          )}
        </div>

        {vpn && vpn.tailscalePeers.length > 0 ? (
          <table className="w-full text-xs">
            <thead className="border-b border-border text-[11px] text-muted">
              <tr>
                <th className="py-2 pl-4 text-left font-medium">Peer</th>
                <th className="py-2 text-left font-medium">Tailnet IP</th>
                <th className="py-2 text-left font-medium">OS</th>
                <th className="py-2 text-left font-medium">Relay</th>
                <th className="py-2 pr-4 text-right font-medium">{lang === "vi" ? "Trạng thái" : "State"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {vpn.tailscalePeers.map((p) => (
                <tr key={`${p.name}-${p.ip}`} className="hover:bg-item-hover">
                  <td className="py-2 pl-4 font-medium text-foreground">{p.name}</td>
                  <td className="py-2 font-mono-code text-muted">{p.ip}</td>
                  <td className="py-2 text-muted">{p.os || "—"}</td>
                  <td className="py-2 font-mono-code text-muted">{p.relay || "direct"}</td>
                  <td className="py-2 pr-4 text-right">
                    <StatusBadge tone={p.online ? "success" : "neutral"}>
                      {p.online ? "Online" : "Offline"}
                    </StatusBadge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="py-8 text-center text-xs text-muted">
            {lang === "vi" ? "Không có peer Tailscale nào." : "No Tailscale peers."}
          </div>
        )}
      </div>

      {/* WireGuard Card */}
      <div className="space-y-2 rounded-xl border border-border bg-surface p-4">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-foreground">WireGuard</span>
          <StatusBadge tone={vpn?.wireguardInstalled ? "primary" : "neutral"}>
            {vpn?.wireguardInstalled ? "Installed" : lang === "vi" ? "Chưa cài" : "Not installed"}
          </StatusBadge>
        </div>
        {vpn?.wireguardSummary ? (
          <pre className="term-panel max-h-60 overflow-auto rounded-lg p-3 font-mono-code text-[11px] text-[#e6edf3]">
            {vpn.wireguardSummary}
          </pre>
        ) : (
          <div className="text-xs text-muted">
            {lang === "vi" ? "Không có interface WireGuard đang chạy." : "No active WireGuard interface."}
          </div>
        )}
      </div>
    </div>
  );
};
