import React, { useState } from "react";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import { Copy, Key, Loader2, Plus, Save, X } from "lucide-react";
import { api } from "../../lib/api";
import type { DbColumnDef, DbRowFieldInput } from "../../lib/types";
import { StatusBadge } from "../ui/Primitives";

// ---------- Export Helpers (CSV / JSON / SQL INSERT) ----------

function csvEscape(v: string): string {
  if (v === "NULL") return "";
  if (/[",\r\n]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
  return v;
}

export function buildCsvContent(columns: string[], rows: string[][]): string {
  const head = columns.map(csvEscape).join(",");
  const body = rows.map((r) => columns.map((_, i) => csvEscape(r[i] ?? "")).join(",")).join("\n");
  return `${head}\n${body}\n`;
}

export function buildJsonContent(columns: string[], rows: string[][]): string {
  const objs = rows.map((r) => {
    const o: Record<string, string | null> = {};
    columns.forEach((c, i) => {
      const val = r[i] ?? "";
      o[c] = val === "NULL" ? null : val;
    });
    return o;
  });
  return JSON.stringify(objs, null, 2);
}

export function buildSqlInsertsContent(
  table: string,
  engine: string,
  columns: string[],
  rows: string[][]
): string {
  const q = (id: string) => (engine === "mysql" ? `\`${id}\`` : `"${id}"`);
  const colsSql = columns.map(q).join(", ");
  return (
    rows
      .map((r) => {
        const vals = columns
          .map((_, i) => {
            const v = r[i] ?? "";
            if (v === "NULL") return "NULL";
            return `'${v.replace(/'/g, "''")}'`;
          })
          .join(", ");
        return `INSERT INTO ${q(table)} (${colsSql}) VALUES (${vals});`;
      })
      .join("\n") + "\n"
  );
}

export async function saveTextExport(
  defaultFileName: string,
  ext: string,
  content: string
): Promise<string | null> {
  try {
    const dest = await saveFileDialog({
      defaultPath: defaultFileName,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (!dest) return null;
    await api.localWriteFile(dest, content);
    return dest;
  } catch {
    // Fallback for browser preview outside Tauri
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = defaultFileName;
    a.click();
    URL.revokeObjectURL(url);
    return defaultFileName;
  }
}

// ---------- Insert Row Modal ----------

export const InsertRowModal: React.FC<{
  table: string;
  columns: DbColumnDef[];
  lang: "vi" | "en";
  onClose: () => void;
  onSubmit: (fields: DbRowFieldInput[]) => Promise<void>;
}> = ({ table, columns, lang, onClose, onSubmit }) => {
  const [values, setValues] = useState<Record<string, string>>({});
  const [nullFlags, setNullFlags] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    for (const c of columns) {
      if (c.nullable && !c.defaultVal) init[c.name] = false;
    }
    return init;
  });
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const fields: DbRowFieldInput[] = [];
    for (const col of columns) {
      const isAuto =
        col.extra.toLowerCase().includes("auto_increment") ||
        col.extra.toLowerCase().includes("serial");
      const raw = values[col.name] ?? "";
      if (nullFlags[col.name]) {
        fields.push({ column: col.name, value: null });
      } else if (raw !== "") {
        fields.push({ column: col.name, value: raw });
      } else if (!isAuto && !col.defaultVal && !col.nullable) {
        fields.push({ column: col.name, value: "" });
      }
    }
    if (fields.length === 0) return;
    setSaving(true);
    try {
      await onSubmit(fields);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={() => !saving && onClose()}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[84vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-modal"
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Plus className="size-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              {lang === "vi" ? `Thêm dòng mới · ${table}` : `Insert Row · ${table}`}
            </h3>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1 text-muted hover:bg-item-hover hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
          {columns.map((col) => {
            const isAuto =
              col.extra.toLowerCase().includes("auto_increment") ||
              col.extra.toLowerCase().includes("serial");
            const isNull = Boolean(nullFlags[col.name]);
            return (
              <div key={col.name} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5">
                    {col.key === "PRI" && <Key className="size-3 text-warning" />}
                    <span className="font-mono-code font-medium text-foreground">{col.name}</span>
                    <span className="font-mono-code text-[10px] text-muted">{col.dataType}</span>
                    {isAuto && <StatusBadge tone="neutral">AUTO</StatusBadge>}
                  </div>
                  {col.nullable && (
                    <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted">
                      <input
                        type="checkbox"
                        checked={isNull}
                        onChange={(e) =>
                          setNullFlags((p) => ({ ...p, [col.name]: e.target.checked }))
                        }
                      />
                      <span>NULL</span>
                    </label>
                  )}
                </div>
                <input
                  type="text"
                  disabled={isNull}
                  value={isNull ? "NULL" : values[col.name] ?? ""}
                  onChange={(e) => setValues((p) => ({ ...p, [col.name]: e.target.value }))}
                  placeholder={
                    isAuto
                      ? lang === "vi"
                        ? "(tự động tăng — để trống)"
                        : "(auto — leave blank)"
                      : col.defaultVal
                      ? `Default: ${col.defaultVal}`
                      : ""
                  }
                  className="np-input h-8 w-full rounded-lg px-2.5 font-mono-code text-xs disabled:opacity-50"
                />
              </div>
            );
          })}
        </div>

        <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs font-medium"
          >
            {lang === "vi" ? "Hủy" : "Cancel"}
          </button>
          <button
            type="submit"
            disabled={saving}
            className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-xs font-medium disabled:opacity-50"
          >
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
            <span>{lang === "vi" ? "Thêm dòng" : "Insert"}</span>
          </button>
        </div>
      </form>
    </div>
  );
};

// ---------- Row Inspector Modal (Pretty JSON + Copy + Quick Edit) ----------

function tryPrettyJson(val: string): string | null {
  const t = val.trim();
  if (!(t.startsWith("{") && t.endsWith("}")) && !(t.startsWith("[") && t.endsWith("]"))) {
    return null;
  }
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return null;
  }
}

export const RowInspectorModal: React.FC<{
  table: string;
  columns: string[];
  row: string[];
  primaryKey: string | null;
  canEdit: boolean;
  lang: "vi" | "en";
  onClose: () => void;
  onCopied: () => void;
  onSaveCell?: (col: string, val: string | null) => Promise<void>;
}> = ({ table, columns, row, primaryKey, canEdit, lang, onClose, onCopied, onSaveCell }) => {
  const [editingCol, setEditingCol] = useState<string | null>(null);
  const [draftVal, setDraftVal] = useState("");
  const [draftNull, setDraftNull] = useState(false);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (!editingCol || !onSaveCell) return;
    setSaving(true);
    try {
      await onSaveCell(editingCol, draftNull ? null : draftVal);
      setEditingCol(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[84vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-modal"
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">
              {lang === "vi" ? `Chi tiết dòng · ${table}` : `Row Inspector · ${table}`}
            </h3>
            {primaryKey && (
              <StatusBadge tone="primary">
                {primaryKey} = {row[columns.indexOf(primaryKey)] ?? ""}
              </StatusBadge>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const obj: Record<string, string | null> = {};
                columns.forEach((c, i) => {
                  const v = row[i] ?? "";
                  obj[c] = v === "NULL" ? null : v;
                });
                void navigator.clipboard.writeText(JSON.stringify(obj, null, 2));
                onCopied();
              }}
              className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-[11px]"
            >
              <Copy className="size-3" />
              <span>Copy JSON</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-lg p-1 text-muted hover:bg-item-hover hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 divide-y divide-border overflow-y-auto px-5 py-2">
          {columns.map((col, idx) => {
            const val = row[idx] ?? "";
            const isNull = val === "NULL";
            const pretty = !isNull ? tryPrettyJson(val) : null;
            const isEditing = editingCol === col;

            return (
              <div key={col} className="space-y-1.5 py-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {col === primaryKey && <Key className="size-3 text-warning" />}
                    <span className="font-mono-code text-xs font-semibold text-foreground">{col}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {canEdit && col !== primaryKey && !isEditing && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCol(col);
                          setDraftNull(isNull);
                          setDraftVal(isNull ? "" : val);
                        }}
                        className="cursor-pointer text-[11px] font-medium text-primary hover:underline"
                      >
                        {lang === "vi" ? "Sửa" : "Edit"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(isNull ? "" : val);
                        onCopied();
                      }}
                      className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
                      title="Copy"
                    >
                      <Copy className="size-3" />
                    </button>
                  </div>
                </div>

                {isEditing ? (
                  <div className="space-y-2">
                    <textarea
                      rows={pretty ? 6 : 2}
                      disabled={draftNull}
                      value={draftNull ? "NULL" : draftVal}
                      onChange={(e) => setDraftVal(e.target.value)}
                      className="np-input w-full rounded-lg p-2 font-mono-code text-xs disabled:opacity-50"
                    />
                    <div className="flex items-center justify-between">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-muted">
                        <input
                          type="checkbox"
                          checked={draftNull}
                          onChange={(e) => setDraftNull(e.target.checked)}
                        />
                        <span>Set NULL</span>
                      </label>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingCol(null)}
                          className="np-btn h-7 cursor-pointer rounded-md px-2.5 text-[11px]"
                        >
                          {lang === "vi" ? "Hủy" : "Cancel"}
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSave()}
                          className="np-btn-primary inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-3 text-[11px]"
                        >
                          {saving && <Loader2 className="size-3 animate-spin" />}
                          <span>{lang === "vi" ? "Lưu" : "Save"}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : pretty ? (
                  <pre className="term-panel max-h-56 overflow-auto whitespace-pre-wrap rounded-lg p-3 font-mono-code text-[11px] text-[#e6edf3]">
                    {pretty}
                  </pre>
                ) : isNull ? (
                  <span className="inline-block rounded bg-secondary px-1.5 py-0.5 font-mono-code text-[11px] italic text-muted">
                    NULL
                  </span>
                ) : (
                  <div className="break-all rounded-lg bg-background px-3 py-2 font-mono-code text-xs text-foreground">
                    {val || <span className="italic text-muted">(empty string)</span>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
