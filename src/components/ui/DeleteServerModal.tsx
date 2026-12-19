import React, { useEffect, useState } from "react";
import { Trash2, Loader2 } from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";

export const DeleteServerModal: React.FC = () => {
  const { deleteConfirmServer, confirmDeleteServer, cancelDeleteServer } = useAppStore();
  const { lang } = useT();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!deleteConfirmServer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) cancelDeleteServer();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deleteConfirmServer, busy, cancelDeleteServer]);

  if (!deleteConfirmServer) return null;

  const handleConfirm = async () => {
    setBusy(true);
    try {
      await confirmDeleteServer();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-server-title"
      onClick={() => !busy && cancelDeleteServer()}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="delete-server-title" className="text-sm font-semibold text-foreground">
          {lang === "vi"
            ? `Xóa ${deleteConfirmServer.name}?`
            : `Delete ${deleteConfirmServer.name}?`}
        </h2>
        <p className="mt-1.5 text-xs text-muted">
          {lang === "vi"
            ? "Chỉ xóa khỏi danh sách, không ảnh hưởng tới VPS."
            : "Removes it from Hostdeck only. Your VPS is untouched."}
        </p>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={cancelDeleteServer}
            className="inline-flex h-8 cursor-pointer items-center justify-center rounded-lg bg-secondary px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary-hover disabled:opacity-50"
          >
            {lang === "vi" ? "Hủy" : "Cancel"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleConfirm()}
            className="inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-danger-bg px-3 text-xs font-medium text-danger transition-colors hover:bg-danger-bg-hover disabled:opacity-50"
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
            <span>{lang === "vi" ? "Xóa" : "Delete"}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
