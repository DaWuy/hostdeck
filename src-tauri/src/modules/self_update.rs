//! my-edition: self-update from this fork's GitHub Releases via tauri-plugin-updater.
//!
//! The endpoint and the public key live in tauri.conf.json (plugins.updater); every
//! downloaded installer is verified against that key before it runs. Replaces the
//! upstream ops::check_app_update (which only linked to ttkienn/hostdeck releases);
//! that function is left untouched so upstream merges stay clean.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime};
use tauri_plugin_updater::UpdaterExt;

use crate::error::{AppError, AppResult};
use crate::modules::ops::AppUpdateInfo;

const RELEASES_URL: &str = "https://github.com/DaWuy/hostdeck/releases";

const PROGRESS_EVENT: &str = "update:progress";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProgress {
    phase: &'static str, // downloading | installing
    percent: Option<u8>, // None while the download size is unknown
}

fn percent(downloaded: u64, total: Option<u64>) -> Option<u8> {
    let total = total.filter(|t| *t > 0)?;
    Some((downloaded.saturating_mul(100) / total).min(100) as u8)
}

fn update_err(e: impl std::fmt::Display) -> AppError {
    AppError::Io(format!("Update failed: {e}"))
}

pub async fn check<R: Runtime>(app: &AppHandle<R>) -> AppResult<AppUpdateInfo> {
    let current = app.package_info().version.to_string();
    let update = app.updater().map_err(update_err)?.check().await.map_err(update_err)?;
    Ok(match update {
        Some(u) => AppUpdateInfo {
            current_version: current,
            release_url: format!("{RELEASES_URL}/tag/v{}", u.version),
            latest_version: u.version.clone(),
            has_update: true,
            release_notes: u.body.clone().unwrap_or_default(),
        },
        None => AppUpdateInfo {
            latest_version: current.clone(),
            current_version: current,
            has_update: false,
            release_url: RELEASES_URL.into(),
            release_notes: String::new(),
        },
    })
}

/// Downloads, verifies and installs the latest release, then restarts.
/// Progress goes to the UI as `update:progress` events, because on Windows the NSIS
/// installer runs silently (`installMode: quiet`): this process exits, and the installer
/// relaunches the new version itself.
pub async fn install<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    let update = app
        .updater()
        .map_err(update_err)?
        .check()
        .await
        .map_err(update_err)?
        .ok_or_else(|| AppError::InvalidInput("Already on the latest version".into()))?;

    let progress_app = app.clone();
    let mut downloaded: u64 = 0;
    let mut last: Option<u8> = None;
    let bytes = update
        .download(
            move |chunk, total| {
                downloaded += chunk as u64;
                let now = percent(downloaded, total);
                if now != last {
                    last = now;
                    let _ = progress_app.emit(
                        PROGRESS_EVENT,
                        UpdateProgress { phase: "downloading", percent: now },
                    );
                }
            },
            || {},
        )
        .await
        .map_err(update_err)?;

    let _ = app.emit(
        PROGRESS_EVENT,
        UpdateProgress { phase: "installing", percent: Some(100) },
    );
    // The process exits inside install(); leave the message on screen long enough to read.
    tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
    update.install(bytes).map_err(update_err)?;
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::percent;

    #[test]
    fn percent_handles_unknown_and_overlong_sizes() {
        assert_eq!(percent(50, None), None);
        assert_eq!(percent(50, Some(0)), None);
        assert_eq!(percent(0, Some(200)), Some(0));
        assert_eq!(percent(50, Some(200)), Some(25));
        assert_eq!(percent(300, Some(200)), Some(100));
    }
}
