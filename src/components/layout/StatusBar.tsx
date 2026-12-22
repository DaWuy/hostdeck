import React, { useEffect } from "react";
import { ArrowUpCircle, Loader2 } from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import {
  checkForUpdate,
  confirmAndInstallUpdate,
  useAppVersion,
  useUpdateState,
} from "../../lib/selfUpdate";

export const StatusBar: React.FC = () => {
  const {
    servers,
    selectedServerId,
    appSettings,
    updateInfo,
    checkAppUpdate,
    safeMode,
  } = useAppStore();
  const { checking, progress } = useUpdateState();
  const appVersion = useAppVersion();
  const { t, lang } = useT();
  const onlineCount = servers.filter((s) => s.connected).length;
  const active = servers.find((s) => s.id === selectedServerId) ?? null;

  useEffect(() => {
    void checkAppUpdate();
  }, [checkAppUpdate]);

  return (
    <footer className="flex h-7 shrink-0 select-none items-center justify-between border-t border-border bg-surface px-4 text-[11px] tabular-nums text-muted lg:px-5">
      <div className="flex items-center gap-2 truncate">
        <span
          className={`size-1.5 rounded-full ${
            onlineCount > 0 ? "bg-success" : "bg-muted/40"
          }`}
        />
        <span>
          {onlineCount}/{servers.length} {t("status.connectedNodes")}
        </span>
        {active?.connected && active.latencyMs !== null && (
          <>
            <span className="hidden sm:inline" aria-hidden="true">·</span>
            <span className="hidden sm:inline">{active.latencyMs} ms</span>
          </>
        )}
        {safeMode && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-warning">
              {lang === "vi" ? "Safe Mode (Chỉ đọc)" : "Safe Mode (Read-only)"}
            </span>
          </>
        )}
      </div>

      <div className="flex items-center gap-2.5 truncate">
        {updateInfo?.hasUpdate && (
          <button
            type="button"
            onClick={() => void confirmAndInstallUpdate(updateInfo)}
            disabled={progress !== null}
            className="inline-flex cursor-pointer items-center gap-1 rounded bg-primary-light px-1.5 py-0.5 text-[10px] font-medium text-primary hover:underline disabled:opacity-60"
          >
            {progress ? <Loader2 className="size-3 animate-spin" /> : <ArrowUpCircle className="size-3" />}
            <span>
              {progress
                ? `${lang === "vi" ? "Đang cập nhật" : "Updating"} ${progress.percent ?? 0}%`
                : lang === "vi"
                  ? `Có bản v${updateInfo.latestVersion}`
                  : `v${updateInfo.latestVersion} available`}
            </span>
          </button>
        )}
        {appSettings.autoLockMins > 0 && (
          <span className="hidden sm:inline">
            {t("status.autoLock")} {appSettings.autoLockMins}
            {lang === "vi" ? "p" : "m"}
          </span>
        )}
        {/* my-edition: click the version to check for updates */}
        <button
          type="button"
          onClick={() => void checkForUpdate()}
          disabled={checking || progress !== null}
          title={lang === "vi" ? "Bấm để kiểm tra cập nhật" : "Click to check for updates"}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1 hover:bg-item-hover hover:text-foreground disabled:cursor-default"
        >
          {checking && <Loader2 className="size-3 animate-spin" />}
          <span>v{appVersion}</span>
        </button>
      </div>
    </footer>
  );
};
