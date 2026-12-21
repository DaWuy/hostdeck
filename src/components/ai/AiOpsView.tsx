import React, { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  Play,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type {
  McpAutoApproveRule,
  McpExposedTool,
  McpLocalSelfTestResult,
  McpLocalServerStatus,
  McpServerCallLog,
} from "../../lib/types";
import { useAppStore } from "../../stores/appStore";
import { StatusBadge } from "../ui/Primitives";

type ClientSnippetKind = "http" | "claude-desktop" | "claude-code";
type PermissionMode = "read_only" | "ask" | "full";

const TOOL_VI_DESC: Record<string, string> = {
  list_servers: "Liệt kê danh sách VPS và trạng thái kết nối",
  connect_server: "Kết nối SSH tới VPS offline (giữ xác thực TOFU)",
  get_metrics: "Đọc CPU, RAM, ổ đĩa, mạng và tiến trình",
  read_logs: "Đọc dịch vụ lỗi và log journalctl gần nhất",
  list_services: "Liệt kê và lọc dịch vụ systemd",
  pm2_list: "Xem danh sách app PM2 (CPU, RAM, uptime, restart)",
  pm2_logs: "Đọc log gần nhất của app PM2",
  pm2_action: "Reload / Restart / Stop / Start / Flush log PM2",
  docker_overview: "Xem container, image, volume và Compose stack",
  docker_logs: "Đọc log gần nhất của container Docker",
  cf_tunnel_status: "Xem trạng thái Cloudflare Tunnel, POP và route",
  list_ports: "Liệt kê cổng TCP/UDP đang mở (ss -tulpn)",
  sftp_list_dir: "Liệt kê thư mục và tệp tin trên VPS",
  sftp_read_file: "Đọc nội dung tệp cấu hình / văn bản",
  db_query_readonly: "Chạy truy vấn chỉ đọc SQL (SELECT/SHOW) hoặc Redis GET/KEYS",
  sftp_write_file: "Ghi tệp trên VPS (tự chụp sao lưu trước khi ghi)",
  exec_command: "Chạy lệnh shell qua SSH (có Command Guard bảo vệ)",
};

export const AiOpsView: React.FC = () => {
  const { lang, hideIps, pushToast, askConfirm } = useAppStore();

  const [status, setStatus] = useState<McpLocalServerStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [portInput, setPortInput] = useState("39281");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<McpLocalSelfTestResult | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [snippetKind, setSnippetKind] = useState<ClientSnippetKind>("http");
  const [selectedCall, setSelectedCall] = useState<McpServerCallLog | null>(null);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [autoRules, setAutoRules] = useState<McpAutoApproveRule[]>([]);
  const [ruleTool, setRuleTool] = useState("exec_command");
  const [rulePattern, setRulePattern] = useState("");

  const loadStatus = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [st, rules] = await Promise.all([
        api.mcpLocalStatus(),
        api.mcpListAutoApproveRules().catch(() => [] as McpAutoApproveRule[]),
      ]);
      setStatus(st);
      setAutoRules(rules);
      setPortInput(String(st.port));
    } catch (err) {
      if (!silent) pushToast("error", extractErrorMessage(err));
    } finally {
      if (!silent) setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Instant refresh on backend MCP events + fallback 5s poll
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    listen("mcp:updated", () => {
      if (active) void loadStatus(true);
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});

    const id = window.setInterval(() => {
      if (active) void loadStatus(true);
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(id);
      if (unlisten) unlisten();
    };
  }, [loadStatus]);

  const copyText = async (text: string, msg?: string) => {
    await navigator.clipboard.writeText(text);
    pushToast("info", msg || (lang === "vi" ? "Đã sao chép." : "Copied."));
  };

  const currentMode: PermissionMode =
    status?.permissionMode === "ask"
      ? "ask"
      : status?.permissionMode === "full" || status?.allowExec
        ? "full"
        : "read_only";

  const handleToggleServer = async () => {
    if (!status) return;
    setBusy(true);
    setTestResult(null);
    try {
      if (status.running) {
        const st = await api.mcpLocalStop();
        setStatus(st);
        pushToast("info", lang === "vi" ? "Đã tắt MCP Server." : "MCP Server stopped.");
      } else {
        const port = Math.min(65535, Math.max(1024, Number(portInput) || 39281));
        const st = await api.mcpLocalStart(port, currentMode !== "read_only", currentMode);
        setStatus(st);
        setPortInput(String(st.port));
        pushToast("success", `MCP Server: ${st.endpoint}`);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSetPermissionMode = async (next: PermissionMode) => {
    if (!status || currentMode === next) return;
    if (next === "full") {
      const ok = await askConfirm({
        title: lang === "vi" ? "Bật chạy lệnh tự động (không hỏi)?" : "Enable full auto-exec?",
        message:
          lang === "vi"
            ? "AI kết nối qua MCP sẽ tự chạy exec_command, sftp_write_file và pm2_action mà không bật hộp thoại xác nhận (Command Guard vẫn chặn các lệnh phá máy)."
            : "Connected MCP agents can execute shell commands and write files without prompting (Command Guard still blocks destructive commands).",
        confirmLabel: lang === "vi" ? "Bật toàn quyền" : "Enable Full",
        danger: true,
      });
      if (!ok) return;
    }
    try {
      const st = await api.mcpLocalSetPermissionMode(next);
      setStatus(st);
      setTestResult(null);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleToggleAutoStart = async () => {
    if (!status) return;
    try {
      const st = await api.mcpLocalSetAutoStart(!status.autoStart);
      setStatus(st);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleRotateToken = async () => {
    const ok = await askConfirm({
      title: lang === "vi" ? "Đổi Bearer Token?" : "Rotate Bearer Token?",
      message:
        lang === "vi"
          ? "Token cũ sẽ ngừng hoạt động ngay. Bạn cần dán lại cấu hình mới vào IDE/Agent đang kết nối."
          : "The current token will stop working immediately. Re-paste the updated config in your IDE/agent.",
      confirmLabel: lang === "vi" ? "Đổi token" : "Rotate",
      danger: true,
    });
    if (!ok) return;
    try {
      const st = await api.mcpLocalRegenerateToken();
      setStatus(st);
      setTestResult(null);
      pushToast("info", lang === "vi" ? "Đã tạo Bearer Token mới." : "Bearer token rotated.");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleSelfTest = async () => {
    if (!status?.running) return;
    setTesting(true);
    try {
      const res = await api.mcpLocalTest();
      setTestResult(res);
      await loadStatus(true);
      pushToast(res.ok ? "success" : "error", res.message);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rulePattern.trim()) return;
    try {
      await api.mcpAddAutoApproveRule(ruleTool, rulePattern.trim());
      setRulePattern("");
      await loadStatus(true);
      pushToast("success", lang === "vi" ? "Đã thêm luật tự duyệt." : "Auto-approve rule added.");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleDeleteRule = async (id: string) => {
    try {
      await api.mcpDeleteAutoApproveRule(id);
      await loadStatus(true);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleClearCalls = async () => {
    try {
      const st = await api.mcpLocalClearCalls();
      setStatus(st);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleRollbackBackup = async (backupId: string) => {
    const ok = await askConfirm({
      title: lang === "vi" ? "Khôi phục phiên bản tệp trước khi AI sửa?" : "Rollback file to snapshot?",
      message:
        lang === "vi"
          ? "Hostdeck sẽ ghi lại nội dung tệp cũ từ bản chụp Time Machine lên VPS."
          : "Hostdeck will restore the previous file content from its Time Machine backup.",
      confirmLabel: lang === "vi" ? "Khôi phục" : "Restore",
    });
    if (!ok) return;
    setRestoringBackup(true);
    try {
      await api.restoreConfigBackup(backupId);
      pushToast("success", lang === "vi" ? "Đã khôi phục tệp thành công." : "File restored.");
      setSelectedCall(null);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setRestoringBackup(false);
    }
  };

  if (loading || !status) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-muted">
        <Loader2 className="size-4 animate-spin text-primary" />
        <span>{lang === "vi" ? "Đang tải MCP Server..." : "Loading MCP Server..."}</span>
      </div>
    );
  }

  const realSnippet =
    snippetKind === "http"
      ? JSON.stringify(
          {
            mcpServers: {
              hostdeck: {
                url: status.endpoint,
                headers: {
                  Authorization: `Bearer ${status.token}`,
                },
              },
            },
          },
          null,
          2
        )
      : snippetKind === "claude-desktop"
        ? JSON.stringify(
            {
              mcpServers: {
                hostdeck: {
                  command: "npx",
                  args: [
                    "-y",
                    "mcp-remote",
                    status.endpoint,
                    "--header",
                    `Authorization: Bearer ${status.token}`,
                  ],
                },
              },
            },
            null,
            2
          )
        : `claude mcp add --transport http hostdeck ${status.endpoint} --header "Authorization: Bearer ${status.token}"`;

  const tokenVisible = showToken && !hideIps;
  const previewSnippet =
    !tokenVisible && status.token
      ? realSnippet.replaceAll(status.token, "hd_mcp_••••••••••••••••")
      : realSnippet;

  const snippetHint =
    snippetKind === "http"
      ? lang === "vi"
        ? "Dán vào mcp_config.json (Antigravity) hoặc .cursor/mcp.json (Cursor)."
        : "Paste into mcp_config.json (Antigravity) or .cursor/mcp.json (Cursor)."
      : snippetKind === "claude-desktop"
        ? lang === "vi"
          ? "Dán vào claude_desktop_config.json của Claude Desktop (cần Node.js)."
          : "Paste into Claude Desktop's claude_desktop_config.json (requires Node.js)."
        : lang === "vi"
          ? "Chạy trực tiếp trong terminal để thêm Hostdeck vào Claude Code."
          : "Run directly in your terminal to register Hostdeck in Claude Code.";

  const toolItems: McpExposedTool[] =
    status.exposedToolDetails && status.exposedToolDetails.length > 0
      ? status.exposedToolDetails
      : status.exposedTools.map((name) => ({
          name,
          description: TOOL_VI_DESC[name] ?? "",
          write: name === "exec_command" || name === "sftp_write_file" || name === "pm2_action",
        }));

  return (
    <div className="flex h-full flex-col gap-4 overflow-hidden p-4 lg:p-5">
      {/* Top Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <Plug className="size-4 text-primary" />
            <h1 className="text-sm font-semibold text-foreground">MCP Server</h1>
          </div>
          <StatusBadge tone={status.running ? "success" : "neutral"}>
            {status.running ? "Online" : "Offline"}
          </StatusBadge>
          <button
            type="button"
            onClick={() => void copyText(status.endpoint)}
            title={lang === "vi" ? "Chép endpoint" : "Copy endpoint"}
            className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md bg-surface px-2 font-mono-code text-[11px] text-muted transition hover:bg-item-hover hover:text-foreground"
          >
            <span>{status.endpoint}</span>
            <Copy className="size-3" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {testResult && (
            <span
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono-code text-[11px] ${
                testResult.ok
                  ? "bg-success-bg text-success"
                  : "bg-danger-bg text-danger"
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="size-3.5" />
              ) : (
                <XCircle className="size-3.5" />
              )}
              <span>{testResult.message}</span>
            </span>
          )}

          <button
            type="button"
            onClick={() => void handleSelfTest()}
            disabled={!status.running || testing}
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-40"
          >
            {testing ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            <span>{lang === "vi" ? "Kiểm tra" : "Test"}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleToggleServer()}
            disabled={busy}
            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium transition-colors ${
              status.running
                ? "bg-danger-bg text-danger hover:bg-danger-bg-hover"
                : "np-btn-primary"
            }`}
          >
            {busy ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : status.running ? (
              <Square className="size-3.5" />
            ) : (
              <Play className="size-3.5" />
            )}
            <span>
              {status.running
                ? lang === "vi"
                  ? "Tắt MCP Server"
                  : "Stop Server"
                : lang === "vi"
                  ? "Bật MCP Server"
                  : "Start Server"}
            </span>
          </button>
        </div>
      </div>

      {/* Main 2-Column Layout */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto lg:grid-cols-12">
        {/* Left Column: Config & Exposed Tools */}
        <div className="flex flex-col gap-4 lg:col-span-5">
          {/* Server Configuration Card */}
          <div className="space-y-3.5 rounded-xl border border-border bg-surface p-4">
            {/* Permission 3-mode Selector */}
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px] text-muted">
                <span>{lang === "vi" ? "Chế độ quyền hạn" : "Permission Mode"}</span>
                <span className="inline-flex items-center gap-1 text-success">
                  <ShieldCheck className="size-3" />
                  Command Guard
                </span>
              </div>
              <div className="seg-track grid grid-cols-3 rounded-lg p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => void handleSetPermissionMode("read_only")}
                  className={`h-8 cursor-pointer rounded-md transition ${
                    currentMode === "read_only"
                      ? "seg-active"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  {lang === "vi" ? "Chỉ đọc" : "Read-only"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSetPermissionMode("ask")}
                  className={`h-8 cursor-pointer rounded-md transition ${
                    currentMode === "ask"
                      ? "seg-active"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  {lang === "vi" ? "Hỏi xác nhận" : "Ask each"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSetPermissionMode("full")}
                  className={`h-8 cursor-pointer rounded-md transition ${
                    currentMode === "full"
                      ? "seg-active"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  {lang === "vi" ? "Chạy lệnh" : "Full exec"}
                </button>
              </div>
            </div>

            {currentMode === "ask" && (
              <div className="flex items-center gap-2 rounded-lg bg-primary-light px-2.5 py-2 text-[11px] text-primary">
                <ShieldCheck className="size-3.5 shrink-0" />
                <span>
                  {lang === "vi"
                    ? "Hỏi xác nhận trước khi chạy lệnh SSH, ghi file hoặc PM2."
                    : "Prompts before SSH exec, file write, or PM2 actions."}
                </span>
              </div>
            )}

            {currentMode === "full" && (
              <div className="flex items-center gap-2 rounded-lg bg-warning-bg px-2.5 py-2 text-[11px] text-warning">
                <ShieldAlert className="size-3.5 shrink-0" />
                <span>
                  {lang === "vi"
                    ? "Chạy trực tiếp không hỏi · Command Guard vẫn chặn lệnh phá máy."
                    : "Runs write tools directly · Command Guard still active."}
                </span>
              </div>
            )}

            {/* Port & Auto-start row */}
            <div className="grid grid-cols-2 items-end gap-3">
              <div>
                <label className="mb-1 block text-[11px] text-muted">
                  Port (127.0.0.1)
                </label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={portInput}
                  disabled={status.running}
                  onChange={(e) => setPortInput(e.target.value)}
                  className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs disabled:opacity-50"
                />
              </div>
              <div className="flex h-9 items-center justify-between rounded-lg bg-background px-3">
                <span className="text-xs text-foreground">
                  {lang === "vi" ? "Tự bật" : "Auto-start"}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={status.autoStart}
                  onClick={() => void handleToggleAutoStart()}
                  className={`relative h-5 w-9 cursor-pointer rounded-full transition-colors ${
                    status.autoStart ? "bg-success" : "bg-secondary"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 size-4 rounded-full bg-white transition-transform ${
                      status.autoStart ? "translate-x-4" : ""
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* Bearer Token */}
            <div>
              <div className="mb-1 flex items-center justify-between text-[11px] text-muted">
                <span>Bearer Token</span>
                <span>{lang === "vi" ? "Lưu cố định trong két" : "Persisted in vault"}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type={tokenVisible ? "text" : "password"}
                  readOnly
                  value={status.token}
                  className="np-input h-9 flex-1 rounded-lg px-2.5 font-mono-code text-xs"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  disabled={hideIps}
                  title={tokenVisible ? (lang === "vi" ? "Ẩn token" : "Hide") : (lang === "vi" ? "Hiện token" : "Show")}
                  className="np-btn inline-flex size-9 cursor-pointer items-center justify-center rounded-lg text-muted disabled:opacity-40"
                >
                  {tokenVisible ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={() => void copyText(status.token, lang === "vi" ? "Đã chép token." : "Token copied.")}
                  title={lang === "vi" ? "Chép token" : "Copy token"}
                  className="np-btn inline-flex size-9 cursor-pointer items-center justify-center rounded-lg text-muted"
                >
                  <Copy className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleRotateToken()}
                  title={lang === "vi" ? "Đổi token" : "Rotate token"}
                  className="np-btn inline-flex size-9 cursor-pointer items-center justify-center rounded-lg text-muted"
                >
                  <RefreshCw className="size-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Exposed Tools Card */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface">
            <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
              <span className="text-xs font-semibold text-foreground">
                {lang === "vi" ? "Tools đang mở" : "Exposed Tools"} ({toolItems.length})
              </span>
              <span className="font-mono-code text-[11px] text-muted">
                {status.requestCount} req
              </span>
            </div>
            <div className="flex-1 divide-y divide-border/60 overflow-y-auto">
              {toolItems.map((tool) => (
                <div
                  key={tool.name}
                  className="flex items-start justify-between gap-2.5 px-4 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`font-mono-code font-medium ${
                          tool.write ? "text-warning" : "text-foreground"
                        }`}
                      >
                        {tool.name}
                      </span>
                      {tool.write && (
                        <span className="rounded bg-warning-bg px-1.5 py-0.5 text-[10px] text-warning">
                          {currentMode === "ask" ? (lang === "vi" ? "hỏi duyệt" : "ask") : "write"}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-muted">
                      {lang === "vi" ? (TOOL_VI_DESC[tool.name] ?? tool.description) : tool.description}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right Column: Client Config Snippets + Live Call Log */}
        <div className="flex flex-col gap-4 lg:col-span-7">
          {/* Client Config Card */}
          <div className="space-y-3 rounded-xl border border-border bg-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setSnippetKind("http")}
                  className={`h-7 cursor-pointer rounded-md px-2.5 ${
                    snippetKind === "http" ? "seg-active" : "text-muted hover:text-foreground"
                  }`}
                >
                  Antigravity / Cursor
                </button>
                <button
                  type="button"
                  onClick={() => setSnippetKind("claude-desktop")}
                  className={`h-7 cursor-pointer rounded-md px-2.5 ${
                    snippetKind === "claude-desktop"
                      ? "seg-active"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  Claude Desktop
                </button>
                <button
                  type="button"
                  onClick={() => setSnippetKind("claude-code")}
                  className={`h-7 cursor-pointer rounded-md px-2.5 ${
                    snippetKind === "claude-code"
                      ? "seg-active"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  Claude Code
                </button>
              </div>

              <button
                type="button"
                onClick={() =>
                  void copyText(
                    realSnippet,
                    lang === "vi"
                      ? "Đã chép cấu hình kèm Bearer Token."
                      : "Copied config with Bearer Token."
                  )
                }
                className="np-btn inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
              >
                <Copy className="size-3" />
                <span>{snippetKind === "claude-code" ? "Copy CLI" : "Copy JSON"}</span>
              </button>
            </div>

            <pre className="term-panel overflow-x-auto rounded-lg p-3 font-mono-code text-[11px] leading-relaxed">
              {previewSnippet}
            </pre>

            <p className="text-[11px] text-muted">{snippetHint}</p>
          </div>

          {/* Auto-Approve Rules (Ask Mode) */}
          {currentMode === "ask" && (
            <div className="space-y-2.5 rounded-xl border border-border bg-surface p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-foreground">
                  {lang === "vi" ? "Luật tự duyệt (không hỏi lại)" : "Auto-Approve Rules"} ({autoRules.length})
                </span>
                <span className="font-mono-code text-[10px] text-muted">* wildcard</span>
              </div>
              <form onSubmit={(e) => void handleAddRule(e)} className="flex flex-wrap gap-2">
                <select
                  value={ruleTool}
                  onChange={(e) => setRuleTool(e.target.value)}
                  className="np-input h-8 rounded-lg px-2 text-xs"
                >
                  <option value="exec_command">exec_command</option>
                  <option value="pm2_action">pm2_action</option>
                  <option value="sftp_write_file">sftp_write_file</option>
                  <option value="*">* (all)</option>
                </select>
                <input
                  value={rulePattern}
                  onChange={(e) => setRulePattern(e.target.value)}
                  placeholder={lang === "vi" ? "vd: pm2 reload * hoặc git status" : "e.g. pm2 reload * or /etc/nginx/*"}
                  className="np-input h-8 min-w-[180px] flex-1 rounded-lg px-2.5 font-mono-code text-xs"
                />
                <button
                  type="submit"
                  className="np-btn inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-medium"
                >
                  <Plus className="size-3.5" />
                  <span>{lang === "vi" ? "Thêm" : "Add"}</span>
                </button>
              </form>
              {autoRules.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {autoRules.map((r) => (
                    <span
                      key={r.id}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 font-mono-code text-[11px] text-foreground"
                    >
                      <span className="text-primary">{r.toolName}</span>
                      <span>{r.pattern}</span>
                      <button
                        type="button"
                        onClick={() => void handleDeleteRule(r.id)}
                        className="cursor-pointer text-muted hover:text-danger"
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Incoming MCP Call Log */}
          <div className="flex min-h-[220px] flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface">
            <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
              <span className="text-xs font-semibold text-foreground">
                {lang === "vi" ? "Lượt gọi gần đây" : "Recent MCP Calls"}
              </span>
              <div className="flex items-center gap-1">
                {status.recentCalls.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleClearCalls()}
                    title={lang === "vi" ? "Xóa lịch sử hiển thị" : "Clear list"}
                    className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void loadStatus(true)}
                  title={lang === "vi" ? "Làm mới" : "Refresh"}
                  className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
                >
                  <RefreshCw className="size-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 divide-y divide-border/60 overflow-y-auto">
              {status.recentCalls.length === 0 ? (
                <div className="flex h-full items-center justify-center px-4 py-10 text-xs text-muted">
                  {lang === "vi" ? "Chưa có lượt gọi nào." : "No MCP calls yet."}
                </div>
              ) : (
                status.recentCalls.map((call, idx) => (
                  <button
                    key={call.id || `${call.ts}-${idx}`}
                    type="button"
                    onClick={() => setSelectedCall(call)}
                    className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left text-xs transition hover:bg-item-hover"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 font-mono-code font-medium text-foreground">
                        {call.tool}
                      </span>
                      {(call.serverName || call.serverId) && (
                        <span className="shrink-0 rounded bg-background px-1.5 py-0.5 font-mono-code text-[10px] text-muted">
                          {call.serverName || call.serverId}
                        </span>
                      )}
                      <span className="truncate text-muted">{call.summary}</span>
                      {call.backupId && (
                        <span className="shrink-0 rounded bg-primary-light px-1.5 py-0.5 text-[10px] text-primary">
                          rollback
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2 font-mono-code text-[11px]">
                      <span className={call.ok ? "text-success" : "text-danger"}>
                        {call.ok ? "OK" : "ERR"}
                      </span>
                      <span className="text-muted">
                        {new Date(call.ts * 1000).toLocaleTimeString()}
                      </span>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Call Detail & 1-Click Rollback Modal */}
      {selectedCall && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setSelectedCall(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-surface-overlay shadow-modal"
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
              <div className="flex items-center gap-2">
                <span className="font-mono-code text-sm font-semibold text-foreground">
                  {selectedCall.tool}
                </span>
                {(selectedCall.serverName || selectedCall.serverId) && (
                  <StatusBadge tone="primary">
                    {selectedCall.serverName || selectedCall.serverId}
                  </StatusBadge>
                )}
                <StatusBadge tone={selectedCall.ok ? "success" : "error"}>
                  {selectedCall.ok ? "OK" : "ERR"}
                </StatusBadge>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCall(null)}
                className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-5 text-xs">
              <div>
                <div className="mb-1 text-[11px] text-muted">
                  {lang === "vi" ? "Tham số đầu vào" : "Arguments"}
                </div>
                <pre className="term-panel overflow-x-auto rounded-lg p-3 font-mono-code text-[11px]">
                  {selectedCall.argsPreview || "{}"}
                </pre>
              </div>

              <div>
                <div className="mb-1 text-[11px] text-muted">
                  {lang === "vi" ? "Kết quả trả về" : "Output"}
                </div>
                <pre className="term-panel max-h-72 overflow-auto rounded-lg p-3 font-mono-code text-[11px] whitespace-pre-wrap break-all">
                  {selectedCall.outputPreview || selectedCall.summary}
                </pre>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-border bg-surface px-5 py-3">
              <span className="font-mono-code text-[11px] text-muted">
                {new Date(selectedCall.ts * 1000).toLocaleString()}
              </span>
              <div className="flex items-center gap-2">
                {selectedCall.backupId && (
                  <button
                    type="button"
                    disabled={restoringBackup}
                    onClick={() => void handleRollbackBackup(selectedCall.backupId!)}
                    className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                  >
                    {restoringBackup ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="size-3.5" />
                    )}
                    <span>{lang === "vi" ? "Hoàn tác tệp cũ" : "Rollback File"}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedCall(null)}
                  className="np-btn inline-flex h-8 cursor-pointer items-center rounded-lg px-3 text-xs"
                >
                  {lang === "vi" ? "Đóng" : "Close"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
