import React, { useEffect, useState } from "react";
import { ArrowUpCircle, Loader2 } from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";

export const StatusBar: React.FC = () => {
  const {
    servers,
    selectedServerId,
    appSettings,
    updateInfo,
    checkAppUpdate,
    safeMode,
    askConfirm,
    pushToast,
  } = useAppStore();
  const [installing, setInstalling] = useState(false);
  const { t, lang } = useT();
  const onlineCount = servers.filter((s) => s.connected).length;
  const active = servers.find((s) => s.id === selectedServerId) ?? null;

  useEffect(() => {
    void checkAppUpdate();
  }, [checkAppUpdate]);

  // my-edition: download + install the signed release in place, then the app restarts.
  const handleInstallUpdate = async () => {
    if (!updateInfo || installing) return;
    const ok = await askConfirm({
      title:
        lang === "vi"
          ? `Cập nhật lên v${updateInfo.latestVersion}?`
          : `Update to v${updateInfo.latestVersion}?`,
      message:
        lang === "vi"
          ? "Hostdeck sẽ tải bản mới, cài đè rồi tự mở lại. Các terminal và kết nối SSH đang mở sẽ bị đóng."
          : "Hostdeck will download the new version, install it and restart. Open terminals and SSH sessions will close.",
      confirmLabel: lang === "vi" ? "Cập nhật" : "Update",
    });
    if (!ok) return;
    setInstalling(true);
    pushToast("info", lang === "vi" ? "Đang tải bản cập nhật..." : "Downloading update...");
    try {
      await api.appInstallUpdate();
    } catch (err) {
      setInstalling(false);
      pushToast("error", extractErrorMessage(err));
    }
  };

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
            onClick={() => void handleInstallUpdate()}
            disabled={installing}
            className="inline-flex cursor-pointer items-center gap-1 rounded bg-primary-light px-1.5 py-0.5 text-[10px] font-medium text-primary hover:underline disabled:opacity-60"
          >
            {installing ? <Loader2 className="size-3 animate-spin" /> : <ArrowUpCircle className="size-3" />}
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
        <span>v{updateInfo?.currentVersion ?? "1.2"}</span>
      </div>
    </footer>
  );
};
