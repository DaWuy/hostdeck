import React, { useEffect } from "react";
import { useAppStore } from "../../stores/appStore";

export const ConfirmModal: React.FC = () => {
  const { confirmDialog, resolveConfirm, lang } = useAppStore();

  useEffect(() => {
    if (!confirmDialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") resolveConfirm(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmDialog, resolveConfirm]);

  if (!confirmDialog) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      onClick={() => resolveConfirm(false)}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-sm font-semibold text-foreground">{confirmDialog.title}</h2>
        {confirmDialog.message && (
          <p className="mt-1.5 break-words text-xs text-muted">{confirmDialog.message}</p>
        )}
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            autoFocus
            onClick={() => resolveConfirm(false)}
            className="np-btn inline-flex h-8 cursor-pointer items-center justify-center rounded-lg px-3 text-xs font-medium"
          >
            {lang === "vi" ? "Hủy" : "Cancel"}
          </button>
          <button
            type="button"
            onClick={() => resolveConfirm(true)}
            className={`inline-flex h-8 cursor-pointer items-center justify-center rounded-lg px-3 text-xs font-medium transition-colors ${
              confirmDialog.danger
                ? "bg-danger-bg text-danger hover:bg-danger-bg-hover"
                : "bg-primary text-primary-foreground hover:bg-primary-hover"
            }`}
          >
            {confirmDialog.confirmLabel || (lang === "vi" ? "Xác nhận" : "Confirm")}
          </button>
        </div>
      </div>
    </div>
  );
};
