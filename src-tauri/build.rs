use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn find_webview2_loader(root: &Path) -> Option<PathBuf> {
    let entries = fs::read_dir(root).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                if name.starts_with("webview2-com-sys") {
                    let candidate = path.join("x64").join("WebView2Loader.dll");
                    if candidate.exists() {
                        return Some(candidate);
                    }
                    let alt = path.join("target").join("x64").join("WebView2Loader.dll");
                    if alt.exists() {
                        return Some(alt);
                    }
                }
            }
            if let Some(found) = find_webview2_loader(&path) {
                return Some(found);
            }
        }
    }
    None
}

fn find_in_path(exe_name: &str) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let cand = dir.join(exe_name);
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

fn main() {
    let target = env::var("TARGET").unwrap_or_default();
    let out_dir = env::var("OUT_DIR").unwrap_or_default();

    // Work around GNU windres bug when OUT_DIR contains spaces (e.g. "D:\linux vps\...")
    if target.contains("windows-gnu") && out_dir.contains(' ') {
        if let Some(real_windres) = find_in_path("windres.exe") {
            let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap_or_default());
            let tools_dir = manifest_dir.join("tools");
            let wrapper_c = tools_dir.join("windres_wrapper.c");
            let wrapper_exe = tools_dir.join("windres.exe");
            if !wrapper_exe.is_file() && wrapper_c.is_file() {
                let _ = std::process::Command::new("gcc")
                    .args(["-O2", "-o"])
                    .arg(&wrapper_exe)
                    .arg(&wrapper_c)
                    .status();
            }
            if wrapper_exe.is_file() {
                env::set_var("NODEPILOT_REAL_WINDRES", &real_windres);
                let old_path = env::var_os("PATH").unwrap_or_default();
                let mut paths = vec![tools_dir];
                paths.extend(env::split_paths(&old_path));
                if let Ok(joined) = env::join_paths(paths) {
                    env::set_var("PATH", joined);
                }
            }
        }
    }

    tauri_build::build();

    // When building with x86_64-pc-windows-gnu, WebView2 links dynamically against WebView2Loader.dll.
    // Copy it next to the compiled executable so `tauri dev` and `cargo run` work out-of-the-box.
    if target.contains("windows-gnu") && !out_dir.is_empty() {
        let out_path = PathBuf::from(&out_dir);
        if let Some(profile_dir) = out_path.ancestors().nth(3) {
            let dest = profile_dir.join("WebView2Loader.dll");
            if !dest.exists() {
                let cargo_home = env::var("CARGO_HOME")
                    .map(PathBuf::from)
                    .or_else(|_| env::var("USERPROFILE").map(|u| PathBuf::from(u).join(".cargo")))
                    .ok();
                if let Some(ch) = cargo_home {
                    let registry_src = ch.join("registry").join("src");
                    if let Some(dll) = find_webview2_loader(&registry_src) {
                        let _ = fs::copy(dll, dest);
                    }
                }
            }
        }
    }
}
