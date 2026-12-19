use std::collections::HashMap;
use std::sync::Arc;

use russh::client::Msg;
use russh::{ChannelMsg, ChannelWriteHalf};
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::models::{TerminalClosedEvent, TerminalDataEvent};
use crate::ssh::pool::SshPool;

struct TerminalSession {
    writer: ChannelWriteHalf<Msg>,
    server_id: String,
}

#[derive(Default)]
pub struct TerminalManager {
    sessions: Arc<Mutex<HashMap<String, TerminalSession>>>,
}

impl TerminalManager {
    pub async fn open_session(
        &self,
        app: AppHandle,
        pool: &SshPool,
        server_id: &str,
        cols: u32,
        rows: u32,
    ) -> AppResult<String> {
        let handle_arc = pool.get_handle(server_id).await?;
        let channel = {
            let handle = handle_arc.lock().await;
            handle
                .channel_open_session()
                .await
                .map_err(|e| AppError::Ssh(format!("Failed to open terminal channel: {e}")))?
        };

        channel
            .request_pty(true, "xterm-256color", cols.max(20), rows.max(5), 0, 0, &[])
            .await
            .map_err(|e| AppError::Ssh(format!("PTY request failed: {e}")))?;

        channel
            .request_shell(true)
            .await
            .map_err(|e| AppError::Ssh(format!("Shell request failed: {e}")))?;

        let (mut reader, writer) = channel.split();
        let session_id = Uuid::new_v4().to_string();

        {
            let mut guard = self.sessions.lock().await;
            guard.insert(
                session_id.clone(),
                TerminalSession {
                    writer,
                    server_id: server_id.to_string(),
                },
            );
        }

        let sessions_ref = Arc::clone(&self.sessions);
        let sid = session_id.clone();

        tokio::spawn(async move {
            let mut reason = "Session closed".to_string();
            while let Some(msg) = reader.wait().await {
                match msg {
                    ChannelMsg::Data { data } => {
                        let text = String::from_utf8_lossy(&data).to_string();
                        let _ = app.emit(
                            "terminal:data",
                            TerminalDataEvent {
                                session_id: sid.clone(),
                                data: text,
                            },
                        );
                    }
                    ChannelMsg::ExtendedData { data, .. } => {
                        let text = String::from_utf8_lossy(&data).to_string();
                        let _ = app.emit(
                            "terminal:data",
                            TerminalDataEvent {
                                session_id: sid.clone(),
                                data: text,
                            },
                        );
                    }
                    ChannelMsg::ExitStatus { exit_status } => {
                        reason = format!("Process exited with code {exit_status}");
                    }
                    ChannelMsg::Eof | ChannelMsg::Close => {
                        break;
                    }
                    _ => {}
                }
            }

            {
                let mut guard = sessions_ref.lock().await;
                guard.remove(&sid);
            }

            let _ = app.emit(
                "terminal:closed",
                TerminalClosedEvent {
                    session_id: sid,
                    reason,
                },
            );
        });

        Ok(session_id)
    }

    pub async fn write(&self, session_id: &str, data: &str) -> AppResult<()> {
        let mut guard = self.sessions.lock().await;
        let session = guard
            .get_mut(session_id)
            .ok_or_else(|| AppError::NotFound(format!("Terminal session {session_id}")))?;
        session
            .writer
            .data(data.as_bytes())
            .await
            .map_err(|e| AppError::Ssh(format!("Terminal write failed: {e}")))?;
        Ok(())
    }

    pub async fn resize(&self, session_id: &str, cols: u32, rows: u32) -> AppResult<()> {
        let guard = self.sessions.lock().await;
        let session = guard
            .get(session_id)
            .ok_or_else(|| AppError::NotFound(format!("Terminal session {session_id}")))?;
        session
            .writer
            .window_change(cols.max(20), rows.max(5), 0, 0)
            .await
            .map_err(|e| AppError::Ssh(format!("Terminal resize failed: {e}")))?;
        Ok(())
    }

    pub async fn close(&self, session_id: &str) {
        let removed = {
            let mut guard = self.sessions.lock().await;
            guard.remove(session_id)
        };
        if let Some(session) = removed {
            let _ = session.writer.eof().await;
            let _ = session.writer.close().await;
        }
    }

    pub async fn close_for_server(&self, server_id: &str) {
        let to_close: Vec<TerminalSession> = {
            let mut guard = self.sessions.lock().await;
            let keys: Vec<String> = guard
                .iter()
                .filter(|(_, s)| s.server_id == server_id)
                .map(|(k, _)| k.clone())
                .collect();
            keys.into_iter().filter_map(|k| guard.remove(&k)).collect()
        };
        for session in to_close {
            let _ = session.writer.eof().await;
            let _ = session.writer.close().await;
        }
    }

    pub async fn close_all(&self) {
        let all: Vec<TerminalSession> = {
            let mut guard = self.sessions.lock().await;
            guard.drain().map(|(_, v)| v).collect()
        };
        for session in all {
            let _ = session.writer.eof().await;
            let _ = session.writer.close().await;
        }
    }
}
