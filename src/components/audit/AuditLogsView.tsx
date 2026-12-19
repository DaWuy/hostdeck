import React, { useEffect, useState } from "react";
import { ShieldCheck, RefreshCw, Search } from "lucide-react";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import type { AuditLogRecord } from "../../lib/types";
import { useAppStore } from "../../stores/appStore";
import { StatusBadge } from "../ui/Primitives";

export const AuditLogsView: React.FC = () => {
  const { lang } = useAppStore();
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      const list = await api.listAuditLogs(150);
      setLogs(list);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const filtered = logs.filter((l) => {
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return (
      l.action.toLowerCase().includes(q) ||
      l.target.toLowerCase().includes(q) ||
      l.detail.toLowerCase().includes(q)
    );
  });

  return (
    <div className="h-full overflow-y-auto p-4 lg:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-primary" />
          <h1 className="text-sm font-semibold text-foreground">
            {lang === "vi" ? "Nhật ký thao tác" : "Audit Log"}
          </h1>
          <span className="font-mono-code text-xs text-muted">({filtered.length})</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={lang === "vi" ? "Lọc thao tác, đối tượng..." : "Filter action, target..."}
              className="np-input h-8 w-52 rounded-lg pl-8 pr-3 text-xs"
            />
          </div>
          <button
            onClick={() => void load()}
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            {lang === "vi" ? "Làm mới" : "Refresh"}
          </button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-surface">
        <table className="w-full text-xs">
          <thead className="border-b border-border text-[11px] text-muted">
            <tr>
              <th className="py-2.5 pl-4 text-left font-medium">
                {lang === "vi" ? "Thời gian" : "Timestamp"}
              </th>
              <th className="py-2.5 text-left font-medium">
                {lang === "vi" ? "Thao tác" : "Action"}
              </th>
              <th className="py-2.5 text-left font-medium">
                {lang === "vi" ? "Trạng thái" : "Status"}
              </th>
              <th className="py-2.5 text-left font-medium">
                {lang === "vi" ? "Đối tượng" : "Target"}
              </th>
              <th className="py-2.5 pr-4 text-left font-medium">
                {lang === "vi" ? "Chi tiết" : "Detail"}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-10 text-center text-muted">
                  {lang === "vi" ? "Chưa có nhật ký nào." : "No audit entries yet."}
                </td>
              </tr>
            ) : (
              filtered.map((l) => (
                <tr key={l.id} className="hover:bg-item-hover">
                  <td className="whitespace-nowrap py-2.5 pl-4 font-mono-code text-[11px] text-muted">
                    {formatDateTime(l.createdAt)}
                  </td>
                  <td className="whitespace-nowrap py-2.5 font-mono-code text-primary">
                    {l.action}
                  </td>
                  <td className="py-2.5">
                    <StatusBadge
                      tone={
                        l.status === "ok"
                          ? "success"
                          : l.status === "pending"
                            ? "warning"
                            : "error"
                      }
                    >
                      {l.status}
                    </StatusBadge>
                  </td>
                  <td className="max-w-[200px] truncate py-2.5 font-mono-code text-foreground">
                    {l.target}
                  </td>
                  <td className="max-w-md truncate py-2.5 pr-4 text-muted">{l.detail}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
