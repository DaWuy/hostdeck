import React from "react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";

export const StatusBar: React.FC = () => {
  const { servers, selectedServerId, appSettings } = useAppStore();
  const { t, lang } = useT();
  const onlineCount = servers.filter((s) => s.connected).length;
  const active = servers.find((s) => s.id === selectedServerId) ?? null;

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
      </div>

      <div className="flex items-center gap-2.5 truncate">
        {appSettings.autoLockMins > 0 && (
          <span className="hidden sm:inline">
            {t("status.autoLock")} {appSettings.autoLockMins}
            {lang === "vi" ? "p" : "m"}
          </span>
        )}
        <span>v1.1</span>
      </div>
    </footer>
  );
};
