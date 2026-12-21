//! my-edition: self-update from this fork's GitHub Releases via tauri-plugin-updater.
//!
//! The endpoint and the public key live in tauri.conf.json (plugins.updater); every
//! downloaded installer is verified against that key before it runs. Replaces the
//! upstream ops::check_app_update (which only linked to ttkienn/hostdeck releases);
//! that function is left untouched so upstream merges stay clean.

use tauri::{AppHandle, Runtime};
use tauri_plugin_updater::UpdaterExt;

use crate::error::{AppError, AppResult};
use crate::modules::ops::AppUpdateInfo;

const RELEASES_URL: &str = "https://github.com/DaWuy/hostdeck/releases";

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
/// On Windows the NSIS installer runs in passive mode, closes this process and
/// relaunches the new version itself.
pub async fn install<R: Runtime>(app: &AppHandle<R>) -> AppResult<()> {
    let update = app
        .updater()
        .map_err(update_err)?
        .check()
        .await
        .map_err(update_err)?
        .ok_or_else(|| AppError::InvalidInput("Already on the latest version".into()))?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(update_err)?;
    app.restart();
}
