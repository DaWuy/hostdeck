import React, { useState } from "react";
import { ShieldAlert, ShieldQuestion, Check, X, Loader2 } from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";

export const HostKeyModal: React.FC = () => {
  const { hostKeyPrompt, setHostKeyPrompt, refreshServers, pushToast } = useAppStore();
  const { lang } = useT();
  const [busy, setBusy] = useState(false);

  if (!hostKeyPrompt) return null;

  const isMismatch = hostKeyPrompt.result.hostKeyStatus === "mismatch";

  const handleTrust = async () => {
    setBusy(true);
    try {
      const res =
        hostKeyPrompt.action === "connect"
          ? await api.connectServer(hostKeyPrompt.serverId, true)
          : await api.testConnection(hostKeyPrompt.serverId, true);
      if (!useAppStore.getState().vault.unlocked || useAppStore.getState().hostKeyPrompt !== hostKeyPrompt) return;
      await refreshServers();
      if (useAppStore.getState().hostKeyPrompt !== hostKeyPrompt) return;
      setHostKeyPrompt(null);
      if (res.ok) {
        pushToast(
          "success",
          lang === "vi"
            ? `Đã lưu khóa máy chủ. Kết nối ${hostKeyPrompt.serverName} (${res.latencyMs}ms).`
            : `Host key saved. Connected to ${hostKeyPrompt.serverName} (${res.latencyMs}ms).`
        );
      } else {
        pushToast("error", res.message);
      }
    } catch (err) {
      if (useAppStore.getState().vault.unlocked && useAppStore.getState().hostKeyPrompt === hostKeyPrompt) {
        pushToast("error", extractErrorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 shadow-modal">
        <div className="flex items-start gap-3">
          <div
            className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${
              isMismatch ? "bg-error-bg text-error-strong" : "bg-warning-bg text-warning"
            }`}
          >
            {isMismatch ? <ShieldAlert className="size-4" /> : <ShieldQuestion className="size-4" />}
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground">
              {isMismatch
                ? lang === "vi"
                  ? "Host key đã thay đổi"
                  : "SSH Host Key Changed"
                : lang === "vi"
                ? "Xác nhận SSH Host Key"
                : "Verify SSH Host Key"}
            </h3>
            <p className="mt-1 text-xs text-muted">
              {isMismatch
                ? lang === "vi"
                  ? `Fingerprint của "${hostKeyPrompt.serverName}" khác khóa đã lưu.`
                  : `Fingerprint for "${hostKeyPrompt.serverName}" differs from the saved key.`
                : lang === "vi"
                ? `Lần đầu kết nối "${hostKeyPrompt.serverName}". Xác nhận SHA-256 bên dưới.`
                : `First connection to "${hostKeyPrompt.serverName}". Confirm SHA-256 below.`}
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-2">
          <div className="rounded-xl bg-background p-3">
            <div className="mb-1 text-[11px] font-medium text-muted">SHA-256</div>
            <div className="break-all font-mono-code text-xs text-foreground">
              {hostKeyPrompt.result.fingerprint || "—"}
            </div>
          </div>

          {isMismatch && hostKeyPrompt.result.previousFingerprint && (
            <div className="rounded-xl bg-error-bg p-3">
              <div className="mb-1 text-[11px] font-medium text-error-strong">
                {lang === "vi" ? "Khóa cũ" : "Previous"}
              </div>
              <div className="break-all font-mono-code text-xs text-error-strong">
                {hostKeyPrompt.result.previousFingerprint}
              </div>
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => setHostKeyPrompt(null)}
            disabled={busy}
            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg bg-secondary px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary-hover"
          >
            <X className="size-3.5" />
            {lang === "vi" ? "Hủy" : "Cancel"}
          </button>
          <button
            type="button"
            onClick={() => void handleTrust()}
            disabled={busy}
            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
              isMismatch
                ? "bg-danger-bg text-danger hover:bg-danger-bg-hover"
                : "bg-primary text-primary-foreground hover:bg-primary-hover"
            }`}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
            {isMismatch
              ? lang === "vi"
                ? "Cập nhật khóa"
                : "Replace Key"
              : lang === "vi"
              ? "Tin cậy"
              : "Trust"}
          </button>
        </div>
      </div>
    </div>
  );
};
