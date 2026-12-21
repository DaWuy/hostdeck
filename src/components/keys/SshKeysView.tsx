import React, { useState } from "react";
import { KeyRound, Plus, Copy, Trash2, Upload, Check, Loader2 } from "lucide-react";
import { PrivateKeyFilePicker } from "./PrivateKeyFilePicker";
import { useAppStore } from "../../stores/appStore";
import { api } from "../../lib/api";
import { extractErrorMessage, formatDateTime } from "../../lib/format";

export const SshKeysView: React.FC = () => {
  const { sshKeys, lang, refreshSshKeys, pushToast, askConfirm } = useAppStore();

  const [mode, setMode] = useState<"none" | "generate" | "import">("none");
  const [name, setName] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [readingKey, setReadingKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const rec = await api.generateSshKey(name);
      await refreshSshKeys();
      setMode("none");
      setName("");
      pushToast(
        "success",
        lang === "vi" ? `Đã tạo khóa Ed25519 "${rec.name}".` : `Created Ed25519 key "${rec.name}".`
      );
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const rec = await api.importSshKey(name, privateKey, passphrase || null);
      await refreshSshKeys();
      setMode("none");
      setName("");
      setPrivateKey("");
      setPassphrase("");
      pushToast(
        "success",
        lang === "vi"
          ? `Đã nhập khóa "${rec.name}" (${rec.keyType}).`
          : `Imported key "${rec.name}" (${rec.keyType}).`
      );
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyPublic = async (id: string, pub: string) => {
    try {
      await navigator.clipboard.writeText(pub);
      setCopiedId(id);
      pushToast(
        "info",
        lang === "vi" ? "Đã chép public key." : "Public key copied."
      );
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      pushToast("error", lang === "vi" ? "Không thể chép clipboard." : "Clipboard denied.");
    }
  };

  const handleDelete = async (id: string, keyName: string) => {
    const ok = await askConfirm({
      title: lang === "vi" ? `Xóa khóa SSH "${keyName}"?` : `Delete SSH key "${keyName}"?`,
      confirmLabel: lang === "vi" ? "Xóa" : "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteSshKey(id);
      await refreshSshKeys();
      pushToast(
        "info",
        lang === "vi" ? `Đã xóa khóa "${keyName}".` : `Deleted key "${keyName}".`
      );
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 lg:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <KeyRound className="size-4 text-primary" />
          <h1 className="text-sm font-semibold text-foreground">
            {lang === "vi" ? "Khóa SSH" : "SSH Keys"}
          </h1>
          <span className="font-mono-code text-xs text-muted">({sshKeys.length})</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setMode(mode === "import" ? "none" : "import")}
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          >
            <Upload className="size-3.5" />
            {lang === "vi" ? "Nhập khóa" : "Import"}
          </button>
          <button
            onClick={() => setMode(mode === "generate" ? "none" : "generate")}
            className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          >
            <KeyRound className="size-3.5" />
            {lang === "vi" ? "Tạo Ed25519" : "New Ed25519"}
          </button>
        </div>
      </div>

      {mode === "generate" && (
        <form
          onSubmit={handleGenerate}
          className="max-w-xl space-y-3.5 rounded-xl border border-border bg-surface p-4"
        >
          <h2 className="text-xs font-semibold text-foreground">
            {lang === "vi" ? "Tạo cặp khóa Ed25519" : "New Ed25519 Keypair"}
          </h2>
          <div>
            <label className="mb-1 block text-xs text-muted">
              {lang === "vi" ? "Tên khóa *" : "Key Label *"}
            </label>
            <input
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="prod-fleet-2026"
              className="np-input h-9 w-full rounded-lg px-3 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setMode("none")}
              className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs"
            >
              {lang === "vi" ? "Hủy" : "Cancel"}
            </button>
            <button
              type="submit"
              disabled={busy || readingKey}
              className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
              {lang === "vi" ? "Tạo khóa" : "Generate"}
            </button>
          </div>
        </form>
      )}

      {mode === "import" && (
        <form
          onSubmit={handleImport}
          className="max-w-2xl space-y-3.5 rounded-xl border border-border bg-surface p-4"
        >
          <h2 className="text-xs font-semibold text-foreground">
            {lang === "vi" ? "Nhập Private Key (OpenSSH / PEM / PuTTY)" : "Import Private Key"}
          </h2>
          <div>
            <label className="mb-1 block text-xs text-muted">
              {lang === "vi" ? "Tên khóa *" : "Key Label *"}
            </label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="id_ed25519"
              className="np-input h-9 w-full rounded-lg px-3 text-xs"
            />
          </div>
          <PrivateKeyFilePicker
            lang={lang} reading={readingKey} disabled={busy || readingKey}
            onReadingChange={setReadingKey}
            onError={(message) => { if (message) pushToast("error", message); }}
            onLoaded={(content, filename) => {
              setPrivateKey(content);
              if (!name.trim()) setName(filename);
              pushToast("success", lang === "vi" ? "Đã đọc file private key." : "Private key file loaded.");
            }}
          />
          <div>
            <label className="mb-1 block text-xs text-muted">Private Key *</label>
            <textarea
              required
              rows={5}
              value={privateKey}
              onChange={(e) => setPrivateKey(e.target.value)}
              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
              className="np-input w-full rounded-lg px-3 py-2 font-mono-code text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted">
              {lang === "vi" ? "Passphrase (nếu có)" : "Passphrase (optional)"}
            </label>
            <input
              type="password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              className="np-input h-9 w-full rounded-lg px-3 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setMode("none")}
              className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs"
            >
              {lang === "vi" ? "Hủy" : "Cancel"}
            </button>
            <button
              type="submit"
              disabled={busy || readingKey}
              className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
            >
              {busy ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Upload className="size-3.5" />
              )}
              {lang === "vi" ? "Lưu vào két" : "Import"}
            </button>
          </div>
        </form>
      )}

      {sshKeys.length === 0 ? (
        <div className="rounded-xl border border-border bg-surface py-12 text-center">
          <KeyRound className="mx-auto mb-2.5 size-7 text-muted" />
          <div className="text-xs font-medium text-foreground">
            {lang === "vi" ? "Chưa có khóa SSH nào." : "No SSH keys in vault."}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {sshKeys.map((k) => (
            <div
              key={k.id}
              className="space-y-2.5 rounded-xl border border-border bg-surface p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex size-8 items-center justify-center rounded-lg bg-primary-light text-primary">
                    <KeyRound className="size-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-foreground">{k.name}</div>
                    <div className="font-mono-code text-[11px] text-muted">
                      {k.keyType} · {k.fingerprint} · {formatDateTime(k.createdAt)}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => void handleCopyPublic(k.id, k.publicKey)}
                    className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                  >
                    {copiedId === k.id ? (
                      <Check className="size-3.5 text-success" />
                    ) : (
                      <Copy className="size-3.5" />
                    )}
                    {lang === "vi" ? "Chép Public Key" : "Copy Public Key"}
                  </button>
                  <button
                    onClick={() => void handleDelete(k.id, k.name)}
                    title={lang === "vi" ? "Xóa" : "Delete"}
                    className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-danger-bg hover:text-danger"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              </div>
              <pre className="overflow-x-auto rounded-lg border border-border bg-background p-2.5 font-mono-code text-[11px] text-foreground">
                {k.publicKey}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
