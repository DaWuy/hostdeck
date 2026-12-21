import React, { useEffect, useState } from "react";
import { Download, KeyRound, Loader2, X } from "lucide-react";
import { api } from "../../lib/api";
import { extractErrorMessage } from "../../lib/format";
import type { SshConfigCandidate } from "../../lib/types";
import { useAppStore } from "../../stores/appStore";

interface Props {
  onClose: () => void;
}

export const SshConfigImportModal: React.FC<Props> = ({ onClose }) => {
  const { lang, refreshServers, pushToast } = useAppStore();

  const [candidates, setCandidates] = useState<SshConfigCandidate[]>([]);
  const [selected, setSelected] = useState<Record<number, boolean>>({});
  const [groupName, setGroupName] = useState("Imported");
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    let active = true;
    void api
      .sshConfigDiscover()
      .then((list) => {
        if (!active) return;
        setCandidates(list);
        const init: Record<number, boolean> = {};
        list.forEach((_, idx) => {
          init[idx] = !list[idx].unsupportedProxy;
        });
        setSelected(init);
      })
      .catch((err) => {
        if (active) pushToast("error", extractErrorMessage(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [pushToast]);

  const chosen = candidates.filter((candidate, idx) => selected[idx] && !candidate.unsupportedProxy);

  const handleImport = async () => {
    if (chosen.length === 0) return;
    setImporting(true);
    try {
      const count = await api.sshConfigImport(chosen, groupName);
      await refreshServers();
      pushToast(
        "success",
        lang === "vi" ? `Đã nhập ${count} máy chủ từ ~/.ssh/config.` : `Imported ${count} server(s).`
      );
      onClose();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-surface-overlay shadow-modal"
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <h2 className="text-sm font-semibold text-foreground">
            {lang === "vi" ? "Nhập từ ~/.ssh/config" : "Import from ~/.ssh/config"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted">
              <Loader2 className="size-4 animate-spin text-primary" />
              <span>{lang === "vi" ? "Đang quét ~/.ssh/config..." : "Scanning ~/.ssh/config..."}</span>
            </div>
          ) : candidates.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted">
              {lang === "vi"
                ? "Không tìm thấy mục Host nào trong ~/.ssh/config."
                : "No Host entries found in ~/.ssh/config."}
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3">
                <label className="text-xs text-muted">
                  {lang === "vi" ? "Lưu vào nhóm" : "Target group"}
                </label>
                <input
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  className="np-input h-8 w-44 rounded-lg px-2.5 text-xs"
                />
              </div>

              <div className="divide-y divide-border/60 rounded-xl border border-border bg-surface">
                {candidates.map((c, idx) => (
                  <label
                    key={`${c.name}-${idx}`}
                    className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-xs hover:bg-item-hover"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <input
                        type="checkbox"
                        disabled={c.unsupportedProxy}
                        checked={!!selected[idx]}
                        onChange={(e) =>
                          setSelected((prev) => ({ ...prev, [idx]: e.target.checked }))
                        }
                        className="accent-primary"
                      />
                      <div className="min-w-0">
                        <div className="font-medium text-foreground">{c.name}</div>
                        <div className="truncate font-mono-code text-[11px] text-muted">
                          {c.username}@{c.host}:{c.port}
                        </div>
                        {c.cloudflareTunnel && <div className="text-primary">Cloudflare Tunnel / Access</div>}
                        {c.unsupportedProxy && (
                          <div className="text-warning">
                            {lang === "vi" ? "Cấu hình proxy phức tạp hoặc chưa hỗ trợ — cần thêm VPS thủ công." : "Unsupported or complex proxy config — add this server manually."}
                          </div>
                        )}
                      </div>
                    </div>
                    {c.hasIdentityContent && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded bg-success-bg px-1.5 py-0.5 text-[10px] text-success">
                        <KeyRound className="size-3" />
                        SSH Key
                      </span>
                    )}
                  </label>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border bg-surface px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="np-btn inline-flex h-8 cursor-pointer items-center rounded-lg px-3 text-xs"
          >
            {lang === "vi" ? "Hủy" : "Cancel"}
          </button>
          <button
            type="button"
            disabled={chosen.length === 0 || importing}
            onClick={() => void handleImport()}
            className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium disabled:opacity-40"
          >
            {importing ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Download className="size-3.5" />
            )}
            <span>
              {lang === "vi" ? `Nhập ${chosen.length} VPS` : `Import ${chosen.length} VPS`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
