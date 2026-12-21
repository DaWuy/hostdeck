import React, { useCallback, useEffect, useState } from "react";
import { Play, RefreshCw, Square } from "lucide-react";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import { useAppStore } from "../../stores/appStore";

type SourceKind = "journal" | "pm2" | "docker" | "cloudflared";

interface PaneState {
  kind: SourceKind;
  target: string;
  filter: string;
  text: string;
  loading: boolean;
}

interface Props {
  serverId: string;
}

export const MultiLogPanel: React.FC<Props> = ({ serverId }) => {
  const { lang } = useAppStore();
  const [live, setLive] = useState(false);

  const [left, setLeft] = useState<PaneState>({
    kind: "journal",
    target: "",
    filter: "",
    text: "",
    loading: false,
  });
  const [right, setRight] = useState<PaneState>({
    kind: "cloudflared",
    target: "",
    filter: "",
    text: "",
    loading: false,
  });

  const fetchSource = useCallback(
    async (pane: PaneState): Promise<string> => {
      try {
        if (pane.kind === "journal") {
          const res = await api.logsQueryJournal(serverId, {
            unit: pane.target.trim() || null,
            lines: 80,
            priority: null,
            grep: pane.filter.trim() || null,
          });
          return res.lines.join("\n") || "(trống)";
        }
        if (pane.kind === "pm2") {
          return (await api.pm2GetLogs(serverId, pane.target.trim() || "all", 80)) || "(trống)";
        }
        if (pane.kind === "docker") {
          if (!pane.target.trim()) {
            return lang === "vi" ? "Nhập tên container Docker." : "Enter a Docker container name.";
          }
          return (await api.dockerContainerLogs(serverId, pane.target.trim(), 80)) || "(trống)";
        }
        return (await api.cfTunnelLogs(serverId, null, 80)) || "(trống)";
      } catch (err) {
        return `[Error] ${extractErrorMessage(err)}`;
      }
    },
    [serverId, lang]
  );

  const refreshBoth = useCallback(async () => {
    setLeft((p) => ({ ...p, loading: true }));
    setRight((p) => ({ ...p, loading: true }));
    const [lt, rt] = await Promise.all([fetchSource(left), fetchSource(right)]);
    setLeft((p) => ({ ...p, text: lt, loading: false }));
    setRight((p) => ({ ...p, text: rt, loading: false }));
  }, [fetchSource, left, right]);

  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => {
      void refreshBoth();
    }, 3000);
    return () => window.clearInterval(id);
  }, [live, refreshBoth]);

  const renderPane = (
    pane: PaneState,
    setPane: React.Dispatch<React.SetStateAction<PaneState>>,
    title: string
  ) => {
    const filtered = pane.filter.trim()
      ? pane.text
          .split("\n")
          .filter((l) => l.toLowerCase().includes(pane.filter.trim().toLowerCase()))
          .join("\n")
      : pane.text;

    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface">
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border p-2.5">
          <span className="text-[11px] font-semibold text-muted">{title}</span>
          <select
            value={pane.kind}
            onChange={(e) => setPane((p) => ({ ...p, kind: e.target.value as SourceKind }))}
            className="np-input h-7 rounded-md px-2 text-xs"
          >
            <option value="journal">journalctl</option>
            <option value="pm2">PM2</option>
            <option value="docker">Docker</option>
            <option value="cloudflared">Cloudflare Tunnel</option>
          </select>
          {(pane.kind === "journal" || pane.kind === "pm2" || pane.kind === "docker") && (
            <input
              value={pane.target}
              onChange={(e) => setPane((p) => ({ ...p, target: e.target.value }))}
              placeholder={
                pane.kind === "journal"
                  ? "unit (opt)"
                  : pane.kind === "pm2"
                    ? "app / all"
                    : "container"
              }
              className="np-input h-7 w-28 rounded-md px-2 font-mono-code text-xs"
            />
          )}
          <input
            value={pane.filter}
            onChange={(e) => setPane((p) => ({ ...p, filter: e.target.value }))}
            placeholder={lang === "vi" ? "Lọc từ khóa..." : "Filter..."}
            className="np-input h-7 min-w-[100px] flex-1 rounded-md px-2 text-xs"
          />
          <button
            type="button"
            onClick={async () => {
              setPane((p) => ({ ...p, loading: true }));
              const text = await fetchSource(pane);
              setPane((p) => ({ ...p, text, loading: false }));
            }}
            className="np-btn inline-flex size-7 cursor-pointer items-center justify-center rounded-md"
          >
            <RefreshCw className={`size-3 ${pane.loading ? "animate-spin" : ""}`} />
          </button>
        </div>
        <pre className="term-panel flex-1 overflow-auto p-3 font-mono-code text-[11px] leading-relaxed whitespace-pre-wrap text-[#e6edf3]">
          {filtered || (lang === "vi" ? "Bấm làm mới để tải log." : "Click refresh to load logs.")}
        </pre>
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4 lg:p-5">
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted">
          {lang === "vi"
            ? "Soi song song 2 nguồn log (PM2, Docker, Cloudflare Tunnel, journalctl)"
            : "Tail 2 log streams side by side"}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void refreshBoth()}
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          >
            <RefreshCw className="size-3.5" />
            <span>{lang === "vi" ? "Tải cả 2" : "Fetch Both"}</span>
          </button>
          <button
            type="button"
            onClick={() => setLive((v) => !v)}
            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium ${
              live ? "bg-success-bg text-success" : "np-btn"
            }`}
          >
            {live ? <Square className="size-3" /> : <Play className="size-3" />}
            <span>{live ? "Live (3s)" : "Auto 3s"}</span>
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-2">
        {renderPane(left, setLeft, "#1")}
        {renderPane(right, setRight, "#2")}
      </div>
    </div>
  );
};
