import React, { useEffect, useState } from "react";
import { X, Save, KeyRound, Lock, GitFork, Loader2, Trash2, FolderOpen } from "lucide-react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import type { AuthType, ServerRecord, UpsertServerInput } from "../../lib/types";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import { PrivateKeyFilePicker } from "../keys/PrivateKeyFilePicker";
import { CustomSelect } from "../ui/Primitives";

interface Props {
  initial?: ServerRecord | null;
  onClose: () => void;
}

export const ServerFormModal: React.FC<Props> = ({ initial, onClose }) => {
  const { servers, sshKeys, refreshServers, setSelectedServerId, deleteServerById, pushToast } =
    useAppStore();
  const { t, lang } = useT();

  const [name, setName] = useState(initial?.name ?? "");
  const [groupName, setGroupName] = useState(initial?.groupName ?? "Production");
  const [tagsText, setTagsText] = useState((initial?.tags ?? []).join(", "));
  const [host, setHost] = useState(initial?.host ?? "");
  const [port, setPort] = useState(String(initial?.port ?? 22));
  const [username, setUsername] = useState(initial?.username ?? "root");
  const [authType, setAuthType] = useState<AuthType>(initial?.authType ?? "password");
  const [password, setPassword] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [readingKey, setReadingKey] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [sshKeyId, setSshKeyId] = useState(initial?.sshKeyId ?? sshKeys[0]?.id ?? "");
  const [jumpServerId, setJumpServerId] = useState(initial?.jumpServerId ?? "");
  const [cloudflareTunnel, setCloudflareTunnel] = useState(initial?.cloudflareTunnel ?? false);
  const [cloudflaredPath, setCloudflaredPath] = useState(initial?.cloudflaredPath ?? "");
  const [choosingCloudflared, setChoosingCloudflared] = useState(false);
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sshPaste, setSshPaste] = useState("");

  const isWindows =
    typeof navigator !== "undefined" &&
    /Win/i.test(navigator.platform || navigator.userAgent);
  const cloudflaredBinName = isWindows ? "cloudflared.exe" : "cloudflared";

  const handleChooseCloudflared = async () => {
    setChoosingCloudflared(true);
    setError(null);
    try {
      const selected = await openFileDialog({
        title: lang === "vi" ? `Chọn ${cloudflaredBinName}` : `Choose ${cloudflaredBinName}`,
        multiple: false,
        directory: false,
        defaultPath: cloudflaredPath.trim() || undefined,
        ...(isWindows ? { filters: [{ name: "cloudflared", extensions: ["exe"] }] } : {}),
      });
      if (typeof selected === "string") setCloudflaredPath(selected);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setChoosingCloudflared(false);
    }
  };

  const handleParseSshPaste = async () => {
    const raw = sshPaste.trim();
    if (!raw) return;
    try {
      const parsed = await api.sshParseCommand(raw);
      if (!name.trim()) setName(parsed.name);
      setHost(parsed.host);
      setPort(String(parsed.port));
      setUsername(parsed.username);
      setSshPaste("");
      pushToast("info", lang === "vi" ? "Đã điền từ lệnh SSH." : "Filled from SSH command.");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const jumpCandidates = servers.filter((s) => s.id !== initial?.id);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const parsedPort = Number(port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setError(
        lang === "vi"
          ? "Cổng SSH phải nằm trong khoảng 1–65535."
          : "Port must be a valid number between 1 and 65535."
      );
      return;
    }

    const tags = tagsText
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);

    const payload: UpsertServerInput = {
      id: initial?.id ?? null,
      name: name.trim(),
      groupName: groupName.trim() || "Production",
      tags,
      host: host.trim(),
      port: cloudflareTunnel ? 22 : parsedPort,
      username: username.trim(),
      authType,
      password: authType === "password" && password ? password : null,
      privateKey: authType === "key" && privateKey.trim() ? privateKey.trim() : null,
      passphrase: authType === "key" && passphrase ? passphrase : null,
      sshKeyId: authType === "saved_key" ? sshKeyId || null : null,
      jumpServerId: cloudflareTunnel ? null : jumpServerId || null,
      cloudflareTunnel,
      cloudflaredPath: cloudflareTunnel ? cloudflaredPath.trim() || null : null,
      notes,
    };

    setBusy(true);
    try {
      const saved = await api.upsertServer(payload);
      await refreshServers();
      setSelectedServerId(saved.id);
      pushToast(
        "success",
        initial
          ? lang === "vi"
            ? `Đã cập nhật máy chủ "${saved.name}".`
            : `Updated server "${saved.name}".`
          : lang === "vi"
          ? `Đã thêm máy chủ "${saved.name}".`
          : `Added server "${saved.name}".`
      );
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const inputCls =
    "h-9 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted outline-hidden transition-colors focus:border-focus focus:bg-surface";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-3.5">
          <h2 className="text-sm font-semibold text-foreground">
            {initial
              ? lang === "vi"
                ? `Sửa ${initial.name}`
                : `Edit ${initial.name}`
              : t("dash.addServer")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close")}
            className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-item-hover hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 overflow-y-auto p-6">
          {!initial && (
            <div className="flex items-center gap-2 rounded-xl bg-background p-2">
              <input
                type="text"
                value={sshPaste}
                onChange={(e) => setSshPaste(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleParseSshPaste();
                  }
                }}
                placeholder={
                  lang === "vi"
                    ? "Dán nhanh: ssh root@1.2.3.4 -p 2222..."
                    : "Quick paste: ssh root@1.2.3.4 -p 2222..."
                }
                className="h-8 flex-1 bg-transparent px-2 font-mono-code text-xs text-foreground placeholder:text-muted outline-hidden"
              />
              <button
                type="button"
                onClick={() => void handleParseSshPaste()}
                disabled={!sshPaste.trim()}
                className="np-btn h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium disabled:opacity-40"
              >
                {lang === "vi" ? "Điền nhanh" : "Parse"}
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-foreground">
                {lang === "vi" ? "Tên hiển thị *" : "Display Name *"}
              </label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="vd: prod-sg-01"
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-foreground">
                {lang === "vi" ? "Nhóm / Môi trường" : "Group / Environment"}
              </label>
              <input
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="Production, Staging, DB..."
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-foreground">
              {lang === "vi" ? "Kiểu kết nối" : "Connection type"}
            </label>
            <CustomSelect
              value={cloudflareTunnel ? "cloudflare" : "direct"}
              onChange={(value) => {
                setCloudflareTunnel(value === "cloudflare");
                if (value === "cloudflare") {
                  setJumpServerId("");
                  setPort("22");
                }
              }}
              align="left"
              options={[
                { value: "direct", label: lang === "vi" ? "SSH trực tiếp / Jump Host" : "Direct SSH / Jump Host" },
                { value: "cloudflare", label: "Cloudflare Tunnel / Access" },
              ]}
            />
          </div>

          {cloudflareTunnel && (
            <div className="space-y-2 rounded-xl border border-border bg-background p-3">
              <p className="text-xs text-muted">
                {lang === "vi"
                  ? "Dùng hostname SSH; đăng nhập Access khi trình duyệt mở."
                  : "Use your SSH hostname; sign in to Access when the browser opens."}
              </p>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-foreground">
                  {lang === "vi" ? "File Cloudflared" : "Cloudflared file"}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    aria-label={lang === "vi" ? `Đường dẫn ${cloudflaredBinName}` : `${cloudflaredBinName} path`}
                    value={cloudflaredPath}
                    onChange={(e) => setCloudflaredPath(e.target.value)}
                    placeholder={lang === "vi" ? `Chọn file ${cloudflaredBinName} (tùy chọn)…` : `Choose ${cloudflaredBinName} (optional)…`}
                    className={`${inputCls} min-w-0 flex-1`}
                  />
                  <button
                    type="button"
                    disabled={busy || choosingCloudflared}
                    onClick={() => void handleChooseCloudflared()}
                    className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 text-sm text-foreground hover:bg-surface-hover disabled:opacity-50"
                  >
                    {choosingCloudflared ? <Loader2 className="size-4 animate-spin" /> : <FolderOpen className="size-4" />}
                    {lang === "vi" ? "Chọn file" : "Browse"}
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-12 sm:col-span-6">
              <label className="mb-1.5 block text-sm font-medium text-foreground">
                {cloudflareTunnel ? "Cloudflare SSH Hostname *" : lang === "vi" ? "Địa chỉ IP / Hostname *" : "Hostname / IP *"}
              </label>
              <input
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder={cloudflareTunnel ? "ssh.tenmien.com" : "128.199.64.12"}
                className={`${inputCls} font-mono-code`}
              />
            </div>
            <div className="col-span-5 sm:col-span-2">
              <label className="mb-1.5 block text-sm font-medium text-foreground">
                {lang === "vi" ? "Cổng *" : "Port *"}
              </label>
              <input
                required
                type="number"
                disabled={cloudflareTunnel}
                value={port}
                onChange={(e) => setPort(e.target.value)}
                className={`${inputCls} font-mono-code tabular-nums`}
              />
            </div>
            <div className="col-span-7 sm:col-span-4">
              <label className="mb-1.5 block text-sm font-medium text-foreground">
                {lang === "vi" ? "Tài khoản SSH *" : "SSH User *"}
              </label>
              <input
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="root"
                className={`${inputCls} font-mono-code`}
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-foreground">
              {lang === "vi" ? "Phương thức xác thực" : "Authentication Method"}
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {[
                { id: "password" as const, label: lang === "vi" ? "Mật khẩu" : "Password", icon: Lock },
                { id: "saved_key" as const, label: lang === "vi" ? "Khóa trong két" : "Vault SSH Key", icon: KeyRound },
                { id: "key" as const, label: "Private Key", icon: KeyRound },
              ].map((opt) => {
                const Icon = opt.icon;
                const active = authType === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setAuthType(opt.id)}
                    className={`flex h-10 cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 text-sm font-medium transition-colors ${
                      active
                        ? "border-focus bg-surface text-foreground ring-2 ring-focus"
                        : "border-border-strong bg-surface text-muted hover:bg-surface-hover hover:text-foreground"
                    }`}
                  >
                    <Icon className="size-4" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {authType === "password" && (
            <div>
              <label className="mb-1.5 block text-sm font-medium text-foreground">
                {lang === "vi" ? "Mật khẩu SSH" : "SSH Password"}{" "}
                <span className="font-normal text-muted">
                  {initial?.hasPassword
                    ? lang === "vi"
                      ? "(để trống nếu giữ mật khẩu cũ)"
                      : "(leave blank to keep stored)"
                    : "*"}
                </span>
              </label>
              <input
                type="password"
                required={!initial?.hasPassword}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className={inputCls}
              />
            </div>
          )}

          {authType === "saved_key" && (
            <div>
              <label className="mb-1.5 block text-sm font-medium text-foreground">
                {lang === "vi" ? "Chọn khóa SSH từ két" : "Select Key from Vault"}
              </label>
              {sshKeys.length === 0 ? (
                <div className="rounded-xl bg-warning-bg px-3.5 py-2.5 text-xs text-warning">
                  {lang === "vi"
                    ? "Chưa có khóa SSH nào trong két. Vào mục Khóa SSH để tạo khóa Ed25519 hoặc nhập sẵn."
                    : "No SSH keys in Vault yet. Go to SSH Keys to generate or import one."}
                </div>
              ) : (
                <CustomSelect
                  value={sshKeyId}
                  onChange={setSshKeyId}
                  align="left"
                  placeholder={lang === "vi" ? "Chọn khóa SSH..." : "Choose SSH key..."}
                  options={sshKeys.map((k) => ({
                    value: k.id,
                    label: `${k.name} (${k.keyType})`,
                  }))}
                />
              )}
            </div>
          )}

          {authType === "key" && (
            <div className="space-y-3">
              <PrivateKeyFilePicker
                lang={lang} reading={readingKey} disabled={busy}
                onReadingChange={setReadingKey} onError={setError}
                onLoaded={(content) => {
                  setPrivateKey(content);
                  pushToast("success", lang === "vi" ? "Đã đọc file private key." : "Private key file loaded.");
                }}
              />
              <div>
                <label className="mb-1.5 block text-sm font-medium text-foreground">
                  OpenSSH / PEM / PuTTY Private Key{" "}
                  <span className="font-normal text-muted">
                    {initial?.hasPrivateKey
                      ? lang === "vi"
                        ? "(để trống nếu giữ khóa cũ)"
                        : "(leave blank to keep stored)"
                      : "*"}
                  </span>
                </label>
                <textarea
                  rows={4}
                  required={!initial?.hasPrivateKey}
                  value={privateKey}
                  onChange={(e) => setPrivateKey(e.target.value)}
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  className="w-full rounded-xl border border-border-strong bg-surface p-3 font-mono-code text-xs text-foreground placeholder:text-muted outline-hidden focus:border-focus focus:ring-2 focus:ring-focus"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-foreground">
                  {lang === "vi" ? "Passphrase (không bắt buộc)" : "Key Passphrase (optional)"}
                </label>
                <input
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className={cloudflareTunnel ? "hidden" : ""}>
              <label className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-foreground">
                <GitFork className="size-4 text-muted" />
                <span>Jump Host / Bastion</span>
              </label>
              <CustomSelect
                value={jumpServerId}
                onChange={setJumpServerId}
                align="left"
                options={[
                  {
                    value: "",
                    label: lang === "vi" ? "Kết nối trực tiếp" : "Direct Connection",
                  },
                  ...jumpCandidates.map((s) => ({
                    value: s.id,
                    label: `${s.name} (${s.host}:${s.port})`,
                  })),
                ]}
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium text-foreground">
                {lang === "vi" ? "Thẻ phân loại (phẩy để tách)" : "Tags (comma separated)"}
              </label>
              <input
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="ubuntu, nginx, singapore"
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-foreground">
              {lang === "vi" ? "Ghi chú" : "Notes"}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={lang === "vi" ? "Nhà cung cấp, khu vực, dịch vụ đang chạy..." : "Provider, region, hosted services..."}
              className="w-full rounded-xl border border-border-strong bg-surface p-3 text-sm text-foreground placeholder:text-muted outline-hidden focus:border-focus focus:ring-2 focus:ring-focus"
            />
          </div>

          {error && (
            <div className="rounded-xl border border-error-border bg-error-bg px-3.5 py-2.5 text-sm text-error-strong">
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border pt-4">
            <div>
              {initial && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    void deleteServerById(initial);
                  }}
                  className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-danger-bg px-3.5 text-sm font-medium text-danger transition-colors hover:bg-danger-bg-hover"
                >
                  <Trash2 className="size-4" />
                  <span>{t("common.deleteServer")}</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-10 cursor-pointer items-center justify-center rounded-xl border border-border-strong bg-surface px-4 text-sm font-medium text-foreground transition-colors hover:bg-button-hover"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={busy || readingKey || choosingCloudflared}
                className="inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover disabled:opacity-50"
              >
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
                <span>{initial ? t("common.save") : t("dash.addServer")}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
