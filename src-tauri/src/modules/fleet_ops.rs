use std::time::Instant;

use serde::{Deserialize, Serialize};
use tokio::task::JoinSet;

use crate::error::{AppError, AppResult};
use crate::ssh::pool::SshPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchExecItemResult {
    pub server_id: String,
    pub server_name: String,
    pub ok: bool,
    pub exit_code: u32,
    pub duration_ms: u64,
    pub stdout: String,
    pub stderr: String,
    pub error: Option<String>,
}

pub async fn batch_exec_across_fleet(
    pool: &SshPool,
    targets: Vec<(String, String)>, // (server_id, server_name)
    command: &str,
    timeout_secs: u64,
) -> AppResult<Vec<BatchExecItemResult>> {
    let cmd = command.trim().to_string();
    if cmd.is_empty() {
        return Err(AppError::InvalidInput("Command cannot be empty.".into()));
    }
    if targets.is_empty() {
        return Err(AppError::InvalidInput(
            "Select at least one connected VPS node.".into(),
        ));
    }

    // Grab handles upfront so tasks execute truly concurrently across all target VPSes
    let mut join_set = JoinSet::new();
    for (server_id, server_name) in targets {
        let handle_res = pool.get_handle(&server_id).await;
        let cmd_clone = cmd.clone();
        join_set.spawn(async move {
            let started = Instant::now();
            let handle_arc = match handle_res {
                Ok(h) => h,
                Err(e) => {
                    return BatchExecItemResult {
                        server_id,
                        server_name,
                        ok: false,
                        exit_code: 1,
                        duration_ms: started.elapsed().as_millis() as u64,
                        stdout: String::new(),
                        stderr: String::new(),
                        error: Some(e.to_string()),
                    };
                }
            };

            let mut handle = handle_arc.lock().await;
            match crate::ssh::pool::exec_on_handle(&mut handle, &cmd_clone, timeout_secs).await {
                Ok(out) => BatchExecItemResult {
                    server_id,
                    server_name,
                    ok: out.exit_code == 0,
                    exit_code: out.exit_code,
                    duration_ms: started.elapsed().as_millis() as u64,
                    stdout: out.stdout,
                    stderr: out.stderr,
                    error: None,
                },
                Err(e) => BatchExecItemResult {
                    server_id,
                    server_name,
                    ok: false,
                    exit_code: 1,
                    duration_ms: started.elapsed().as_millis() as u64,
                    stdout: String::new(),
                    stderr: String::new(),
                    error: Some(e.to_string()),
                },
            }
        });
    }

    let mut results = Vec::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok(item) = res {
            results.push(item);
        }
    }
    results.sort_by(|a, b| a.server_name.cmp(&b.server_name));
    Ok(results)
}
