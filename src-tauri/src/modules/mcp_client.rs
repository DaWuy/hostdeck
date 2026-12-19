use std::collections::HashMap;
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use crate::db::Database;
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerRecord {
    pub id: String,
    pub name: String,
    pub transport: String, // "stdio" | "http"
    pub command: String,
    pub args: Vec<String>,
    pub url: String,
    pub secret_keys: Vec<String>,
    pub has_secrets: bool,
    pub enabled: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertMcpServerInput {
    pub id: Option<String>,
    pub name: String,
    pub transport: String,
    pub command: String,
    pub args: Vec<String>,
    pub url: String,
    pub secrets: Option<HashMap<String, String>>,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub server_id: String,
    pub server_name: String,
    pub name: String,
    pub full_name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpTestResult {
    pub ok: bool,
    pub server_name: String,
    pub protocol_version: String,
    pub tools: Vec<McpToolInfo>,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct DecryptedMcpServer {
    pub record: McpServerRecord,
    pub secrets: HashMap<String, String>,
}

pub fn make_tool_slug(name: &str) -> String {
    let mut s = String::with_capacity(name.len());
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            s.push(c.to_ascii_lowercase());
        } else if !s.ends_with('_') {
            s.push('_');
        }
    }
    let trimmed = s.trim_matches('_');
    if trimmed.is_empty() {
        "mcp".to_string()
    } else {
        trimmed.chars().take(24).collect()
    }
}

pub fn make_full_tool_name(server_name: &str, tool_name: &str) -> String {
    let slug = make_tool_slug(server_name);
    let clean_tool: String = tool_name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    format!("mcp__{slug}__{clean_tool}")
}

/// Test connecting to an MCP server and list all of its tools.
pub async fn test_server(srv: &DecryptedMcpServer) -> McpTestResult {
    match list_tools_for_server(srv).await {
        Ok((proto, tools)) => McpTestResult {
            ok: true,
            server_name: srv.record.name.clone(),
            protocol_version: proto,
            message: format!("Connected · {} tool(s) discovered.", tools.len()),
            tools,
        },
        Err(e) => McpTestResult {
            ok: false,
            server_name: srv.record.name.clone(),
            protocol_version: String::new(),
            tools: Vec::new(),
            message: e.to_string(),
        },
    }
}

/// Discover tools across all enabled MCP servers in parallel.
pub async fn discover_enabled_tools(
    db: &Database,
    master_key: &[u8; 32],
) -> Vec<(McpToolInfo, DecryptedMcpServer)> {
    let servers = match db.list_decrypted_mcp_servers(master_key) {
        Ok(list) => list.into_iter().filter(|s| s.record.enabled).collect::<Vec<_>>(),
        Err(_) => return Vec::new(),
    };

    let mut handles = Vec::new();
    for srv in servers {
        handles.push(tokio::spawn(async move {
            match tokio::time::timeout(Duration::from_secs(12), list_tools_for_server(&srv)).await {
                Ok(Ok((_, tools))) => tools
                    .into_iter()
                    .map(|t| (t, srv.clone()))
                    .collect::<Vec<_>>(),
                _ => Vec::new(),
            }
        }));
    }

    let mut all = Vec::new();
    for h in handles {
        if let Ok(mut items) = h.await {
            all.append(&mut items);
        }
    }
    all
}

pub async fn list_tools_for_server(
    srv: &DecryptedMcpServer,
) -> AppResult<(String, Vec<McpToolInfo>)> {
    let (proto, raw_result) = match srv.record.transport.as_str() {
        "stdio" => stdio_rpc(srv, "tools/list", json!({})).await?,
        "http" => http_rpc(srv, "tools/list", json!({})).await?,
        other => return Err(AppError::InvalidInput(format!("Unsupported MCP transport: {other}"))),
    };

    let mut tools = Vec::new();
    if let Some(arr) = raw_result.get("tools").and_then(|v| v.as_array()) {
        for item in arr {
            let Some(name) = item.get("name").and_then(|v| v.as_str()) else {
                continue;
            };
            let description = item
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let input_schema = item
                .get("inputSchema")
                .cloned()
                .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));

            tools.push(McpToolInfo {
                server_id: srv.record.id.clone(),
                server_name: srv.record.name.clone(),
                full_name: make_full_tool_name(&srv.record.name, name),
                name: name.to_string(),
                description,
                input_schema,
            });
        }
    }

    Ok((proto, tools))
}

pub async fn call_tool(
    srv: &DecryptedMcpServer,
    tool_name: &str,
    arguments: Value,
) -> AppResult<String> {
    let params = json!({
        "name": tool_name,
        "arguments": if arguments.is_object() { arguments } else { json!({}) }
    });
    let (_, raw_result) = match srv.record.transport.as_str() {
        "stdio" => stdio_rpc(srv, "tools/call", params).await?,
        "http" => http_rpc(srv, "tools/call", params).await?,
        other => return Err(AppError::InvalidInput(format!("Unsupported MCP transport: {other}"))),
    };

    Ok(extract_mcp_tool_text(&raw_result))
}

pub fn extract_mcp_tool_text(result: &Value) -> String {
    if let Some(arr) = result.get("content").and_then(|v| v.as_array()) {
        let parts: Vec<String> = arr
            .iter()
            .filter_map(|item| {
                if let Some(t) = item.get("text").and_then(|v| v.as_str()) {
                    Some(t.to_string())
                } else {
                    Some(item.to_string())
                }
            })
            .collect();
        if !parts.is_empty() {
            return parts.join("\n");
        }
    }
    serde_json::to_string_pretty(result).unwrap_or_else(|_| result.to_string())
}

// --- Stdio JSON-RPC 2.0 Transport ---

async fn stdio_rpc(
    srv: &DecryptedMcpServer,
    method: &str,
    params: Value,
) -> AppResult<(String, Value)> {
    let cmd_str = srv.record.command.trim();
    if cmd_str.is_empty() {
        return Err(AppError::InvalidInput("MCP stdio command is required.".into()));
    }

    let mut cmd = build_stdio_command(cmd_str, &srv.record.args);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (k, v) in &srv.secrets {
        if !k.trim().is_empty() {
            cmd.env(k.trim(), v);
        }
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| AppError::Io(format!("Cannot start MCP command '{cmd_str}': {e}")))?;

    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| AppError::Io("Failed to open MCP stdin".into()))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::Io("Failed to open MCP stdout".into()))?;
    let mut reader = BufReader::new(stdout).lines();

    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "Hostdeck", "version": "1.0.0" }
        }
    });
    write_json_line(&mut stdin, &init_req).await?;

    let init_resp = read_rpc_response(&mut reader, 1, Duration::from_secs(18)).await?;
    let proto = init_resp
        .pointer("/result/protocolVersion")
        .and_then(|v| v.as_str())
        .unwrap_or("2024-11-05")
        .to_string();

    let notif = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    write_json_line(&mut stdin, &notif).await?;

    let call_req = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": method,
        "params": params
    });
    write_json_line(&mut stdin, &call_req).await?;

    let call_resp = read_rpc_response(&mut reader, 2, Duration::from_secs(25)).await?;
    let _ = child.kill().await;

    if let Some(err) = call_resp.get("error") {
        let msg = err
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("MCP JSON-RPC error");
        return Err(AppError::Ssh(format!("MCP error: {msg}")));
    }
    Ok((proto, call_resp.get("result").cloned().unwrap_or(Value::Null)))
}

fn build_stdio_command(cmd_str: &str, args: &[String]) -> Command {
    #[cfg(target_os = "windows")]
    {
        // On Windows, `npx`, `npm`, `pnpm`, `yarn`, `uvx` are .cmd shims and need cmd /C
        let lower = cmd_str.to_ascii_lowercase();
        let needs_cmd = matches!(
            lower.as_str(),
            "npx" | "npm" | "pnpm" | "yarn" | "bunx"
        ) || lower.ends_with(".cmd")
            || lower.ends_with(".bat");

        let mut c = if needs_cmd {
            let mut shell = Command::new("cmd");
            shell.arg("/C").arg(cmd_str).args(args);
            shell
        } else {
            let mut direct = Command::new(cmd_str);
            direct.args(args);
            direct
        };
        // CREATE_NO_WINDOW prevents flashing black console windows on Windows
        c.creation_flags(0x08000000);
        c
    }
    #[cfg(not(target_os = "windows"))]
    {
        let mut c = Command::new(cmd_str);
        c.args(args);
        c
    }
}

async fn write_json_line(stdin: &mut tokio::process::ChildStdin, val: &Value) -> AppResult<()> {
    let mut line = serde_json::to_string(val)
        .map_err(|e| AppError::Io(format!("JSON serialize failed: {e}")))?;
    line.push('\n');
    stdin
        .write_all(line.as_bytes())
        .await
        .map_err(|e| AppError::Io(format!("MCP stdin write failed: {e}")))?;
    stdin
        .flush()
        .await
        .map_err(|e| AppError::Io(format!("MCP stdin flush failed: {e}")))?;
    Ok(())
}

async fn read_rpc_response(
    reader: &mut tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
    expected_id: u64,
    timeout: Duration,
) -> AppResult<Value> {
    tokio::time::timeout(timeout, async {
        while let Ok(Some(line)) = reader.next_line().await {
            let t = line.trim();
            if !t.starts_with('{') {
                continue;
            }
            if let Ok(v) = serde_json::from_str::<Value>(t) {
                if v.get("id").and_then(|x| x.as_u64()) == Some(expected_id) {
                    return Ok(v);
                }
            }
        }
        Err(AppError::Io("MCP server closed stdout before responding.".into()))
    })
    .await
    .map_err(|_| AppError::Io("MCP stdio request timed out.".into()))?
}

// --- Streamable HTTP JSON-RPC 2.0 Transport ---

async fn http_rpc(
    srv: &DecryptedMcpServer,
    method: &str,
    params: Value,
) -> AppResult<(String, Value)> {
    let url = srv.record.url.trim();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(AppError::InvalidInput(
            "MCP HTTP URL must start with http:// or https://".into(),
        ));
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|e| AppError::Io(format!("HTTP client error: {e}")))?;

    let send = |payload: Value, session_id: Option<&str>| {
        let mut req = client
            .post(url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream");
        if let Some(sid) = session_id {
            req = req.header("Mcp-Session-Id", sid);
        }
        for (k, v) in &srv.secrets {
            if !k.trim().is_empty() {
                req = req.header(k.trim(), v.trim());
            }
        }
        req.json(&payload).send()
    };

    // 1. Initialize
    let init_payload = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "Hostdeck", "version": "1.0.0" }
        }
    });
    let init_http = send(init_payload, None)
        .await
        .map_err(|e| AppError::Ssh(format!("MCP HTTP connect failed: {e}")))?;
    if !init_http.status().is_success() {
        let st = init_http.status();
        let body = init_http.text().await.unwrap_or_default();
        return Err(AppError::Ssh(format!(
            "MCP HTTP {st}: {}",
            body.chars().take(240).collect::<String>()
        )));
    }
    let session_id = init_http
        .headers()
        .get("mcp-session-id")
        .and_then(|h| h.to_str().ok())
        .map(str::to_string);
    let init_text = init_http.text().await.unwrap_or_default();
    let init_json = parse_json_or_sse(&init_text).unwrap_or(Value::Null);
    let proto = init_json
        .pointer("/result/protocolVersion")
        .and_then(|v| v.as_str())
        .unwrap_or("2024-11-05")
        .to_string();

    // 2. notifications/initialized (best-effort)
    let _ = send(
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        session_id.as_deref(),
    )
    .await;

    // 3. Method call (tools/list or tools/call)
    let call_payload = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": method,
        "params": params
    });
    let call_http = send(call_payload, session_id.as_deref())
        .await
        .map_err(|e| AppError::Ssh(format!("MCP HTTP {method} failed: {e}")))?;
    if !call_http.status().is_success() {
        let st = call_http.status();
        let body = call_http.text().await.unwrap_or_default();
        return Err(AppError::Ssh(format!(
            "MCP HTTP {st}: {}",
            body.chars().take(240).collect::<String>()
        )));
    }
    let call_text = call_http.text().await.unwrap_or_default();
    let call_json = parse_json_or_sse(&call_text)
        .ok_or_else(|| AppError::Ssh("Invalid JSON/SSE response from MCP HTTP server.".into()))?;

    if let Some(err) = call_json.get("error") {
        let msg = err
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("MCP JSON-RPC error");
        return Err(AppError::Ssh(format!("MCP error: {msg}")));
    }
    Ok((proto, call_json.get("result").cloned().unwrap_or(Value::Null)))
}

pub fn parse_json_or_sse(body: &str) -> Option<Value> {
    let t = body.trim();
    if t.starts_with('{') {
        if let Ok(v) = serde_json::from_str::<Value>(t) {
            return Some(v);
        }
    }
    // Parse SSE lines: `data: {...}`
    let mut last_json: Option<Value> = None;
    for line in body.lines() {
        let lt = line.trim();
        if let Some(data) = lt.strip_prefix("data:") {
            let d = data.trim();
            if d.starts_with('{') {
                if let Ok(v) = serde_json::from_str::<Value>(d) {
                    if v.get("result").is_some() || v.get("error").is_some() {
                        return Some(v);
                    }
                    last_json = Some(v);
                }
            }
        }
    }
    last_json
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_plain_json_and_sse_mcp_payloads() {
        let plain = r#"{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}"#;
        assert!(parse_json_or_sse(plain).unwrap().get("result").is_some());

        let sse = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[{\"name\":\"ping\"}]}}\n\n";
        let v = parse_json_or_sse(sse).unwrap();
        assert_eq!(v["result"]["tools"][0]["name"], "ping");
    }

    #[test]
    fn builds_safe_namespaced_tool_names() {
        assert_eq!(
            make_full_tool_name("Cloudflare MCP!", "dns.list_records"),
            "mcp__cloudflare_mcp__dns_list_records"
        );
    }
}
