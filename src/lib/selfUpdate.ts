// my-edition: shared "ask, then download + install + restart" flow for the in-app updater,
// used by the status-bar badge and the About page's check button.
import { api } from "./api";
import { extractErrorMessage } from "./format";
import type { AppUpdateInfo } from "./types";
import type { ConfirmDialogOptions, ToastItem } from "../stores/appStore";

interface Deps {
  lang: string;
  askConfirm: (opts: ConfirmDialogOptions) => Promise<boolean>;
  pushToast: (kind: ToastItem["kind"], message: string) => void;
  /** Called after the user confirms, before the download starts. */
  onStart?: () => void;
}

/** Returns true once installation has started (the app restarts by itself afterwards). */
export async function confirmAndInstallUpdate(info: AppUpdateInfo, deps: Deps): Promise<boolean> {
  const vi = deps.lang === "vi";
  const ok = await deps.askConfirm({
    title: vi ? `Cập nhật lên v${info.latestVersion}?` : `Update to v${info.latestVersion}?`,
    message: vi
      ? "Hostdeck sẽ tải bản mới, cài đè rồi tự mở lại. Các terminal và kết nối SSH đang mở sẽ bị đóng."
      : "Hostdeck will download the new version, install it and restart. Open terminals and SSH sessions will close.",
    confirmLabel: vi ? "Cập nhật" : "Update",
  });
  if (!ok) return false;
  deps.onStart?.();
  deps.pushToast("info", vi ? "Đang tải bản cập nhật..." : "Downloading update...");
  try {
    await api.appInstallUpdate();
    return true;
  } catch (err) {
    deps.pushToast("error", extractErrorMessage(err));
    return false;
  }
}
