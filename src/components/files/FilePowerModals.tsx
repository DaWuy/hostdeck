import React, { useMemo, useState } from "react";
import {
  Search,
  X,
  Loader2,
  Eye,
  EyeOff,
  Copy,
  Plus,
  Trash2,
  Upload,
  CheckCircle2,
  RefreshCw,
  FileText,
} from "lucide-react";
import { api } from "../../lib/api";
import { extractErrorMessage, formatBytes } from "../../lib/format";
import type { LocalFileEntry, RemoteGrepMatch, SftpEntry } from "../../lib/types";
import { StatusBadge } from "../ui/Primitives";

// ---------- 1. Masked .env Table Editor ----------

interface EnvRow {
  id: number;
  kind: "raw" | "kv";
  raw: string;
  key: string;
  value: string;
  quote: "" | '"' | "'";
}

function parseEnvContent(content: string): EnvRow[] {
  const lines = content.split(/\r?\n/);
  return lines.map((raw, id) => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      return { id, kind: "raw", raw, key: "", value: "", quote: "" };
    }
    const eqIdx = raw.indexOf("=");
    if (eqIdx <= 0) {
      return { id, kind: "raw", raw, key: "", value: "", quote: "" };
    }
    const key = raw.slice(0, eqIdx).trim();
    let val = raw.slice(eqIdx + 1).trim();
    let quote: "" | '"' | "'" = "";
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      quote = val[0] as '"' | "'";
      val = val.slice(1, -1);
    }
    return { id, kind: "kv", raw, key, value: val, quote };
  });
}

function serializeEnvRows(rows: EnvRow[]): string {
  return rows
    .map((r) => {
      if (r.kind === "raw") return r.raw;
      const needsQuote = r.quote || /\s|#/.test(r.value);
      const q = r.quote || (needsQuote ? '"' : "");
      return `${r.key}=${q}${r.value}${q}`;
    })
    .join("\n");
}

export const EnvTableEditor: React.FC<{
  content: string;
  onChange: (next: string) => void;
  lang: "vi" | "en";
  onCopied?: () => void;
}> = ({ content, onChange, lang, onCopied }) => {
  const rows = useMemo(() => parseEnvContent(content), [content]);
  const [filter, setFilter] = useState("");
  const [revealAll, setRevealAll] = useState(false);
  const [revealedIds, setRevealedIds] = useState<Set<number>>(new Set());

  const kvRows = useMemo(
    () =>
      rows.filter((r) => {
        if (r.kind !== "kv") return false;
        const q = filter.trim().toLowerCase();
        if (!q) return true;
        return r.key.toLowerCase().includes(q) || r.value.toLowerCase().includes(q);
      }),
    [rows, filter]
  );

  const updateRow = (id: number, patch: Partial<EnvRow>) => {
    const next = rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
    onChange(serializeEnvRows(next));
  };

  const deleteRow = (id: number) => {
    const next = rows.filter((r) => r.id !== id);
    onChange(serializeEnvRows(next));
  };

  const addRow = () => {
    const nextId = rows.reduce((m, r) => Math.max(m, r.id), 0) + 1;
    const next: EnvRow[] = [
      ...rows,
      { id: nextId, kind: "kv", raw: "", key: "NEW_KEY", value: "", quote: "" },
    ];
    onChange(serializeEnvRows(next));
    setRevealedIds((prev) => new Set(prev).add(nextId));
  };

  const toggleReveal = (id: number) => {
    setRevealedIds((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={lang === "vi" ? "Lọc biến môi trường..." : "Filter variables..."}
            className="np-input h-8 w-56 rounded-lg pl-8 pr-2.5 text-xs"
          />
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setRevealAll((v) => !v)}
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
          >
            {revealAll ? <EyeOff className="size-3.5 text-muted" /> : <Eye className="size-3.5 text-muted" />}
            <span>
              {revealAll
                ? lang === "vi"
                  ? "Ẩn giá trị"
                  : "Mask values"
                : lang === "vi"
                ? "Hiện tất cả"
                : "Reveal all"}
            </span>
          </button>
          <button
            type="button"
            onClick={addRow}
            className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          >
            <Plus className="size-3.5" />
            <span>{lang === "vi" ? "Thêm biến" : "Add variable"}</span>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 bg-surface">
            <tr className="border-b border-border text-[11px] font-medium text-muted">
              <th className="w-[34%] px-4 py-2">KEY</th>
              <th className="px-3 py-2">VALUE</th>
              <th className="w-28 px-4 py-2 text-right">{lang === "vi" ? "Thao tác" : "Actions"}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {kvRows.map((row) => {
              const shown = revealAll || revealedIds.has(row.id);
              return (
                <tr key={row.id} className="hover:bg-surface-hover">
                  <td className="px-4 py-2">
                    <input
                      type="text"
                      value={row.key}
                      onChange={(e) => updateRow(row.id, { key: e.target.value })}
                      className="np-input h-8 w-full rounded-md px-2.5 font-mono-code text-xs font-medium"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <input
                      type={shown ? "text" : "password"}
                      value={row.value}
                      onChange={(e) => updateRow(row.id, { value: e.target.value })}
                      className="np-input h-8 w-full rounded-md px-2.5 font-mono-code text-xs"
                    />
                  </td>
                  <td className="whitespace-nowrap px-4 py-2 text-right">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => toggleReveal(row.id)}
                        title={shown ? "Mask" : "Reveal"}
                        className="cursor-pointer rounded p-1.5 text-muted hover:bg-item-hover hover:text-foreground"
                      >
                        {shown ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(row.value);
                          onCopied?.();
                        }}
                        title="Copy"
                        className="cursor-pointer rounded p-1.5 text-muted hover:bg-item-hover hover:text-foreground"
                      >
                        <Copy className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteRow(row.id)}
                        title={lang === "vi" ? "Xóa dòng" : "Delete"}
                        className="cursor-pointer rounded p-1.5 text-muted hover:bg-danger-bg hover:text-danger"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {kvRows.length === 0 && (
              <tr>
                <td colSpan={3} className="py-10 text-center text-xs text-muted">
                  {lang === "vi" ? "Chưa có biến môi trường nào." : "No key=value variables found."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

// ---------- 2. Remote Grep Search Modal ----------

export const RemoteGrepModal: React.FC<{
  serverId: string;
  dir: string;
  lang: "vi" | "en";
  onClose: () => void;
  onOpenFile: (path: string) => void;
  onError: (msg: string) => void;
}> = ({ serverId, dir, lang, onClose, onOpenFile, onError }) => {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<RemoteGrepMatch[] | null>(null);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    try {
      const res = await api.sftpGrepSearch(serverId, dir, query.trim());
      setHits(res);
    } catch (err) {
      onError(extractErrorMessage(err));
    } finally {
      setSearching(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[80vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-modal"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-3.5">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground">
              {lang === "vi" ? "Tìm chữ trong tệp (grep)" : "Search Text in Remote Files (grep)"}
            </h3>
            <p className="truncate font-mono-code text-[11px] text-muted">{dir}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1 text-muted hover:bg-item-hover hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSearch(e)} className="flex gap-2 border-b border-border p-4">
          <input
            type="text"
            autoFocus
            required
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={lang === "vi" ? "Nhập chuỗi cần tìm..." : "Text to search..."}
            className="np-input h-9 flex-1 rounded-lg px-3 font-mono-code text-xs"
          />
          <button
            type="submit"
            disabled={searching}
            className="np-btn-primary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-xs font-medium disabled:opacity-50"
          >
            {searching ? <Loader2 className="size-3.5 animate-spin" /> : <Search className="size-3.5" />}
            <span>{lang === "vi" ? "Tìm" : "Search"}</span>
          </button>
        </form>

        <div className="min-h-0 flex-1 overflow-auto divide-y divide-border">
          {hits === null ? (
            <div className="py-12 text-center text-xs text-muted">
              {lang === "vi"
                ? "Bấm Tìm để quét tối đa 150 dòng khớp trong thư mục hiện tại."
                : "Run search to find up to 150 matching lines under this directory."}
            </div>
          ) : hits.length === 0 ? (
            <div className="py-12 text-center text-xs text-muted">
              {lang === "vi" ? "Không tìm thấy kết quả nào." : "No matching lines found."}
            </div>
          ) : (
            hits.map((h, i) => (
              <button
                key={`${h.path}:${h.line}:${i}`}
                type="button"
                onClick={() => {
                  onOpenFile(h.path);
                  onClose();
                }}
                className="flex w-full cursor-pointer items-start gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface-hover"
              >
                <FileText className="mt-0.5 size-3.5 shrink-0 text-primary" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 font-mono-code text-xs font-medium text-foreground">
                    <span className="truncate">{h.path}</span>
                    <span className="shrink-0 text-[11px] text-primary">:{h.line}</span>
                  </div>
                  <p className="mt-0.5 truncate font-mono-code text-[11px] text-muted">
                    {h.text}
                  </p>
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

// ---------- 3. Local -> Remote Folder Sync Modal ----------

export const FolderSyncModal: React.FC<{
  localDir: string;
  localEntries: LocalFileEntry[];
  remoteDir: string;
  remoteEntries: SftpEntry[];
  lang: "vi" | "en";
  onClose: () => void;
  onUploadPaths: (paths: string[]) => Promise<void>;
}> = ({ localDir, localEntries, remoteDir, remoteEntries, lang, onClose, onUploadPaths }) => {
  const diffItems = useMemo(() => {
    const remoteByName = new Map<string, SftpEntry>();
    for (const r of remoteEntries) {
      if (!r.isDir) remoteByName.set(r.name, r);
    }
    return localEntries
      .filter((l) => !l.isDir)
      .map((l) => {
        const rem = remoteByName.get(l.name);
        const status: "new" | "changed" | "same" = !rem
          ? "new"
          : rem.size !== l.size
          ? "changed"
          : "same";
        return { local: l, remote: rem ?? null, status };
      });
  }, [localEntries, remoteEntries]);

  const [selected, setSelected] = useState<Set<string>>(() => {
    const init = new Set<string>();
    for (const item of diffItems) {
      if (item.status !== "same") init.add(item.local.path);
    }
    return init;
  });
  const [syncing, setSyncing] = useState(false);

  const toggle = (path: string) => {
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });
  };

  const handleSync = async () => {
    const paths = Array.from(selected);
    if (paths.length === 0) return;
    setSyncing(true);
    try {
      await onUploadPaths(paths);
      onClose();
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={() => !syncing && onClose()}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[80vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-modal"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-3.5">
          <div className="min-w-0">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <RefreshCw className="size-4 text-primary" />
              <span>{lang === "vi" ? "Đồng bộ thư mục (Máy → VPS)" : "Folder Sync (Local → VPS)"}</span>
            </h3>
            <p className="mt-0.5 truncate font-mono-code text-[11px] text-muted">
              {localDir} → {remoteDir}
            </p>
          </div>
          <button
            type="button"
            disabled={syncing}
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1 text-muted hover:bg-item-hover hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-surface">
              <tr className="border-b border-border text-[11px] font-medium text-muted">
                <th className="w-10 px-4 py-2"></th>
                <th className="px-2 py-2">{lang === "vi" ? "Tệp" : "File"}</th>
                <th className="px-3 py-2 text-right">{lang === "vi" ? "Trên máy" : "Local"}</th>
                <th className="px-3 py-2 text-right">VPS</th>
                <th className="px-4 py-2 text-right">{lang === "vi" ? "Trạng thái" : "Status"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {diffItems.map((it) => (
                <tr
                  key={it.local.path}
                  onClick={() => toggle(it.local.path)}
                  className="cursor-pointer hover:bg-surface-hover"
                >
                  <td className="px-4 py-2">
                    <input
                      type="checkbox"
                      checked={selected.has(it.local.path)}
                      onChange={() => toggle(it.local.path)}
                      onClick={(e) => e.stopPropagation()}
                    />
                  </td>
                  <td className="max-w-[260px] truncate px-2 py-2 font-mono-code text-foreground">
                    {it.local.name}
                  </td>
                  <td className="px-3 py-2 text-right font-mono-code text-muted">
                    {formatBytes(it.local.size)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono-code text-muted">
                    {it.remote ? formatBytes(it.remote.size) : "—"}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {it.status === "new" ? (
                      <StatusBadge tone="primary">{lang === "vi" ? "Mới" : "New"}</StatusBadge>
                    ) : it.status === "changed" ? (
                      <StatusBadge tone="warning">{lang === "vi" ? "Khác dung lượng" : "Changed"}</StatusBadge>
                    ) : (
                      <StatusBadge tone="neutral">{lang === "vi" ? "Khớp" : "Same"}</StatusBadge>
                    )}
                  </td>
                </tr>
              ))}
              {diffItems.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-muted">
                    {lang === "vi" ? "Không có tệp nào trong thư mục hiện tại." : "No files in current local folder."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between border-t border-border px-5 py-3">
          <span className="inline-flex items-center gap-1.5 text-xs text-muted">
            <CheckCircle2 className="size-3.5 text-primary" />
            {lang === "vi"
              ? `Đã chọn ${selected.size}/${diffItems.length} tệp`
              : `${selected.size}/${diffItems.length} files selected`}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={syncing}
              onClick={onClose}
              className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs font-medium"
            >
              {lang === "vi" ? "Hủy" : "Cancel"}
            </button>
            <button
              type="button"
              disabled={syncing || selected.size === 0}
              onClick={() => void handleSync()}
              className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-xs font-medium disabled:opacity-50"
            >
              {syncing ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
              <span>
                {lang === "vi" ? `Tải lên (${selected.size})` : `Upload (${selected.size})`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
