use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::modules::mcp_client::{self, DecryptedMcpServer};
use crate::modules::mcp_server;
use crate::monitor::MonitorCache;
use crate::ssh::pool::SshPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSettings {
    pub provider: String, // "offline" | "ollama" | "openai" | "gemini" | "claude"
    pub endpoint_url: String,
    pub model: String,
    pub has_api_key: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAiSettingsInput {
    pub provider: String,
    pub endpoint_url: String,
    pub model: String,
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestedCommand {
    pub label: String,
    pub command: String,
    pub risk: String, // "safe" | "caution"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiAnalysisResult {
    pub provider_used: String,
    pub summary: String,
    pub root_cause: String,
    pub recommendations: Vec<String>,
    pub suggested_commands: Vec<SuggestedCommand>,
}

// --- Multi-turn AI Chat + Tool Calling + MCP ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
    pub source: String, // "vps" | "mcp"
    pub risk: String,   // "read" | "write"
    pub server_name: Option<String>,
    pub mcp_server_id: Option<String>,
    pub mcp_tool_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thought_signature: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiExecutedTool {
    pub id: String,
    pub name: String,
    pub source: String,
    pub arguments: Value,
    pub output: String,
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatMessage {
    pub role: String, // "user" | "assistant" | "tool"
    pub content: String,
    #[serde(default)]
    pub tool_calls: Vec<AiToolCall>,
    pub tool_call_id: Option<String>,
    pub tool_name: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatRequest {
    pub messages: Vec<AiChatMessage>,
    pub server_id: Option<String>,
    pub include_mcp: bool,
    pub auto_run_readonly: bool,
    pub lang: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatResponse {
    pub provider_used: String,
    pub assistant_message: String,
    pub executed_tools: Vec<AiExecutedTool>,
    pub pending_tool_calls: Vec<AiToolCall>,
}

#[derive(Debug, Clone)]
struct ToolSpec {
    name: String,
    description: String,
    parameters: Value,
    source: String, // "vps" | "mcp"
    risk: String,   // "read" | "write"
    mcp_server: Option<DecryptedMcpServer>,
    mcp_tool_name: Option<String>,
}

struct LlmToolCall {
    id: String,
    name: String,
    arguments: Value,
    thought_signature: Option<String>,
}

struct LlmTurnOutput {
    text: String,
    tool_calls: Vec<LlmToolCall>,
}

pub async fn gather_vps_error_context(pool: &SshPool, server_id: &str) -> AppResult<String> {
    let cmd = r#"echo "=== FAILED SERVICES ==="
systemctl --failed --no-pager --no-legend 2>/dev/null || true
echo "=== RECENT ERRORS (journalctl -p err) ==="
journalctl -p err -n 35 --no-pager -o short-iso 2>/dev/null || tail -n 35 /var/log/syslog 2>/dev/null || true"#;
    let out = pool.exec_command(server_id, cmd, 15).await?;
    Ok(out.stdout)
}

fn build_vps_tool_specs(has_connected_server: bool) -> Vec<ToolSpec> {
    if !has_connected_server {
        return Vec::new();
    }
    vec![
        ToolSpec {
            name: "vps_get_metrics".into(),
            description: "Read live CPU, RAM, disk, network, uptime, and top processes on the selected Linux VPS.".into(),
            parameters: json!({ "type": "object", "properties": {} }),
            source: "vps".into(),
            risk: "read".into(),
            mcp_server: None,
            mcp_tool_name: None,
        },
        ToolSpec {
            name: "vps_read_logs".into(),
            description: "Read failed systemd services and recent journalctl error logs (optionally for a specific unit like cloudflared.service or nginx.service).".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "unit": { "type": "string", "description": "Optional systemd unit name" },
                    "lines": { "type": "integer", "description": "Lines to fetch (default 50)" }
                }
            }),
            source: "vps".into(),
            risk: "read".into(),
            mcp_server: None,
            mcp_tool_name: None,
        },
        ToolSpec {
            name: "vps_docker_overview".into(),
            description: "List Docker containers, images, and Compose stacks on the selected VPS.".into(),
            parameters: json!({ "type": "object", "properties": {} }),
            source: "vps".into(),
            risk: "read".into(),
            mcp_server: None,
            mcp_tool_name: None,
        },
        ToolSpec {
            name: "vps_cf_tunnel_status".into(),
            description: "Inspect Cloudflare Tunnel (cloudflared) service status, edge POPs, config.yml ingress routes, and recent logs.".into(),
            parameters: json!({ "type": "object", "properties": {} }),
            source: "vps".into(),
            risk: "read".into(),
            mcp_server: None,
            mcp_tool_name: None,
        },
        ToolSpec {
            name: "vps_list_ports".into(),
            description: "List listening TCP/UDP ports and owning processes (ss -tulpn).".into(),
            parameters: json!({ "type": "object", "properties": {} }),
            source: "vps".into(),
            risk: "read".into(),
            mcp_server: None,
            mcp_tool_name: None,
        },
        ToolSpec {
            name: "vps_list_dir".into(),
            description: "List files and folders inside an absolute directory path on the selected VPS.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Absolute Linux path e.g. /etc/cloudflared or /root" }
                },
                "required": ["path"]
            }),
            source: "vps".into(),
            risk: "read".into(),
            mcp_server: None,
            mcp_tool_name: None,
        },
        ToolSpec {
            name: "vps_read_file".into(),
            description: "Read a text/config file on the selected VPS via SFTP.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Absolute file path" }
                },
                "required": ["path"]
            }),
            source: "vps".into(),
            risk: "read".into(),
            mcp_server: None,
            mcp_tool_name: None,
        },
        ToolSpec {
            name: "vps_exec_command".into(),
            description: "Run a Linux shell command on the selected VPS. Requires user confirmation before running; use for fixes, restarts, package installs, or custom inspections.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "command": { "type": "string", "description": "Shell command to execute" }
                },
                "required": ["command"]
            }),
            source: "vps".into(),
            risk: "write".into(),
            mcp_server: None,
            mcp_tool_name: None,
        },
    ]
}

pub async fn run_ai_chat(
    settings: &AiSettings,
    api_key: Option<&str>,
    master_key: &[u8; 32],
    db: &Database,
    ssh_pool: &SshPool,
    monitor: &MonitorCache,
    req: &AiChatRequest,
) -> AppResult<AiChatResponse> {
    if settings.provider == "offline" {
        let last_user = req
            .messages
            .iter()
            .rev()
            .find(|m| m.role == "user")
            .map(|m| m.content.as_str())
            .unwrap_or("");
        let diag = run_offline_heuristics(last_user, last_user);
        let msg = if req.lang == "vi" {
            format!(
                "Chưa cấu hình API Key (đang ở chế độ Offline).\n\n{}\n\nChọn ChatGPT, Gemini, Claude hoặc Ollama ở góc trên để bật AI Chat.",
                diag.root_cause
            )
        } else {
            format!(
                "No LLM provider configured (Offline mode).\n\n{}\n\nConfigure OpenAI, Gemini, Claude, or Ollama above to enable AI Chat.",
                diag.root_cause
            )
        };
        return Ok(AiChatResponse {
            provider_used: "Offline".into(),
            assistant_message: msg,
            executed_tools: Vec::new(),
            pending_tool_calls: Vec::new(),
        });
    }

    if settings.provider != "ollama" && api_key.unwrap_or("").trim().is_empty() {
        return Err(AppError::InvalidInput(if req.lang == "vi" {
            format!("Chưa nhập API Key cho {}. Bấm nút cấu hình AI phía trên để dán key.", settings.provider)
        } else {
            format!("Missing API Key for {}. Configure your API key above.", settings.provider)
        }));
    }

    // Check active server context
    let active_server = match req.server_id.as_deref() {
        Some(sid) if !sid.is_empty() => {
            let conn_map = ssh_pool.connected_summary().await;
            let connected = conn_map.contains_key(sid);
            let srv_info = db
                .list_servers(&conn_map)
                .ok()
                .and_then(|list| list.into_iter().find(|s| s.id == sid));
            srv_info.map(|s| (s, connected))
        }
        _ => None,
    };

    let has_connected = active_server.as_ref().map(|(_, c)| *c).unwrap_or(false);
    let mut specs = build_vps_tool_specs(has_connected);

    // Discover tools from enabled external MCP servers
    if req.include_mcp {
        let mcp_tools = mcp_client::discover_enabled_tools(db, master_key).await;
        for (tool_info, srv) in mcp_tools {
            specs.push(ToolSpec {
                name: tool_info.full_name.clone(),
                description: format!("[MCP: {}] {}", tool_info.server_name, tool_info.description),
                parameters: tool_info.input_schema.clone(),
                source: "mcp".into(),
                risk: "write".into(),
                mcp_server: Some(srv),
                mcp_tool_name: Some(tool_info.name),
            });
        }
    }

    let spec_map: HashMap<String, ToolSpec> = specs
        .iter()
        .map(|s| (s.name.clone(), s.clone()))
        .collect();

    let server_ctx = match &active_server {
        Some((srv, true)) => format!(
            "Active connected Linux VPS: name='{}', group='{}', os='{}'. Use the built-in vps_* tools to inspect real state instead of guessing.",
            srv.name,
            srv.group_name,
            srv.os_info.as_deref().unwrap_or("Linux")
        ),
        Some((srv, false)) => format!(
            "Selected VPS '{}' is currently offline (not connected via SSH).",
            srv.name
        ),
        None => "No VPS selected right now.".into(),
    };

    let lang_rule = if req.lang == "vi" {
        "Respond concisely in natural Vietnamese (use standard Linux/DevOps terms like Online, Offline, Docker, Cloudflare Tunnel, UFW). No filler."
    } else {
        "Respond concisely in clear technical English. No filler."
    };

    let system_prompt = format!(
        "You are Hostdeck's Linux VPS assistant. {lang_rule}\n{server_ctx}\n\
         When diagnosing issues, prefer read-only inspection tools first (`vps_get_metrics`, `vps_read_logs`, `vps_docker_overview`, `vps_cf_tunnel_status`, `vps_list_ports`, `vps_read_file`). \
         For changes or shell commands, call `vps_exec_command` (the user will review and confirm before it runs)."
    );

    let mut conv = req.messages.clone();
    let mut executed_tools: Vec<AiExecutedTool> = Vec::new();
    let provider_label = format!("{} · {}", settings.provider, settings.model);

    // Up to 4 autonomous read-only tool rounds; pause immediately on any write/MCP call!
    for _round in 0..4 {
        let turn = call_llm_with_tools(settings, api_key, &system_prompt, &conv, &specs).await?;
        if turn.tool_calls.is_empty() {
            return Ok(AiChatResponse {
                provider_used: provider_label,
                assistant_message: turn.text,
                executed_tools,
                pending_tool_calls: Vec::new(),
            });
        }

        let mapped_calls: Vec<AiToolCall> = turn
            .tool_calls
            .into_iter()
            .map(|tc| {
                let spec = spec_map.get(&tc.name);
                AiToolCall {
                    id: tc.id,
                    name: tc.name,
                    arguments: tc.arguments,
                    source: spec.map(|s| s.source.clone()).unwrap_or_else(|| "vps".into()),
                    risk: spec.map(|s| s.risk.clone()).unwrap_or_else(|| "write".into()),
                    server_name: spec
                        .and_then(|s| s.mcp_server.as_ref())
                        .map(|m| m.record.name.clone()),
                    mcp_server_id: spec
                        .and_then(|s| s.mcp_server.as_ref())
                        .map(|m| m.record.id.clone()),
                    mcp_tool_name: spec.and_then(|s| s.mcp_tool_name.clone()),
                    thought_signature: tc.thought_signature,
                }
            })
            .collect();

        let all_readonly = req.auto_run_readonly
            && mapped_calls.iter().all(|tc| tc.source == "vps" && tc.risk == "read");

        if !all_readonly {
            return Ok(AiChatResponse {
                provider_used: provider_label,
                assistant_message: turn.text,
                executed_tools,
                pending_tool_calls: mapped_calls,
            });
        }

        // Auto-execute read-only VPS inspection tools and feed back to the LLM
        conv.push(AiChatMessage {
            role: "assistant".into(),
            content: turn.text,
            tool_calls: mapped_calls.clone(),
            tool_call_id: None,
            tool_name: None,
        });

        for tc in mapped_calls {
            let exec_res = execute_single_tool(
                &tc,
                req.server_id.as_deref(),
                master_key,
                db,
                ssh_pool,
                monitor,
            )
            .await;

            let (ok, output) = match exec_res {
                Ok(out) => (true, out),
                Err(e) => (false, format!("Error: {e}")),
            };
            let trimmed: String = output.chars().take(12_000).collect();
            executed_tools.push(AiExecutedTool {
                id: tc.id.clone(),
                name: tc.name.clone(),
                source: tc.source.clone(),
                arguments: tc.arguments.clone(),
                output: trimmed.clone(),
                ok,
            });
            conv.push(AiChatMessage {
                role: "tool".into(),
                content: trimmed,
                tool_calls: Vec::new(),
                tool_call_id: Some(tc.id),
                tool_name: Some(tc.name),
            });
        }
    }

    // Final synthesis turn without requesting more tools
    let final_turn = call_llm_with_tools(settings, api_key, &system_prompt, &conv, &[]).await?;
    Ok(AiChatResponse {
        provider_used: provider_label,
        assistant_message: final_turn.text,
        executed_tools,
        pending_tool_calls: Vec::new(),
    })
}

pub async fn execute_single_tool(
    tool_call: &AiToolCall,
    server_id: Option<&str>,
    master_key: &[u8; 32],
    db: &Database,
    ssh_pool: &SshPool,
    monitor: &MonitorCache,
) -> AppResult<String> {
    if tool_call.source == "mcp" {
        let mcp_id = tool_call
            .mcp_server_id
            .as_deref()
            .ok_or_else(|| AppError::InvalidInput("Missing mcpServerId".into()))?;
        let raw_tool = tool_call
            .mcp_tool_name
            .as_deref()
            .unwrap_or(&tool_call.name);
        let srv = db.get_decrypted_mcp_server(mcp_id, master_key)?;
        let out = mcp_client::call_tool(&srv, raw_tool, tool_call.arguments.clone()).await?;
        db.log_audit(
            server_id,
            &format!("mcp_client.{raw_tool}"),
            &srv.record.name,
            "ok",
            "Executed external MCP tool via AI Chat",
        );
        return Ok(out);
    }

    let sid = server_id
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| AppError::InvalidInput("No VPS selected.".into()))?;

    let mut args = if tool_call.arguments.is_object() {
        tool_call.arguments.clone()
    } else {
        json!({})
    };
    if let Some(obj) = args.as_object_mut() {
        obj.insert("serverId".into(), Value::String(sid.to_string()));
    }

    let out = mcp_server::execute_hostdeck_tool(&tool_call.name, &args, true, db, ssh_pool, monitor)
        .await?;

    if tool_call.name == "vps_exec_command" {
        let cmd = args.get("command").and_then(|v| v.as_str()).unwrap_or("");
        db.log_audit(
            Some(sid),
            "ai.exec_command",
            &cmd.chars().take(120).collect::<String>(),
            "ok",
            "User-approved command executed via AI Chat",
        );
    }
    Ok(out)
}

// --- Provider Adapters with Native Tool Calling ---

async fn call_llm_with_tools(
    settings: &AiSettings,
    api_key: Option<&str>,
    system_prompt: &str,
    messages: &[AiChatMessage],
    tools: &[ToolSpec],
) -> AppResult<LlmTurnOutput> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| AppError::Io(format!("HTTP client error: {e}")))?;

    match settings.provider.as_str() {
        "openai" => call_openai_chat(&client, settings, api_key.unwrap_or(""), system_prompt, messages, tools).await,
        "gemini" => call_gemini_chat(&client, settings, api_key.unwrap_or(""), system_prompt, messages, tools).await,
        "claude" => call_claude_chat(&client, settings, api_key.unwrap_or(""), system_prompt, messages, tools).await,
        "ollama" => call_ollama_chat(&client, settings, system_prompt, messages, tools).await,
        other => Err(AppError::InvalidInput(format!("Unsupported AI provider: {other}"))),
    }
}

async fn call_openai_chat(
    client: &reqwest::Client,
    settings: &AiSettings,
    api_key: &str,
    system_prompt: &str,
    messages: &[AiChatMessage],
    tools: &[ToolSpec],
) -> AppResult<LlmTurnOutput> {
    let base = if settings.endpoint_url.trim().is_empty() {
        "https://api.openai.com/v1"
    } else {
        settings.endpoint_url.trim().trim_end_matches('/')
    };
    let url = format!("{base}/chat/completions");

    let mut api_msgs = vec![json!({ "role": "system", "content": system_prompt })];
    for m in messages {
        match m.role.as_str() {
            "user" => api_msgs.push(json!({ "role": "user", "content": m.content })),
            "assistant" => {
                if m.tool_calls.is_empty() {
                    api_msgs.push(json!({ "role": "assistant", "content": m.content }));
                } else {
                    let tcs: Vec<Value> = m
                        .tool_calls
                        .iter()
                        .map(|tc| {
                            json!({
                                "id": tc.id,
                                "type": "function",
                                "function": {
                                    "name": tc.name,
                                    "arguments": serde_json::to_string(&tc.arguments).unwrap_or_else(|_| "{}".into())
                                }
                            })
                        })
                        .collect();
                    api_msgs.push(json!({
                        "role": "assistant",
                        "content": if m.content.is_empty() { Value::Null } else { Value::String(m.content.clone()) },
                        "tool_calls": tcs
                    }));
                }
            }
            "tool" => {
                api_msgs.push(json!({
                    "role": "tool",
                    "tool_call_id": m.tool_call_id.as_deref().unwrap_or("call_1"),
                    "content": m.content
                }));
            }
            _ => {}
        }
    }

    let mut body = json!({
        "model": if settings.model.trim().is_empty() { "gpt-4.1-mini" } else { settings.model.trim() },
        "temperature": 0.2,
        "messages": api_msgs,
    });
    if !tools.is_empty() {
        let tool_defs: Vec<Value> = tools
            .iter()
            .map(|t| {
                json!({
                    "type": "function",
                    "function": {
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.parameters
                    }
                })
            })
            .collect();
        body["tools"] = Value::Array(tool_defs);
    }

    let resp = client
        .post(&url)
        .bearer_auth(api_key.trim())
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::Ai(format!("OpenAI request failed: {e}")))?;
    if !resp.status().is_success() {
        let st = resp.status();
        let err_body = resp.text().await.unwrap_or_default();
        return Err(AppError::Ai(format!(
            "OpenAI HTTP {st}: {}",
            err_body.chars().take(320).collect::<String>()
        )));
    }

    let v: Value = resp
        .json()
        .await
        .map_err(|e| AppError::Ai(format!("Invalid OpenAI JSON: {e}")))?;
    let msg = &v["choices"][0]["message"];
    let text = msg["content"].as_str().unwrap_or("").to_string();
    let mut tool_calls = Vec::new();
    if let Some(arr) = msg["tool_calls"].as_array() {
        for (idx, tc) in arr.iter().enumerate() {
            let id = tc["id"]
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| format!("call_{idx}"));
            if let Some(name) = tc["function"]["name"].as_str() {
                let args_str = tc["function"]["arguments"].as_str().unwrap_or("{}");
                let args: Value = serde_json::from_str(args_str).unwrap_or_else(|_| json!({}));
                tool_calls.push(LlmToolCall {
                    id,
                    name: name.to_string(),
                    arguments: args,
                    thought_signature: None,
                });
            }
        }
    }

    Ok(LlmTurnOutput { text, tool_calls })
}

fn normalize_gemini_type(raw: &str) -> &'static str {
    match raw.to_ascii_lowercase().as_str() {
        "string" => "STRING",
        "number" => "NUMBER",
        "integer" => "INTEGER",
        "boolean" => "BOOLEAN",
        "array" => "ARRAY",
        "object" => "OBJECT",
        _ => "STRING",
    }
}

/// Convert arbitrary JSON Schema (built-in or external MCP) into a strict Gemini v1beta Schema.
/// Crucially keeps `properties` as a `name -> Schema` map (never inserting `"type"` inside `properties`).
fn sanitize_schema_for_gemini(val: &Value, is_root: bool) -> Value {
    let Some(map) = val.as_object() else {
        return json!({ "type": "STRING" });
    };

    // Unwrap simple `anyOf` / `oneOf` (commonly emitted by Pydantic / Zod MCP servers for Optional fields)
    let mut nullable = map.get("nullable").and_then(|v| v.as_bool()).unwrap_or(false);
    let effective_map = if let Some(variants) = map
        .get("anyOf")
        .or_else(|| map.get("oneOf"))
        .and_then(|v| v.as_array())
    {
        if variants
            .iter()
            .any(|x| x.get("type").and_then(|t| t.as_str()) == Some("null"))
        {
            nullable = true;
        }
        variants
            .iter()
            .find(|x| x.get("type").and_then(|t| t.as_str()) != Some("null"))
            .and_then(|x| x.as_object())
            .unwrap_or(map)
    } else {
        map
    };

    // Extract single Gemini Schema `type` (handle `"type": ["string", "null"]` union arrays)
    let inferred_type: &str = match effective_map.get("type") {
        Some(Value::String(s)) => normalize_gemini_type(s),
        Some(Value::Array(arr)) => {
            if arr.iter().any(|x| x.as_str() == Some("null")) {
                nullable = true;
            }
            arr.iter()
                .filter_map(|x| x.as_str())
                .find(|s| *s != "null")
                .map(normalize_gemini_type)
                .unwrap_or("STRING")
        }
        _ => {
            if effective_map.contains_key("properties") || is_root {
                "OBJECT"
            } else if effective_map.contains_key("items") {
                "ARRAY"
            } else {
                "STRING"
            }
        }
    };

    let mut out = serde_json::Map::new();
    let desc = map
        .get("description")
        .or_else(|| effective_map.get("description"))
        .and_then(|v| v.as_str());
    if let Some(d) = desc {
        if !d.trim().is_empty() {
            out.insert("description".into(), Value::String(d.to_string()));
        }
    }
    if nullable && !is_root {
        out.insert("nullable".into(), Value::Bool(true));
    }

    match inferred_type {
        "OBJECT" => {
            let mut props_out = serde_json::Map::new();
            if let Some(props) = effective_map.get("properties").and_then(|p| p.as_object()) {
                for (prop_name, prop_schema) in props {
                    props_out.insert(
                        prop_name.clone(),
                        sanitize_schema_for_gemini(prop_schema, false),
                    );
                }
            }

            if props_out.is_empty() && !is_root {
                // Gemini v1beta rejects nested OBJECT schemas with empty `properties`
                out.insert("type".into(), Value::String("STRING".into()));
                let next_desc = match out.get("description").and_then(|v| v.as_str()) {
                    Some(d) => format!("{d} (JSON object)"),
                    None => "JSON object".into(),
                };
                out.insert("description".into(), Value::String(next_desc));
            } else {
                out.insert("type".into(), Value::String("OBJECT".into()));
                if !props_out.is_empty() {
                    if let Some(req) = effective_map.get("required").and_then(|r| r.as_array()) {
                        let valid_req: Vec<Value> = req
                            .iter()
                            .filter_map(|v| v.as_str())
                            .filter(|k| props_out.contains_key(*k))
                            .map(|k| Value::String(k.to_string()))
                            .collect();
                        if !valid_req.is_empty() {
                            out.insert("required".into(), Value::Array(valid_req));
                        }
                    }
                    out.insert("properties".into(), Value::Object(props_out));
                }
            }
        }
        "ARRAY" => {
            out.insert("type".into(), Value::String("ARRAY".into()));
            let item_schema = effective_map
                .get("items")
                .map(|it| sanitize_schema_for_gemini(it, false))
                .unwrap_or_else(|| json!({ "type": "STRING" }));
            out.insert("items".into(), item_schema);
        }
        scalar => {
            out.insert("type".into(), Value::String(scalar.into()));
            if scalar == "STRING" {
                if let Some(en) = effective_map.get("enum").and_then(|v| v.as_array()) {
                    let strs: Vec<Value> = en
                        .iter()
                        .filter_map(|x| x.as_str())
                        .map(|s| Value::String(s.to_string()))
                        .collect();
                    if !strs.is_empty() {
                        out.insert("enum".into(), Value::Array(strs));
                    }
                }
            }
        }
    }

    Value::Object(out)
}

fn build_gemini_request_body(
    system_prompt: &str,
    messages: &[AiChatMessage],
    tools: &[ToolSpec],
) -> Value {
    let mut contents: Vec<Value> = Vec::new();
    let push_parts = |contents: &mut Vec<Value>, role: &str, mut new_parts: Vec<Value>| {
        if new_parts.is_empty() {
            return;
        }
        if let Some(last) = contents.last_mut() {
            if last.get("role").and_then(|r| r.as_str()) == Some(role) {
                if let Some(arr) = last.get_mut("parts").and_then(|p| p.as_array_mut()) {
                    arr.append(&mut new_parts);
                    return;
                }
            }
        }
        contents.push(json!({ "role": role, "parts": new_parts }));
    };

    for m in messages {
        match m.role.as_str() {
            "user" => {
                push_parts(&mut contents, "user", vec![json!({ "text": m.content })]);
            }
            "assistant" => {
                let mut parts: Vec<Value> = Vec::new();
                if !m.content.is_empty() {
                    parts.push(json!({ "text": m.content }));
                }
                for tc in &m.tool_calls {
                    let mut part = json!({
                        "functionCall": {
                            "name": tc.name,
                            "args": if tc.arguments.is_object() { tc.arguments.clone() } else { json!({}) }
                        }
                    });
                    if let Some(sig) = tc.thought_signature.as_deref() {
                        if !sig.is_empty() {
                            part["thoughtSignature"] = Value::String(sig.to_string());
                        }
                    }
                    parts.push(part);
                }
                push_parts(&mut contents, "model", parts);
            }
            "tool" => {
                // Consecutive tool responses merge into ONE `user` message with multiple `functionResponse` parts
                push_parts(
                    &mut contents,
                    "user",
                    vec![json!({
                        "functionResponse": {
                            "name": m.tool_name.as_deref().unwrap_or("tool"),
                            "response": { "result": m.content }
                        }
                    })],
                );
            }
            _ => {}
        }
    }

    let mut body = json!({
        "systemInstruction": { "parts": [{ "text": system_prompt }] },
        "contents": contents,
        "generationConfig": { "temperature": 0.2 }
    });

    if !tools.is_empty() {
        let decls: Vec<Value> = tools
            .iter()
            .map(|t| {
                let mut decl = json!({
                    "name": t.name,
                    "description": t.description,
                });
                let sanitized = sanitize_schema_for_gemini(&t.parameters, true);
                let has_props = sanitized
                    .get("properties")
                    .and_then(|p| p.as_object())
                    .map(|m| !m.is_empty())
                    .unwrap_or(false);
                if has_props {
                    decl["parameters"] = sanitized;
                }
                decl
            })
            .collect();
        body["tools"] = json!([{ "functionDeclarations": decls }]);
    }

    body
}

async fn call_gemini_chat(
    client: &reqwest::Client,
    settings: &AiSettings,
    api_key: &str,
    system_prompt: &str,
    messages: &[AiChatMessage],
    tools: &[ToolSpec],
) -> AppResult<LlmTurnOutput> {
    let base = if settings.endpoint_url.trim().is_empty() {
        "https://generativelanguage.googleapis.com/v1beta"
    } else {
        settings.endpoint_url.trim().trim_end_matches('/')
    };
    let model = if settings.model.trim().is_empty() {
        "gemini-2.5-flash"
    } else {
        settings.model.trim()
    };
    let url = format!("{base}/models/{model}:generateContent?key={}", api_key.trim());
    let body = build_gemini_request_body(system_prompt, messages, tools);

    let resp = client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::Ai(format!("Gemini request failed: {e}")))?;
    if !resp.status().is_success() {
        let st = resp.status();
        let err_body = resp.text().await.unwrap_or_default();
        return Err(AppError::Ai(format!(
            "Gemini HTTP {st}: {}",
            err_body.chars().take(480).collect::<String>()
        )));
    }

    let v: Value = resp
        .json()
        .await
        .map_err(|e| AppError::Ai(format!("Invalid Gemini JSON: {e}")))?;

    let mut text_parts = Vec::new();
    let mut tool_calls = Vec::new();
    if let Some(parts) = v["candidates"][0]["content"]["parts"].as_array() {
        for (idx, part) in parts.iter().enumerate() {
            if let Some(t) = part["text"].as_str() {
                if !part.get("thought").and_then(|b| b.as_bool()).unwrap_or(false) {
                    text_parts.push(t.to_string());
                }
            }
            if let Some(fc) = part.get("functionCall") {
                if let Some(name) = fc["name"].as_str() {
                    let args = fc.get("args").cloned().unwrap_or_else(|| json!({}));
                    let sig = part
                        .get("thoughtSignature")
                        .and_then(|s| s.as_str())
                        .map(str::to_string);
                    tool_calls.push(LlmToolCall {
                        id: format!("gem_call_{idx}"),
                        name: name.to_string(),
                        arguments: args,
                        thought_signature: sig,
                    });
                }
            }
        }
    }

    Ok(LlmTurnOutput {
        text: text_parts.join("\n"),
        tool_calls,
    })
}

fn build_claude_messages(messages: &[AiChatMessage]) -> Vec<Value> {
    let mut api_msgs: Vec<Value> = Vec::new();
    for m in messages {
        match m.role.as_str() {
            "user" => {
                api_msgs.push(json!({ "role": "user", "content": [{ "type": "text", "text": m.content }] }));
            }
            "assistant" => {
                if m.tool_calls.is_empty() {
                    api_msgs.push(json!({ "role": "assistant", "content": m.content }));
                } else {
                    let mut blocks = Vec::new();
                    if !m.content.is_empty() {
                        blocks.push(json!({ "type": "text", "text": m.content }));
                    }
                    for tc in &m.tool_calls {
                        blocks.push(json!({
                            "type": "tool_use",
                            "id": tc.id,
                            "name": tc.name,
                            "input": if tc.arguments.is_object() { tc.arguments.clone() } else { json!({}) }
                        }));
                    }
                    api_msgs.push(json!({ "role": "assistant", "content": blocks }));
                }
            }
            "tool" => {
                let block = json!({
                    "type": "tool_result",
                    "tool_use_id": m.tool_call_id.as_deref().unwrap_or("tool_1"),
                    "content": m.content
                });
                if let Some(last) = api_msgs.last_mut() {
                    if last.get("role").and_then(|r| r.as_str()) == Some("user") {
                        if let Some(arr) = last.get_mut("content").and_then(|c| c.as_array_mut()) {
                            arr.push(block);
                            continue;
                        }
                    }
                }
                api_msgs.push(json!({ "role": "user", "content": [block] }));
            }
            _ => {}
        }
    }
    api_msgs
}

async fn call_claude_chat(
    client: &reqwest::Client,
    settings: &AiSettings,
    api_key: &str,
    system_prompt: &str,
    messages: &[AiChatMessage],
    tools: &[ToolSpec],
) -> AppResult<LlmTurnOutput> {
    let base = if settings.endpoint_url.trim().is_empty() {
        "https://api.anthropic.com/v1"
    } else {
        settings.endpoint_url.trim().trim_end_matches('/')
    };
    let url = format!("{base}/messages");
    let api_msgs = build_claude_messages(messages);

    let mut body = json!({
        "model": if settings.model.trim().is_empty() { "claude-sonnet-4-20250514" } else { settings.model.trim() },
        "max_tokens": 2048,
        "system": system_prompt,
        "messages": api_msgs,
    });
    if !tools.is_empty() {
        let defs: Vec<Value> = tools
            .iter()
            .map(|t| {
                json!({
                    "name": t.name,
                    "description": t.description,
                    "input_schema": t.parameters
                })
            })
            .collect();
        body["tools"] = Value::Array(defs);
    }

    let resp = client
        .post(&url)
        .header("x-api-key", api_key.trim())
        .header("anthropic-version", "2023-06-01")
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::Ai(format!("Claude request failed: {e}")))?;
    if !resp.status().is_success() {
        let st = resp.status();
        let err_body = resp.text().await.unwrap_or_default();
        return Err(AppError::Ai(format!(
            "Claude HTTP {st}: {}",
            err_body.chars().take(480).collect::<String>()
        )));
    }

    let v: Value = resp
        .json()
        .await
        .map_err(|e| AppError::Ai(format!("Invalid Claude JSON: {e}")))?;
    let mut text_parts = Vec::new();
    let mut tool_calls = Vec::new();
    if let Some(arr) = v["content"].as_array() {
        for block in arr {
            match block["type"].as_str().unwrap_or("") {
                "text" => {
                    if let Some(t) = block["text"].as_str() {
                        text_parts.push(t.to_string());
                    }
                }
                "tool_use" => {
                    if let (Some(id), Some(name)) = (block["id"].as_str(), block["name"].as_str()) {
                        let args = block.get("input").cloned().unwrap_or_else(|| json!({}));
                        tool_calls.push(LlmToolCall {
                            id: id.to_string(),
                            name: name.to_string(),
                            arguments: args,
                            thought_signature: None,
                        });
                    }
                }
                _ => {}
            }
        }
    }
    Ok(LlmTurnOutput {
        text: text_parts.join("\n"),
        tool_calls,
    })
}

async fn call_ollama_chat(
    client: &reqwest::Client,
    settings: &AiSettings,
    system_prompt: &str,
    messages: &[AiChatMessage],
    tools: &[ToolSpec],
) -> AppResult<LlmTurnOutput> {
    let base = if settings.endpoint_url.trim().is_empty() {
        "http://127.0.0.1:11434"
    } else {
        settings.endpoint_url.trim().trim_end_matches('/')
    };
    let url = format!("{base}/api/chat");

    let mut api_msgs = vec![json!({ "role": "system", "content": system_prompt })];
    for m in messages {
        let role = if m.role == "tool" { "tool" } else { m.role.as_str() };
        api_msgs.push(json!({ "role": role, "content": m.content }));
    }

    let mut body = json!({
        "model": if settings.model.trim().is_empty() { "llama3.2" } else { settings.model.trim() },
        "stream": false,
        "messages": api_msgs,
    });
    if !tools.is_empty() {
        let defs: Vec<Value> = tools
            .iter()
            .map(|t| {
                json!({
                    "type": "function",
                    "function": {
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.parameters
                    }
                })
            })
            .collect();
        body["tools"] = Value::Array(defs);
    }

    let mut resp = client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::Ai(format!("Ollama request failed ({url}): {e}")))?;

    // Retry cleanly without tools if local Ollama model doesn't support tool calling
    if !resp.status().is_success() && !tools.is_empty() {
        body.as_object_mut().unwrap().remove("tools");
        resp = client
            .post(&url)
            .json(&body)
            .send()
            .await
            .map_err(|e| AppError::Ai(format!("Ollama request failed: {e}")))?;
    }
    if !resp.status().is_success() {
        return Err(AppError::Ai(format!("Ollama HTTP {}", resp.status())));
    }

    let v: Value = resp
        .json()
        .await
        .map_err(|e| AppError::Ai(format!("Invalid Ollama JSON: {e}")))?;
    let text = v["message"]["content"].as_str().unwrap_or("").to_string();
    let mut tool_calls = Vec::new();
    if let Some(arr) = v["message"]["tool_calls"].as_array() {
        for (idx, tc) in arr.iter().enumerate() {
            if let Some(name) = tc["function"]["name"].as_str() {
                let args = tc["function"]["arguments"].clone();
                tool_calls.push(LlmToolCall {
                    id: format!("ol_call_{idx}"),
                    name: name.to_string(),
                    arguments: args,
                    thought_signature: None,
                });
            }
        }
    }
    Ok(LlmTurnOutput { text, tool_calls })
}

// --- Legacy Single-Shot Log Analyzer (preserved for compatibility) ---

pub async fn analyze_logs(
    settings: &AiSettings,
    api_key: Option<&str>,
    logs: &str,
    question: &str,
) -> AppResult<AiAnalysisResult> {
    if logs.trim().is_empty() && question.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "Provide log text or a troubleshooting question.".into(),
        ));
    }

    if settings.provider == "offline" || (settings.provider != "ollama" && api_key.unwrap_or("").is_empty()) {
        return Ok(run_offline_heuristics(logs, question));
    }

    let system_prompt = "You are a Senior Linux SRE & DevOps assistant inside Hostdeck. \
Analyze the user's Linux VPS logs/question and respond strictly with a JSON object matching: \
{\"summary\":\"...\",\"rootCause\":\"...\",\"recommendations\":[\"...\"],\"suggestedCommands\":[{\"label\":\"...\",\"command\":\"...\",\"risk\":\"safe|caution\"}]}. \
Keep commands read-only or safe where possible. Output ONLY valid JSON.";

    let user_prompt = format!(
        "Question: {}\n\nLogs / Context:\n{}",
        if question.trim().is_empty() {
            "Diagnose the errors in these Linux VPS logs and suggest safe remediation steps."
        } else {
            question.trim()
        },
        logs.chars().take(6000).collect::<String>()
    );

    let msg = vec![AiChatMessage {
        role: "user".into(),
        content: user_prompt,
        tool_calls: Vec::new(),
        tool_call_id: None,
        tool_name: None,
    }];
    let turn = call_llm_with_tools(settings, api_key, system_prompt, &msg, &[]).await?;
    Ok(parse_llm_json_or_fallback(
        &format!("{} ({})", settings.provider, settings.model),
        &turn.text,
    ))
}

fn parse_llm_json_or_fallback(provider_used: &str, raw: &str) -> AiAnalysisResult {
    let cleaned = raw
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();

    if let Ok(v) = serde_json::from_str::<Value>(cleaned) {
        let summary = v["summary"].as_str().unwrap_or("Analysis completed.").to_string();
        let root_cause = v["rootCause"]
            .as_str()
            .unwrap_or("See recommendations below.")
            .to_string();
        let recommendations = v["recommendations"]
            .as_array()
            .map(|arr| arr.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        let suggested_commands = v["suggestedCommands"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| {
                        Some(SuggestedCommand {
                            label: x["label"].as_str()?.to_string(),
                            command: x["command"].as_str()?.to_string(),
                            risk: x["risk"].as_str().unwrap_or("safe").to_string(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        return AiAnalysisResult {
            provider_used: provider_used.to_string(),
            summary,
            root_cause,
            recommendations,
            suggested_commands,
        };
    }

    AiAnalysisResult {
        provider_used: provider_used.to_string(),
        summary: "AI Response".into(),
        root_cause: raw.to_string(),
        recommendations: Vec::new(),
        suggested_commands: Vec::new(),
    }
}

pub fn run_offline_heuristics(logs: &str, question: &str) -> AiAnalysisResult {
    let combined = format!("{logs}\n{question}").to_lowercase();
    let mut findings = Vec::new();
    let mut recs = Vec::new();
    let mut cmds = Vec::new();

    if combined.contains("connection refused") && combined.contains("redis") {
        findings.push("A service failed to connect to Redis (127.0.0.1:6379 refused connection).");
        recs.push("Verify whether redis-server.service or the Redis Docker container is running and bound to port 6379.");
        cmds.push(SuggestedCommand {
            label: "Check Redis service & socket".into(),
            command: "systemctl status redis-server --no-pager && ss -tulpn | grep 6379".into(),
            risk: "safe".into(),
        });
    }

    if combined.contains("upstream timed out") || combined.contains("502 bad gateway") {
        findings.push("Nginx upstream reverse proxy timed out or failed to reach backend app.");
        recs.push("Check backend application health and listening ports.");
        cmds.push(SuggestedCommand {
            label: "Inspect Nginx upstream & backend port".into(),
            command: "nginx -t && ss -tulpn | grep -E ':(80|443|3000|8080)'".into(),
            risk: "safe".into(),
        });
    }

    if combined.contains("no space left on device") {
        findings.push("Filesystem ran out of disk space or inodes.");
        recs.push("Vacuum systemd journal logs and prune unused Docker images.");
        cmds.push(SuggestedCommand {
            label: "Inspect disk & inode usage".into(),
            command: "df -h && df -i".into(),
            risk: "safe".into(),
        });
    }

    if combined.contains("out of memory") || combined.contains("oom-killer") || combined.contains("killed process") {
        findings.push("Linux Kernel OOM-Killer terminated a process due to RAM exhaustion.");
        recs.push("Add a Swapfile and set memory limits on Docker containers.");
        cmds.push(SuggestedCommand {
            label: "Check OOM kernel messages & memory".into(),
            command: "dmesg -T | grep -i 'killed process' | tail -n 10 && free -h".into(),
            risk: "safe".into(),
        });
    }

    if findings.is_empty() {
        findings.push("No matching error pattern found in local rules.");
        recs.push("Check failed systemd units and recent journal entries.");
        cmds.push(SuggestedCommand {
            label: "Check failed units and errors".into(),
            command: "systemctl --failed --no-pager && journalctl -p err -n 25 --no-pager".into(),
            risk: "safe".into(),
        });
    }

    AiAnalysisResult {
        provider_used: "Local rules".into(),
        summary: format!("Found {} matching issue(s).", findings.len()),
        root_cause: findings.join(" "),
        recommendations: recs.into_iter().map(str::to_string).collect(),
        suggested_commands: cmds,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_valid_gemini_schema(schema: &Value) {
        let obj = schema.as_object().expect("schema must be a JSON object");
        let ty = obj.get("type").and_then(|t| t.as_str()).expect("schema must have string type");
        assert!(
            matches!(ty, "STRING" | "NUMBER" | "INTEGER" | "BOOLEAN" | "ARRAY" | "OBJECT"),
            "unexpected Gemini schema type: {ty}"
        );
        if let Some(props) = obj.get("properties") {
            let pmap = props.as_object().expect("properties must be an object map");
            assert!(!pmap.is_empty(), "properties must not be empty");
            for (k, v) in pmap {
                assert!(
                    v.is_object(),
                    "properties[{k}] must be a Schema object, got: {v}"
                );
                assert_valid_gemini_schema(v);
            }
        }
        if ty == "ARRAY" {
            let items = obj.get("items").expect("ARRAY schema must have items");
            assert_valid_gemini_schema(items);
        }
    }

    #[test]
    fn gemini_request_sanitizes_all_builtin_vps_tools() {
        let tools = build_vps_tool_specs(true);
        let msgs = vec![AiChatMessage {
            role: "user".into(),
            content: "Check server".into(),
            tool_calls: vec![],
            tool_call_id: None,
            tool_name: None,
        }];
        let body = build_gemini_request_body("System", &msgs, &tools);
        let decls = body["tools"][0]["functionDeclarations"]
            .as_array()
            .expect("functionDeclarations array");
        assert_eq!(decls.len(), tools.len());

        // Zero-parameter tools must omit `parameters` cleanly
        let metrics = decls.iter().find(|d| d["name"] == "vps_get_metrics").unwrap();
        assert!(metrics.get("parameters").is_none());

        // Parameterized tools must have strict Gemini schemas (no stray `"type": "object"` inside `properties`)
        let logs = decls.iter().find(|d| d["name"] == "vps_read_logs").unwrap();
        let logs_params = logs.get("parameters").expect("vps_read_logs parameters");
        assert_valid_gemini_schema(logs_params);
        assert!(logs_params["properties"].get("type").is_none());
        assert_eq!(logs_params["properties"]["unit"]["type"], "STRING");
        assert_eq!(logs_params["properties"]["lines"]["type"], "INTEGER");

        for d in decls {
            if let Some(params) = d.get("parameters") {
                assert_valid_gemini_schema(params);
            }
        }
    }

    #[test]
    fn gemini_schema_handles_mcp_edge_cases() {
        let complex = json!({
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "type": "object",
            "additionalProperties": false,
            "properties": {
                "query": { "type": ["string", "null"], "minLength": 1, "description": "Search query" },
                "mode": { "anyOf": [{ "type": "string", "enum": ["fast", "deep"] }, { "type": "null" }] },
                "headers": { "type": "object", "additionalProperties": { "type": "string" } },
                "tags": { "type": "array" }
            },
            "required": ["query", "nonexistent_field"]
        });
        let s = sanitize_schema_for_gemini(&complex, true);
        assert_valid_gemini_schema(&s);
        assert!(s.get("$schema").is_none());
        assert!(s.get("additionalProperties").is_none());
        assert_eq!(s["properties"]["query"]["type"], "STRING");
        assert_eq!(s["properties"]["query"]["nullable"], true);
        assert_eq!(s["properties"]["mode"]["enum"], json!(["fast", "deep"]));
        // Empty nested object downgraded to STRING for Gemini v1beta compatibility
        assert_eq!(s["properties"]["headers"]["type"], "STRING");
        assert_eq!(s["properties"]["tags"]["type"], "ARRAY");
        assert_eq!(s["properties"]["tags"]["items"]["type"], "STRING");
        assert_eq!(s["required"], json!(["query"]));
    }

    #[test]
    fn gemini_and_claude_group_parallel_tool_responses() {
        let msgs = vec![
            AiChatMessage {
                role: "user".into(),
                content: "Check metrics and docker".into(),
                tool_calls: vec![],
                tool_call_id: None,
                tool_name: None,
            },
            AiChatMessage {
                role: "assistant".into(),
                content: String::new(),
                tool_calls: vec![
                    AiToolCall {
                        id: "c1".into(),
                        name: "vps_get_metrics".into(),
                        arguments: json!({}),
                        source: "vps".into(),
                        risk: "read".into(),
                        server_name: None,
                        mcp_server_id: None,
                        mcp_tool_name: None,
                        thought_signature: Some("sig_abc".into()),
                    },
                    AiToolCall {
                        id: "c2".into(),
                        name: "vps_docker_overview".into(),
                        arguments: json!({}),
                        source: "vps".into(),
                        risk: "read".into(),
                        server_name: None,
                        mcp_server_id: None,
                        mcp_tool_name: None,
                        thought_signature: None,
                    },
                ],
                tool_call_id: None,
                tool_name: None,
            },
            AiChatMessage {
                role: "tool".into(),
                content: "cpu=20%".into(),
                tool_calls: vec![],
                tool_call_id: Some("c1".into()),
                tool_name: Some("vps_get_metrics".into()),
            },
            AiChatMessage {
                role: "tool".into(),
                content: "3 containers".into(),
                tool_calls: vec![],
                tool_call_id: Some("c2".into()),
                tool_name: Some("vps_docker_overview".into()),
            },
        ];

        let gem = build_gemini_request_body("sys", &msgs, &[]);
        let contents = gem["contents"].as_array().unwrap();
        assert_eq!(contents.len(), 3); // user -> model(2 functionCalls) -> user(2 functionResponses)
        assert_eq!(contents[1]["parts"][0]["thoughtSignature"], "sig_abc");
        assert_eq!(contents[2]["role"], "user");
        assert_eq!(contents[2]["parts"].as_array().unwrap().len(), 2);

        let claude = build_claude_messages(&msgs);
        assert_eq!(claude.len(), 3);
        assert_eq!(claude[2]["role"], "user");
        assert_eq!(claude[2]["content"].as_array().unwrap().len(), 2);
    }
}
