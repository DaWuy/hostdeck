import React, { useEffect } from "react";
import { ArrowUpCircle } from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";

export const StatusBar: React.FC = () => {
  const { servers, selectedServerId, appSettings, updateInfo, checkAppUpdate, safeMode } =
    useAppStore();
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
            onClick={() => void api.openExternalUrl(updateInfo.releaseUrl).catch(() => {})}
            className="inline-flex cursor-pointer items-center gap-1 rounded bg-primary-light px-1.5 py-0.5 text-[10px] font-medium text-primary hover:underline"
          >
            <ArrowUpCircle className="size-3" />
            <span>
              {lang === "vi"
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
        <span>v1.2.1</span>
      </div>
    </footer>
  );
};
