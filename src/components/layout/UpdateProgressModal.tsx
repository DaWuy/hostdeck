// my-edition: in-app progress for the self-updater (the installer itself runs silently).
import React from "react";
import { Loader2 } from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { hideUpdateProgress, useUpdateState } from "../../lib/selfUpdate";

export const UpdateProgressModal: React.FC = () => {
  const lang = useAppStore((s) => s.lang);
  const { progress } = useUpdateState();
  if (!progress || progress.hidden) return null;

  const vi = lang === "vi";
  const installing = progress.phase === "installing";
  const percent = installing ? 100 : progress.percent;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={vi ? "Cập nhật Hostdeck" : "Updating Hostdeck"}
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/45 p-4"
    >
      <div className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-surface-overlay p-5 shadow-modal">
        <div className="flex items-center gap-2.5">
          <Loader2 className="size-4 shrink-0 animate-spin text-primary" />
          <h2 className="text-sm font-semibold text-foreground">
            {vi ? `Đang cập nhật lên v${progress.version}` : `Updating to v${progress.version}`}
          </h2>
        </div>

        <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
          <div
            className={`h-full rounded-full bg-primary transition-[width] duration-200 ${
              percent === null ? "w-1/3 animate-pulse" : ""
            }`}
            style={percent === null ? undefined : { width: `${percent}%` }}
          />
        </div>

        <div className="flex min-h-7 items-center justify-between gap-3 text-xs text-muted">
          <span>
            {installing
              ? vi
                ? "Đang cài đặt. Hostdeck sẽ đóng và tự mở lại sau vài giây."
                : "Installing. Hostdeck will close and reopen in a few seconds."
              : `${vi ? "Đang tải" : "Downloading"}${percent === null ? "..." : ` ${percent}%`}`}
          </span>
          {!installing && (
            <button
              type="button"
              onClick={hideUpdateProgress}
              className="np-btn inline-flex h-7 shrink-0 cursor-pointer items-center rounded-lg px-2.5 text-[11px] font-medium"
            >
              {vi ? "Ẩn, tải ngầm" : "Hide"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
