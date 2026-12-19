import React from "react";
import { CheckCircle2, AlertCircle, Info, AlertTriangle, X } from "lucide-react";
import { useAppStore } from "../../stores/appStore";

export const ToastContainer: React.FC = () => {
  const { toasts, dismissToast } = useAppStore();
  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed bottom-10 right-4 z-50 flex w-full max-w-sm flex-col gap-2">
      {toasts.map((t) => {
        const iconStyle = {
          success: "text-success",
          error: "text-error-strong",
          warning: "text-warning",
          info: "text-primary",
        }[t.kind];

        const Icon = {
          success: CheckCircle2,
          error: AlertCircle,
          warning: AlertTriangle,
          info: Info,
        }[t.kind];

        return (
          <div
            key={t.id}
            className="pointer-events-auto flex items-start gap-2.5 rounded-2xl border border-border-strong bg-surface-overlay px-3.5 py-3 text-sm text-foreground shadow-popover"
          >
            <Icon className={`mt-0.5 size-4 shrink-0 ${iconStyle}`} />
            <div className="min-w-0 flex-1 break-words text-sm leading-snug">{t.message}</div>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              aria-label="Đóng thông báo"
              className="cursor-pointer rounded-lg p-1 text-muted hover:bg-item-hover hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
