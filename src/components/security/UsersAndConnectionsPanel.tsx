import React, { useCallback, useEffect, useState } from "react";
import {
  Ban,
  KeyRound,
  Loader2,
  Network,
  RefreshCw,
  Save,
  Shield,
  Users,
  X,
} from "lucide-react";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type { ActiveConnectionGroup, UsersAndSshOverview } from "../../lib/types";
import { useAppStore } from "../../stores/appStore";
import { StatusBadge } from "../ui/Primitives";

interface Props {
  serverId: string;
  mode: "connections" | "users";
}

export const UsersAndConnectionsPanel: React.FC<Props> = ({ serverId, mode }) => {
  const { lang, safeMode, pushToast, askConfirm } = useAppStore();

  // Active Connections (DDoS)
  const [conns, setConns] = useState<ActiveConnectionGroup[]>([]);
  const [loadingConns, setLoadingConns] = useState(false);

  // Users & SSHD Hardening
  const [overview, setOverview] = useState<UsersAndSshOverview | null>(null);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [sshPort, setSshPort] = useState("22");
  const [permitRoot, setPermitRoot] = useState("prohibit-password");
  const [passAuth, setPassAuth] = useState(true);
  const [savingSshd, setSavingSshd] = useState(false);

  // authorized_keys editor modal
  const [keysModal, setKeysModal] = useState<{ username: string; content: string } | null>(null);
  const [savingKeys, setSavingKeys] = useState(false);

  const loadConns = useCallback(async () => {
    setLoadingConns(true);
    try {
      const list = await api.securityListConnections(serverId);
      setConns(list);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoadingConns(false);
    }
  }, [serverId, pushToast]);

  const loadUsers = useCallback(async () => {
    setLoadingUsers(true);
    try {
      const ov = await api.securityUsersOverview(serverId);
      setOverview(ov);
      setSshPort(String(ov.sshd.port || 22));
      setPermitRoot(
        ["yes", "no", "prohibit-password"].includes(ov.sshd.permitRootLogin)
          ? ov.sshd.permitRootLogin
          : "prohibit-password"
      );
      setPassAuth(ov.sshd.passwordAuthentication.toLowerCase() !== "no");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoadingUsers(false);
    }
  }, [serverId, pushToast]);

  useEffect(() => {
    if (mode === "connections") void loadConns();
    else void loadUsers();
  }, [mode, loadConns, loadUsers]);

  const handleBlockIpUfw = async (ip: string) => {
    const ok = await askConfirm({
      title: lang === "vi" ? `Chặn IP ${ip} trên UFW?` : `Block ${ip} in UFW?`,
      message:
        lang === "vi"
          ? `Thêm luật DENY từ ${ip} vào tất cả cổng.`
          : `Adds a UFW DENY rule for incoming traffic from ${ip}.`,
      confirmLabel: lang === "vi" ? "Chặn IP" : "Block IP",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.securityUfwAddRule(serverId, {
        action: "deny",
        port: "1:65535",
        protocol: "any",
        fromIp: ip,
        comment: "Hostdeck DDoS block",
        antiLockout: false,
      });
      pushToast("success", lang === "vi" ? `Đã chặn ${ip} trên UFW.` : `Blocked ${ip} in UFW.`);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleOpenKeys = async (username: string) => {
    try {
      const content = await api.securityGetAuthorizedKeys(serverId, username);
      setKeysModal({ username, content });
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleSaveKeys = async () => {
    if (!keysModal) return;
    if (safeMode) {
      pushToast("warning", lang === "vi" ? "Safe Mode đang chặn ghi authorized_keys." : "Safe Mode blocked save.");
      return;
    }
    setSavingKeys(true);
    try {
      const msg = await api.securitySaveAuthorizedKeys(
        serverId,
        keysModal.username,
        keysModal.content
      );
      pushToast("success", msg);
      setKeysModal(null);
      await loadUsers();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setSavingKeys(false);
    }
  };

  const handleSaveSshd = async (e: React.FormEvent) => {
    e.preventDefault();
    const portNum = Number(sshPort) || 22;
    const ok = await askConfirm({
      title: lang === "vi" ? "Áp dụng cấu hình SSHD mới?" : "Apply SSHD hardening?",
      message:
        lang === "vi"
          ? `Port=${portNum}, PermitRootLogin=${permitRoot}, PasswordAuthentication=${passAuth ? "yes" : "no"}. Tự mở cổng mới trên UFW và kiểm tra sshd -t trước khi reload.`
          : `Port=${portNum}, PermitRootLogin=${permitRoot}, PasswordAuthentication=${passAuth ? "yes" : "no"}. Opens UFW port first & validates via sshd -t.`,
      confirmLabel: lang === "vi" ? "Áp dụng" : "Apply",
      danger: true,
    });
    if (!ok) return;
    setSavingSshd(true);
    try {
      const msg = await api.securityApplySshdHardening(serverId, portNum, permitRoot, passAuth);
      pushToast("success", msg);
      await loadUsers();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setSavingSshd(false);
    }
  };

  if (mode === "connections") {
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <Network className="size-3.5 text-primary" />
            <span>
              {lang === "vi" ? "IP đang kết nối nhiều nhất" : "Top Active Remote IPs"} ({conns.length})
            </span>
          </div>
          <button
            type="button"
            disabled={loadingConns}
            onClick={() => void loadConns()}
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          >
            <RefreshCw className={`size-3.5 ${loadingConns ? "animate-spin" : ""}`} />
            <span>{lang === "vi" ? "Quét lại" : "Refresh"}</span>
          </button>
        </div>

        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full text-xs">
            <thead className="border-b border-border text-[11px] text-muted">
              <tr>
                <th className="py-2.5 pl-4 text-left font-medium">Remote IP</th>
                <th className="py-2.5 text-right font-medium">{lang === "vi" ? "Số kết nối" : "Connections"}</th>
                <th className="py-2.5 pl-4 text-left font-medium">{lang === "vi" ? "Cổng đích" : "Target Ports"}</th>
                <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Trạng thái" : "States"}</th>
                <th className="py-2.5 pr-4 text-right font-medium">{lang === "vi" ? "Thao tác" : "Action"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {conns.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-muted">
                    {loadingConns
                      ? lang === "vi"
                        ? "Đang quét ss -ntu..."
                        : "Scanning ss -ntu..."
                      : lang === "vi"
                        ? "Không có kết nối ngoài nào."
                        : "No external connections found."}
                  </td>
                </tr>
              ) : (
                conns.map((c) => (
                  <tr key={c.remoteIp} className="hover:bg-item-hover">
                    <td className="py-2.5 pl-4 font-mono-code text-foreground">{c.remoteIp}</td>
                    <td className="py-2.5 text-right font-mono-code font-semibold tabular-nums">
                      <StatusBadge tone={c.count >= 50 ? "error" : c.count >= 15 ? "warning" : "neutral"}>
                        {c.count}
                      </StatusBadge>
                    </td>
                    <td className="py-2.5 pl-4 font-mono-code text-muted">
                      {c.localPorts.map((p) => `:${p}`).join(", ") || "—"}
                    </td>
                    <td className="py-2.5 font-mono-code text-[11px] text-muted">
                      {c.states.join(", ")}
                    </td>
                    <td className="py-2.5 pr-4 text-right">
                      <button
                        type="button"
                        onClick={() => void handleBlockIpUfw(c.remoteIp)}
                        className="np-btn-danger inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-[11px] font-medium"
                      >
                        <Ban className="size-3" />
                        <span>{lang === "vi" ? "Chặn UFW" : "Block UFW"}</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* SSHD Hardening Card */}
      <form
        onSubmit={(e) => void handleSaveSshd(e)}
        className="space-y-3 rounded-xl border border-border bg-surface p-4"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <Shield className="size-3.5 text-primary" />
            <span>SSHD Hardening (/etc/ssh/sshd_config)</span>
          </div>
          <button
            type="button"
            disabled={loadingUsers}
            onClick={() => void loadUsers()}
            className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs"
          >
            <RefreshCw className={`size-3 ${loadingUsers ? "animate-spin" : ""}`} />
            <span>{lang === "vi" ? "Làm mới" : "Refresh"}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-4 items-end">
          <div>
            <label className="mb-1 block text-[11px] text-muted">SSH Port</label>
            <input
              type="number"
              min={1}
              max={65535}
              value={sshPort}
              onChange={(e) => setSshPort(e.target.value)}
              className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-muted">PermitRootLogin</label>
            <select
              value={permitRoot}
              onChange={(e) => setPermitRoot(e.target.value)}
              className="np-input h-9 w-full rounded-lg px-2.5 text-xs"
            >
              <option value="prohibit-password">prohibit-password (Key only)</option>
              <option value="no">no (Disable root)</option>
              <option value="yes">yes</option>
            </select>
          </div>
          <label className="flex h-9 cursor-pointer items-center gap-2 rounded-lg bg-background px-3 text-xs text-foreground">
            <input
              type="checkbox"
              checked={passAuth}
              onChange={(e) => setPassAuth(e.target.checked)}
              className="rounded accent-primary"
            />
            <span>PasswordAuthentication</span>
          </label>
          <button
            type="submit"
            disabled={savingSshd}
            className="np-btn-primary inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          >
            {savingSshd ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
            <span>{lang === "vi" ? "Áp dụng (sshd -t)" : "Apply (sshd -t)"}</span>
          </button>
        </div>
      </form>

      {/* Linux Users Table */}
      <div className="overflow-x-auto rounded-xl border border-border bg-surface">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-xs font-semibold text-foreground">
          <Users className="size-3.5 text-primary" />
          <span>{lang === "vi" ? "Tài khoản Linux" : "Linux Users"} ({overview?.users.length ?? 0})</span>
        </div>
        <table className="w-full text-xs">
          <thead className="border-b border-border text-[11px] text-muted">
            <tr>
              <th className="py-2 pl-4 text-left font-medium">User</th>
              <th className="py-2 text-left font-medium">UID</th>
              <th className="py-2 text-left font-medium">Home</th>
              <th className="py-2 text-left font-medium">Sudo</th>
              <th className="py-2 text-right font-medium">SSH Keys</th>
              <th className="py-2 pr-4 text-right font-medium">{lang === "vi" ? "Thao tác" : "Action"}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {(overview?.users ?? []).map((u) => (
              <tr key={u.username} className="hover:bg-item-hover">
                <td className="py-2 pl-4 font-mono-code font-medium text-foreground">{u.username}</td>
                <td className="py-2 font-mono-code text-muted">{u.uid}</td>
                <td className="py-2 font-mono-code text-muted">{u.home}</td>
                <td className="py-2">
                  <StatusBadge tone={u.hasSudo ? "warning" : "neutral"}>
                    {u.hasSudo ? "sudo" : "user"}
                  </StatusBadge>
                </td>
                <td className="py-2 text-right font-mono-code text-foreground">{u.authKeysCount}</td>
                <td className="py-2 pr-4 text-right">
                  <button
                    type="button"
                    onClick={() => void handleOpenKeys(u.username)}
                    className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-[11px]"
                  >
                    <KeyRound className="size-3" />
                    <span>authorized_keys</span>
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Recent Logins */}
      {overview && overview.recentLogins.length > 0 && (
        <div className="space-y-2 rounded-xl border border-border bg-surface p-4">
          <div className="text-xs font-semibold text-foreground">
            {lang === "vi" ? "Lịch sử đăng nhập gần nhất (last)" : "Recent SSH Logins (last)"}
          </div>
          <pre className="term-panel max-h-44 overflow-auto rounded-lg p-3 font-mono-code text-[11px] text-[#e6edf3]">
            {overview.recentLogins.join("\n")}
          </pre>
        </div>
      )}

      {/* authorized_keys Editor Modal */}
      {keysModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setKeysModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-surface-overlay shadow-modal"
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-3">
              <span className="font-mono-code text-xs font-semibold text-foreground">
                {keysModal.username} · ~/.ssh/authorized_keys
              </span>
              <button
                type="button"
                onClick={() => setKeysModal(null)}
                className="cursor-pointer rounded p-1 text-muted hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="p-4">
              <textarea
                rows={10}
                value={keysModal.content}
                onChange={(e) => setKeysModal({ ...keysModal, content: e.target.value })}
                placeholder="ssh-ed25519 AAAA... user@host"
                className="np-input w-full rounded-lg p-3 font-mono-code text-[11px]"
              />
            </div>
            <div className="flex justify-end gap-2 border-t border-border bg-surface px-5 py-3">
              <button
                type="button"
                onClick={() => setKeysModal(null)}
                className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs"
              >
                {lang === "vi" ? "Hủy" : "Cancel"}
              </button>
              <button
                type="button"
                disabled={savingKeys}
                onClick={() => void handleSaveKeys()}
                className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
              >
                {savingKeys ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
                <span>{lang === "vi" ? "Lưu khóa" : "Save"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
