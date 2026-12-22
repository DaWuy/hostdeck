import React, { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ShieldAlert, Terminal, FileCode2, Check, X, Server } from "lucide-react";
import { api } from "../../lib/api";
import type { McpApprovalRequest } from "../../lib/types";
import { useAppStore } from "../../stores/appStore";

export const McpApprovalModal: React.FC = () => {
  const { vault, lang, pushToast } = useAppStore();
  const [queue, setQueue] = useState<McpApprovalRequest[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rememberRule, setRememberRule] = useState(false);

  useEffect(() => {
    if (!vault.unlocked) {
      setQueue([]);
      return;
    }

    let active = true;
    let unlisten: (() => void) | undefined;

    // Hydrate any pending approvals already waiting
    void api
      .mcpLocalStatus()
      .then((st) => {
        if (active && st.pendingApprovals && st.pendingApprovals.length > 0) {
          setQueue(st.pendingApprovals);
        }
      })
      .catch(() => {});

    listen<McpApprovalRequest>("mcp:approval_request", (ev) => {
      if (!active) return;
      setQueue((prev) =>
        prev.some((x) => x.id === ev.payload.id) ? prev : [...prev, ev.payload]
      );
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [vault.unlocked]);

  const current = queue[0];
  if (!current) return null;

  // Stored rules read `*` as a wildcard, so such a command cannot be remembered as itself.
  const canRemember = current.subject.trim() !== "" && !current.subject.includes("*");

  const resolve = async (approved: boolean) => {
    setBusyId(current.id);
    try {
      if (approved && rememberRule && canRemember) {
        await api.mcpAddAutoApproveRule(current.tool, current.subject.trim()).catch(() => {});
      }
      await api.mcpLocalResolveApproval(current.id, approved);
      setRememberRule(false);
      setQueue((prev) => prev.filter((x) => x.id !== current.id));
      pushToast(
        approved ? "info" : "warning",
        approved
          ? lang === "vi"
            ? `Đã cho phép ${current.tool}.`
            : `Approved ${current.tool}.`
          : lang === "vi"
            ? `Đã từ chối ${current.tool}.`
            : `Rejected ${current.tool}.`
      );
    } catch {
      setQueue((prev) => prev.filter((x) => x.id !== current.id));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-warning/40 bg-surface-overlay shadow-modal">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border bg-warning-bg/60 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="size-4.5 text-warning" />
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                {lang === "vi" ? "Yêu cầu phê duyệt từ MCP" : "MCP Action Approval"}
              </h2>
              <p className="text-[11px] text-muted">{current.summary}</p>
            </div>
          </div>
          {queue.length > 1 && (
            <span className="rounded-md bg-surface px-2 py-0.5 font-mono-code text-[11px] text-muted">
              1 / {queue.length}
            </span>
          )}
        </div>

        {/* Body */}
        <div className="space-y-3 p-5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary px-2 py-1 font-mono-code font-medium text-foreground">
              {current.command ? (
                <Terminal className="size-3.5 text-warning" />
              ) : (
                <FileCode2 className="size-3.5 text-primary" />
              )}
              {current.tool}
            </span>
            <span className="inline-flex items-center gap-1 rounded-md bg-primary-light px-2 py-1 font-medium text-primary">
              <Server className="size-3" />
              {current.serverName}
            </span>
          </div>

          {current.command && (
            <div>
              <div className="mb-1 text-[11px] text-muted">
                {lang === "vi" ? "Lệnh sẽ chạy:" : "Command to execute:"}
              </div>
              <pre className="term-panel max-h-40 overflow-auto rounded-lg p-3 font-mono-code text-xs leading-relaxed whitespace-pre-wrap break-all">
                {current.command}
              </pre>
            </div>
          )}

          {current.path && (
            <div>
              <div className="mb-1 text-[11px] text-muted">
                {lang === "vi"
                  ? "Tệp sẽ ghi (tự chụp bản sao lưu Time Machine trước):"
                  : "File to write (auto Time Machine backup before save):"}
              </div>
              <div className="rounded-lg bg-secondary px-3 py-1.5 font-mono-code text-xs text-foreground">
                {current.path}
              </div>
              {current.contentPreview && (
                <pre className="term-panel mt-2 max-h-44 overflow-auto rounded-lg p-3 font-mono-code text-[11px] leading-relaxed">
                  {current.contentPreview}
                </pre>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-5 py-3">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted hover:text-foreground">
            <input
              type="checkbox"
              checked={rememberRule && canRemember}
              disabled={!canRemember}
              onChange={(e) => setRememberRule(e.target.checked)}
              className="rounded accent-primary"
            />
            <span>
              {lang === "vi" ? "Luôn cho phép đúng yêu cầu này" : "Always allow this exact request"}
            </span>
          </label>
          <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busyId === current.id}
            onClick={() => void resolve(false)}
            className="np-btn inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
          >
            <X className="size-3.5" />
            <span>{lang === "vi" ? "Từ chối" : "Reject"}</span>
          </button>
          <button
            type="button"
            disabled={busyId === current.id}
            onClick={() => void resolve(true)}
            className="np-btn-primary inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-xs font-medium"
          >
            <Check className="size-3.5" />
            <span>{lang === "vi" ? "Cho phép chạy" : "Approve & Run"}</span>
          </button>
          </div>
        </div>
      </div>
    </div>
  );
};
