//! Client-side Cloudflare Access transport. SSH authentication still belongs to russh.
use std::collections::VecDeque;
use std::io;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, ReadBuf};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::task::JoinHandle;

use crate::error::{AppError, AppResult};

pub fn validate_executable(executable: Option<&str>) -> AppResult<&str> {
    let exe = executable
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .unwrap_or("cloudflared");
    if exe.starts_with(['/', '\\']) && exe[1..].starts_with(['/', '\\']) {
        return Err(AppError::InvalidInput(
            "Cloudflared must be on this computer, not on a network share.".into(),
        ));
    }
    let basename = exe
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(basename.as_str(), "cloudflared" | "cloudflared.exe") {
        return Err(AppError::InvalidInput(
            "Cloudflared executable path must point to 'cloudflared' or 'cloudflared.exe'.".into(),
        ));
    }
    Ok(exe)
}

pub fn validate_config(enabled: bool, hostname: &str, jump: Option<&str>) -> AppResult<()> {
    if !enabled {
        return Ok(());
    }
    let hostname = hostname.trim();
    let valid = !hostname.is_empty()
        && hostname.len() <= 253
        && hostname.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        });
    if !valid {
        return Err(AppError::InvalidInput(
            "Cloudflare requires a hostname such as ssh.example.com (without https://, a port, or a path).".into(),
        ));
    }
    if jump.is_some_and(|id| !id.is_empty()) {
        return Err(AppError::InvalidInput(
            "Choose either Cloudflare Tunnel or a Jump Host for this server.".into(),
        ));
    }
    Ok(())
}

/// Kills an unfinished connection attempt, including a cancelled browser login.
pub struct CloudflareAttempt {
    child: Arc<Mutex<Child>>,
    diagnostics: Arc<Mutex<VecDeque<u8>>>,
    armed: bool,
}

impl CloudflareAttempt {
    pub fn release(&mut self) {
        self.armed = false;
    }

    pub fn diagnostics(&self) -> String {
        self.diagnostics
            .lock()
            .map(|bytes| {
                String::from_utf8_lossy(&bytes.iter().copied().collect::<Vec<_>>())
                    .trim()
                    .to_owned()
            })
            .unwrap_or_default()
    }
}

impl Drop for CloudflareAttempt {
    fn drop(&mut self) {
        if self.armed {
            if let Ok(mut child) = self.child.lock() {
                let _ = child.start_kill();
            }
        }
    }
}

/// Owns the helper for exactly as long as russh owns its transport.
pub struct CloudflareStream {
    child: Arc<Mutex<Child>>,
    reader: ChildStdout,
    writer: ChildStdin,
    stderr_task: JoinHandle<()>,
}

impl CloudflareStream {
    pub fn spawn(hostname: &str, executable: Option<&str>) -> AppResult<(Self, CloudflareAttempt)> {
        validate_config(true, hostname, None)?;
        let executable = validate_executable(executable)?;
        let mut command = Command::new(executable);
        // Separate arguments, never a shell command or arbitrary ProxyCommand.
        command.args(["access", "ssh", "--hostname", hostname.trim()]);
        Self::spawn_command(command)
    }

    fn spawn_command(mut command: Command) -> AppResult<(Self, CloudflareAttempt)> {
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(target_os = "windows")]
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        let mut child = command.spawn().map_err(|err| AppError::Ssh(format!(
            "Cannot start cloudflared: {err}. Install cloudflared on this computer or specify its executable path in the server settings."
        )))?;
        let reader = child
            .stdout
            .take()
            .ok_or_else(|| AppError::Ssh("Cannot open cloudflared stdout".into()))?;
        let writer = child
            .stdin
            .take()
            .ok_or_else(|| AppError::Ssh("Cannot open cloudflared stdin".into()))?;
        let mut stderr = child
            .stderr
            .take()
            .ok_or_else(|| AppError::Ssh("Cannot open cloudflared stderr".into()))?;
        let diagnostics = Arc::new(Mutex::new(VecDeque::new()));
        let capture = diagnostics.clone();
        let stderr_task = tokio::spawn(async move {
            let mut buffer = [0u8; 1024];
            while let Ok(count) = stderr.read(&mut buffer).await {
                if count == 0 {
                    break;
                }
                if let Ok(mut bytes) = capture.lock() {
                    bytes.extend(&buffer[..count]);
                    while bytes.len() > 8192 {
                        bytes.pop_front();
                    }
                }
            }
        });
        let child = Arc::new(Mutex::new(child));
        let attempt = CloudflareAttempt {
            child: child.clone(),
            diagnostics,
            armed: true,
        };
        Ok((
            Self {
                child,
                reader,
                writer,
                stderr_task,
            },
            attempt,
        ))
    }
}

impl Drop for CloudflareStream {
    fn drop(&mut self) {
        self.stderr_task.abort();
        if let Ok(mut child) = self.child.lock() {
            let _ = child.start_kill();
        }
    }
}

impl AsyncRead for CloudflareStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.reader).poll_read(cx, buf)
    }
}

impl AsyncWrite for CloudflareStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.writer).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.writer).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.writer).poll_shutdown(cx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    #[test]
    fn validates_cloudflare_hostnames_and_rejects_conflicting_jump_hosts() {
        assert!(validate_config(true, "ssh.example.com", None).is_ok());
        for host in [
            "",
            "https://ssh.example.com",
            "ssh.example.com:22",
            "--help",
            "a..com",
            "host/path",
            "host name",
        ] {
            assert!(validate_config(true, host, None).is_err(), "{host}");
        }
        assert!(validate_config(true, "ssh.example.com", Some("jump")).is_err());
        assert!(validate_config(false, "127.0.0.1", Some("jump")).is_ok());
    }

    #[test]
    fn rejects_non_cloudflared_executables() {
        assert_eq!(validate_executable(None).unwrap(), "cloudflared");
        assert_eq!(
            validate_executable(Some(r"C:\Program Files\cloudflared\cloudflared.exe")).unwrap(),
            r"C:\Program Files\cloudflared\cloudflared.exe"
        );
        assert_eq!(
            validate_executable(Some("/usr/local/bin/cloudflared")).unwrap(),
            "/usr/local/bin/cloudflared"
        );
        for bad in ["powershell.exe", "cmd.exe", "/bin/sh", "C:\\evil\\helper.exe"] {
            assert!(validate_executable(Some(bad)).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn reports_missing_helper() {
        assert!(CloudflareStream::spawn(
            "ssh.example.com",
            Some(r"C:\hostdeck-nonexistent-dir\cloudflared.exe")
        )
        .is_err());
    }

    #[cfg(target_os = "windows")]
    #[tokio::test]
    async fn cancelled_attempt_stops_helper_even_if_transport_is_still_alive() {
        let mut command = Command::new("powershell.exe");
        command.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Start-Sleep -Seconds 60",
        ]);
        let (stream, attempt) = CloudflareStream::spawn_command(command).unwrap();
        let child = attempt.child.clone();
        drop(attempt);
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if child.lock().unwrap().try_wait().unwrap().is_some() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        drop(stream);
    }

    #[cfg(target_os = "windows")]
    #[tokio::test]
    async fn stdio_transport_round_trips_and_stops_its_helper() {
        let mut command = Command::new("powershell.exe");
        command.args(["-NoProfile", "-NonInteractive", "-Command",
            "while ($null -ne ($line = [Console]::ReadLine())) { [Console]::WriteLine($line); [Console]::Out.Flush() }"]);
        let (mut stream, mut attempt) = CloudflareStream::spawn_command(command).unwrap();
        stream.write_all(b"SSH-2.0-HostdeckTest\n").await.unwrap();
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        tokio::time::timeout(Duration::from_secs(15), reader.read_line(&mut line))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(line.trim(), "SSH-2.0-HostdeckTest");
        attempt.release();
        let child = attempt.child.clone();
        drop(reader);
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if child.lock().unwrap().try_wait().unwrap().is_some() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
    }
}
