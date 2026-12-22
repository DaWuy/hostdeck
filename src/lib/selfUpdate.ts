// my-edition: the in-app updater. One shared state for every entry point (status bar,
// About page), so a check or an install can only run once at a time.
import { useEffect, useState, useSyncExternalStore } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import { extractErrorMessage } from "./format";
import type { AppUpdateInfo } from "./types";
import { useAppStore } from "../stores/appStore";

export interface UpdateProgress {
  version: string;
  phase: "downloading" | "installing";
  /** 0–100, or null while the size is unknown. */
  percent: number | null;
  /** The user sent the progress window to the background. */
  hidden: boolean;
}

interface UpdateState {
  checking: boolean;
  progress: UpdateProgress | null;
}

interface UpdateProgressEvent {
  phase: UpdateProgress["phase"];
  percent: number | null;
}

let state: UpdateState = { checking: false, progress: null };
const listeners = new Set<() => void>();

function patch(next: Partial<UpdateState>) {
  state = { ...state, ...next };
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const getUpdateState = () => state;

export function useUpdateState(): UpdateState {
  return useSyncExternalStore(subscribe, getUpdateState);
}

export function useAppVersion(): string {
  const [version, setVersion] = useState("");
  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => {});
  }, []);
  return version;
}

export function hideUpdateProgress() {
  if (state.progress) patch({ progress: { ...state.progress, hidden: true } });
}

/** Looks for a newer release, then offers to install it or says there is none. */
export async function checkForUpdate(): Promise<void> {
  if (state.checking || state.progress) return;
  const { lang, pushToast } = useAppStore.getState();
  const vi = lang === "vi";
  patch({ checking: true });
  let info: AppUpdateInfo;
  try {
    info = await api.appCheckUpdate();
  } catch (err) {
    pushToast(
      "error",
      `${vi ? "Không kiểm tra được bản cập nhật" : "Update check failed"}: ${extractErrorMessage(err)}`
    );
    return;
  } finally {
    patch({ checking: false });
  }
  useAppStore.setState({ updateInfo: info });
  if (info.hasUpdate) {
    await confirmAndInstallUpdate(info);
  } else {
    pushToast(
      "success",
      vi
        ? `Bạn đang dùng bản mới nhất (v${info.currentVersion}).`
        : `You're on the latest version (v${info.currentVersion}).`
    );
  }
}

/** Asks first, then downloads and installs; the app closes and reopens by itself. */
export async function confirmAndInstallUpdate(info: AppUpdateInfo): Promise<void> {
  if (state.progress) return;
  const { lang, askConfirm, pushToast } = useAppStore.getState();
  const vi = lang === "vi";
  const ok = await askConfirm({
    title: vi ? `Cập nhật lên v${info.latestVersion}?` : `Update to v${info.latestVersion}?`,
    message: vi
      ? "Hostdeck sẽ tải bản mới, tự cài rồi mở lại. Các terminal và kết nối SSH đang mở sẽ bị đóng."
      : "Hostdeck will download the new version, install it and reopen. Open terminals and SSH sessions will close.",
    confirmLabel: vi ? "Cập nhật" : "Update",
  });
  if (!ok || state.progress) return;

  patch({
    progress: { version: info.latestVersion, phase: "downloading", percent: null, hidden: false },
  });
  let unlisten: (() => void) | undefined;
  try {
    unlisten = await listen<UpdateProgressEvent>("update:progress", (ev) => {
      if (!state.progress) return;
      const { phase, percent } = ev.payload;
      // Bring the window back for the install step: the app is about to close.
      const hidden = phase === "installing" ? false : state.progress.hidden;
      patch({ progress: { ...state.progress, phase, percent, hidden } });
    });
    await api.appInstallUpdate();
  } catch (err) {
    patch({ progress: null });
    pushToast("error", extractErrorMessage(err));
  } finally {
    unlisten?.();
  }
}
