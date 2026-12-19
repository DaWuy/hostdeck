import React, { useCallback, useEffect, useState } from "react";
import {
  Bell,
  Plus,
  Send,
  Trash2,
  RefreshCw,
  AlertTriangle,
  Webhook,
  Sliders,
  Loader2,
  CheckCircle2,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { api } from "../../lib/api";
import { extractErrorMessage, formatDateTime } from "../../lib/format";
import type { AlertChannel, AlertEvent, AlertRule } from "../../lib/types";
import { StatusBadge } from "../ui/Primitives";

export const AlertsView: React.FC = () => {
  const { servers, lang, pushToast, askConfirm } = useAppStore();
  const [tab, setTab] = useState<"rules" | "channels" | "events">("rules");

  const [rules, setRules] = useState<AlertRule[]>([]);
  const [channels, setChannels] = useState<AlertChannel[]>([]);
  const [events, setEvents] = useState<AlertEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [ruleName, setRuleName] = useState("");
  const [ruleServerId, setRuleServerId] = useState("*");
  const [ruleMetric, setRuleMetric] = useState<"cpu_pct" | "mem_pct" | "disk_pct" | "load1">("cpu_pct");
  const [ruleThreshold, setRuleThreshold] = useState(85);
  const [ruleCooldown, setRuleCooldown] = useState(15);

  const [chName, setChName] = useState("");
  const [chKind, setChKind] = useState<"telegram" | "discord" | "webhook">("telegram");
  const [chWebhook, setChWebhook] = useState("");
  const [chTgToken, setChTgToken] = useState("");
  const [chTgChat, setChTgChat] = useState("");

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [r, c, e] = await Promise.all([
        api.alertsListRules(),
        api.alertsListChannels(),
        api.alertsListEvents(60),
      ]);
      setRules(r);
      setChannels(c);
      setEvents(e);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyId("rule");
    try {
      await api.alertsUpsertRule({
        name: ruleName.trim(),
        serverId: ruleServerId,
        metric: ruleMetric,
        threshold: ruleThreshold,
        cooldownMins: ruleCooldown,
        enabled: true,
      });
      setRuleName("");
      pushToast("success", lang === "vi" ? "Đã lưu quy tắc cảnh báo." : "Rule saved.");
      await loadAll();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleAddChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyId("channel");
    try {
      await api.alertsUpsertChannel({
        name: chName.trim(),
        kind: chKind,
        enabled: true,
        webhookUrl: chKind !== "telegram" ? chWebhook.trim() : null,
        telegramBotToken: chKind === "telegram" ? chTgToken.trim() : null,
        telegramChatId: chKind === "telegram" ? chTgChat.trim() : null,
      });
      setChName("");
      setChWebhook("");
      setChTgToken("");
      setChTgChat("");
      pushToast("success", lang === "vi" ? "Đã lưu kênh nhận cảnh báo." : "Channel saved.");
      await loadAll();
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
        <div className="flex items-center gap-2">
          <Bell className="size-4 text-warning" />
          <h1 className="text-sm font-semibold text-foreground">
            {lang === "vi" ? "Cảnh báo" : "Alerts"}
          </h1>
        </div>

        <div className="flex items-center gap-2">
          <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
            {[
              { id: "rules" as const, label: `${lang === "vi" ? "Quy tắc" : "Rules"} (${rules.length})`, icon: Sliders },
              { id: "channels" as const, label: `${lang === "vi" ? "Kênh gửi" : "Channels"} (${channels.length})`, icon: Webhook },
              { id: "events" as const, label: `${lang === "vi" ? "Sự kiện" : "Events"} (${events.length})`, icon: AlertTriangle },
            ].map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 font-medium transition ${
                    tab === t.id ? "seg-active" : "text-muted hover:text-foreground"
                  }`}
                >
                  <Icon className="size-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="np-btn inline-flex size-8 cursor-pointer items-center justify-center rounded-lg"
          >
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-5">
        {tab === "rules" && (
          <>
            <form
              onSubmit={handleAddRule}
              className="grid grid-cols-1 items-end gap-2.5 rounded-xl border border-border bg-surface p-4 sm:grid-cols-12"
            >
              <div className="sm:col-span-3">
                <label className="mb-1 block text-[11px] text-muted">
                  {lang === "vi" ? "Tên quy tắc *" : "Rule Name *"}
                </label>
                <input
                  required
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder="CPU > 85%"
                  className="np-input h-9 w-full rounded-lg px-2.5 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] text-muted">VPS</label>
                <select
                  value={ruleServerId}
                  onChange={(e) => setRuleServerId(e.target.value)}
                  className="np-input h-9 w-full rounded-lg px-2.5 text-xs"
                >
                  <option value="*">{lang === "vi" ? "Tất cả VPS" : "All VPS"}</option>
                  {servers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] text-muted">
                  {lang === "vi" ? "Chỉ số" : "Metric"}
                </label>
                <select
                  value={ruleMetric}
                  onChange={(e) =>
                    setRuleMetric(e.target.value as "cpu_pct" | "mem_pct" | "disk_pct" | "load1")
                  }
                  className="np-input h-9 w-full rounded-lg px-2.5 text-xs"
                >
                  <option value="cpu_pct">CPU %</option>
                  <option value="mem_pct">RAM %</option>
                  <option value="disk_pct">Disk %</option>
                  <option value="load1">Load 1m</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] text-muted">
                  {lang === "vi" ? "Ngưỡng (>=)" : "Threshold (>=)"}
                </label>
                <input
                  type="number"
                  step="0.5"
                  value={ruleThreshold}
                  onChange={(e) => setRuleThreshold(Number(e.target.value))}
                  className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
                />
              </div>
              <div className="sm:col-span-1">
                <label className="mb-1 block text-[11px] text-muted">
                  {lang === "vi" ? "Chờ (p)" : "Cool"}
                </label>
                <input
                  type="number"
                  min={1}
                  value={ruleCooldown}
                  onChange={(e) => setRuleCooldown(Number(e.target.value))}
                  className="np-input h-9 w-full rounded-lg px-2 font-mono-code text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={busyId === "rule"}
                  className="np-btn-primary inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1 rounded-lg px-3 text-xs font-medium"
                >
                  <Plus className="size-3.5" /> {lang === "vi" ? "Thêm" : "Add"}
                </button>
              </div>
            </form>

            <div className="overflow-hidden rounded-xl border border-border bg-surface">
              <table className="w-full text-xs">
                <thead className="border-b border-border text-[11px] text-muted">
                  <tr>
                    <th className="py-2.5 pl-4 text-left font-medium">{lang === "vi" ? "Quy tắc" : "Rule"}</th>
                    <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Phạm vi" : "Scope"}</th>
                    <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Điều kiện" : "Condition"}</th>
                    <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Chờ lặp" : "Cooldown"}</th>
                    <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Lần cuối" : "Last"}</th>
                    <th className="py-2.5 pr-4 text-right font-medium"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {rules.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-muted">
                        {lang === "vi" ? "Chưa có quy tắc nào." : "No rules yet."}
                      </td>
                    </tr>
                  ) : (
                    rules.map((r) => {
                      const scopeName =
                        r.serverId === "*"
                          ? lang === "vi" ? "Tất cả VPS" : "All VPS"
                          : servers.find((s) => s.id === r.serverId)?.name ?? r.serverId;
                      return (
                        <tr key={r.id} className="hover:bg-item-hover">
                          <td className="py-2.5 pl-4 font-medium text-foreground">{r.name}</td>
                          <td className="py-2.5 text-foreground">{scopeName}</td>
                          <td className="py-2.5 font-mono-code text-warning">
                            {r.metric} &gt;= {r.threshold}
                          </td>
                          <td className="py-2.5 font-mono-code text-muted">{r.cooldownMins}m</td>
                          <td className="py-2.5 font-mono-code text-[11px] text-muted">
                            {r.lastTriggeredAt ? formatDateTime(r.lastTriggeredAt) : "—"}
                          </td>
                          <td className="py-2.5 pr-4 text-right">
                            <button
                              type="button"
                              onClick={async () => {
                                const ok = await askConfirm({
                                  title: lang === "vi" ? `Xóa quy tắc "${r.name}"?` : `Delete "${r.name}"?`,
                                  confirmLabel: lang === "vi" ? "Xóa" : "Delete",
                                  danger: true,
                                });
                                if (!ok) return;
                                await api.alertsDeleteRule(r.id);
                                await loadAll();
                              }}
                              className="cursor-pointer rounded-md p-1.5 text-muted hover:bg-danger-bg hover:text-danger"
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === "channels" && (
          <>
            <form onSubmit={handleAddChannel} className="space-y-3 rounded-xl border border-border bg-surface p-4">
              <h3 className="text-xs font-semibold text-foreground">
                {lang === "vi" ? "Thêm kênh thông báo" : "Add Notification Channel"}
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                <div className="sm:col-span-3">
                  <label className="mb-1 block text-[11px] text-muted">
                    {lang === "vi" ? "Tên kênh *" : "Label *"}
                  </label>
                  <input
                    required
                    value={chName}
                    onChange={(e) => setChName(e.target.value)}
                    placeholder="Ops Telegram"
                    className="np-input h-9 w-full rounded-lg px-2.5 text-xs"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] text-muted">
                    {lang === "vi" ? "Loại" : "Provider"}
                  </label>
                  <select
                    value={chKind}
                    onChange={(e) =>
                      setChKind(e.target.value as "telegram" | "discord" | "webhook")
                    }
                    className="np-input h-9 w-full rounded-lg px-2.5 text-xs"
                  >
                    <option value="telegram">Telegram</option>
                    <option value="discord">Discord</option>
                    <option value="webhook">Webhook</option>
                  </select>
                </div>

                {chKind === "telegram" ? (
                  <>
                    <div className="sm:col-span-4">
                      <label className="mb-1 block text-[11px] text-muted">Bot Token *</label>
                      <input
                        required
                        type="password"
                        value={chTgToken}
                        onChange={(e) => setChTgToken(e.target.value)}
                        placeholder="123456:ABC-DEF..."
                        className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="mb-1 block text-[11px] text-muted">Chat ID *</label>
                      <input
                        required
                        value={chTgChat}
                        onChange={(e) => setChTgChat(e.target.value)}
                        placeholder="-1001234567890"
                        className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
                      />
                    </div>
                  </>
                ) : (
                  <div className="sm:col-span-7">
                    <label className="mb-1 block text-[11px] text-muted">Webhook URL *</label>
                    <input
                      required
                      type="url"
                      value={chWebhook}
                      onChange={(e) => setChWebhook(e.target.value)}
                      placeholder="https://discord.com/api/webhooks/..."
                      className="np-input h-9 w-full rounded-lg px-2.5 font-mono-code text-xs"
                    />
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busyId === "channel"}
                  className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
                >
                  <Plus className="size-3.5" /> {lang === "vi" ? "Lưu kênh" : "Save"}
                </button>
              </div>
            </form>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {channels.map((ch) => (
                <div
                  key={ch.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface p-4"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-foreground">{ch.name}</span>
                      <StatusBadge tone="primary">{ch.kind}</StatusBadge>
                    </div>
                    <div className="mt-1 truncate font-mono-code text-[11px] text-muted">
                      {ch.targetPreview}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busyId === ch.id}
                      onClick={async () => {
                        setBusyId(ch.id);
                        try {
                          const msg = await api.alertsTestChannel(ch.id);
                          pushToast("success", msg);
                        } catch (err) {
                          pushToast("error", extractErrorMessage(err));
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs"
                    >
                      {busyId === ch.id ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <Send className="size-3 text-success" />
                      )}
                      <span>{lang === "vi" ? "Thử" : "Test"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await askConfirm({
                          title: lang === "vi" ? `Xóa kênh "${ch.name}"?` : `Delete "${ch.name}"?`,
                          confirmLabel: lang === "vi" ? "Xóa" : "Delete",
                          danger: true,
                        });
                        if (!ok) return;
                        await api.alertsDeleteChannel(ch.id);
                        await loadAll();
                      }}
                      className="cursor-pointer rounded-md p-1.5 text-muted hover:bg-danger-bg hover:text-danger"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {tab === "events" && (
          <div className="overflow-hidden rounded-xl border border-border bg-surface">
            <table className="w-full text-xs">
              <thead className="border-b border-border text-[11px] text-muted">
                <tr>
                  <th className="py-2.5 pl-4 text-left font-medium">{lang === "vi" ? "Thời gian" : "Time"}</th>
                  <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Mức" : "Level"}</th>
                  <th className="py-2.5 text-left font-medium">VPS</th>
                  <th className="py-2.5 text-left font-medium">{lang === "vi" ? "Nội dung" : "Message"}</th>
                  <th className="py-2.5 pr-4 text-right font-medium">{lang === "vi" ? "Đã gửi" : "Sent"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {events.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-success">
                      <CheckCircle2 className="mr-1.5 inline size-4" />
                      {lang === "vi" ? "Chưa có cảnh báo nào." : "No alerts triggered."}
                    </td>
                  </tr>
                ) : (
                  events.map((ev) => (
                    <tr key={ev.id} className="hover:bg-item-hover">
                      <td className="whitespace-nowrap py-2.5 pl-4 font-mono-code text-[11px] text-muted">
                        {formatDateTime(ev.createdAt)}
                      </td>
                      <td className="py-2.5">
                        <StatusBadge tone={ev.severity === "critical" ? "error" : "warning"}>
                          {ev.severity}
                        </StatusBadge>
                      </td>
                      <td className="whitespace-nowrap py-2.5 font-medium text-foreground">
                        {ev.serverName}
                      </td>
                      <td className="py-2.5 text-foreground">{ev.message}</td>
                      <td className="py-2.5 pr-4 text-right font-mono-code text-primary">
                        {ev.deliveredChannels}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
