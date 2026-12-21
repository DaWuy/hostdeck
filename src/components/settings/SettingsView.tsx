import React, { useCallback, useEffect, useState } from "react";
import { open as openFileDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import {
  Lock,
  KeyRound,
  Download,
  Upload,
  Database,
  Trash2,
  Save,
  RefreshCw,
  Loader2,
  CheckCircle2,
  Sliders,
  HardDrive,
  Sun,
  Moon,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { extractErrorMessage, formatBytes } from "../../lib/format";
import { CustomSelect } from "../ui/Primitives";
import type {
  AppSettings,
  StorageStats,
  VaultExportSummary,
  VaultImportSummary,
} from "../../lib/types";

export const SettingsView: React.FC = () => {
  const { appSettings, setAppSettings, theme, setTheme, refreshAll, pushToast } = useAppStore();
  const { t, lang, setLang } = useT();

  const [form, setForm] = useState<AppSettings>(appSettings);
  const [savingPrefs, setSavingPrefs] = useState(false);

  const [curPass, setCurPass] = useState("");
  const [newPass, setNewPass] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [rotatingPass, setRotatingPass] = useState(false);

  const [exportPass, setExportPass] = useState("");
  const [exportPassConfirm, setExportPassConfirm] = useState("");
  const [exporting, setExporting] = useState(false);
  const [lastExport, setLastExport] = useState<VaultExportSummary | null>(null);

  const [importPass, setImportPass] = useState("");
  const [importing, setImporting] = useState(false);
  const [lastImport, setLastImport] = useState<VaultImportSummary | null>(null);

  const [stats, setStats] = useState<StorageStats | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);
  const [pruning, setPruning] = useState<string | null>(null);

  useEffect(() => {
    setForm(appSettings);
  }, [appSettings]);

  const loadStats = useCallback(async () => {
    setLoadingStats(true);
    try {
      const s = await api.storageGetStats();
      setStats(s);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoadingStats(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPrefs(true);
    try {
      const saved = await api.settingsSave(form);
      setAppSettings(saved);
      pushToast("success", lang === "vi" ? "Đã lưu cài đặt." : "Saved.");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleChangeMasterPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPass.length < 8) {
      pushToast("warning", lang === "vi" ? "Mật khẩu mới tối thiểu 8 ký tự." : "Min 8 characters.");
      return;
    }
    if (newPass !== confirmPass) {
      pushToast("warning", lang === "vi" ? "Mật khẩu không khớp." : "Passwords do not match.");
      return;
    }
    setRotatingPass(true);
    try {
      await api.vaultChangeMasterPassword(curPass, newPass);
      setCurPass("");
      setNewPass("");
      setConfirmPass("");
      pushToast("success", lang === "vi" ? "Đã đổi mật khẩu." : "Password updated.");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setRotatingPass(false);
    }
  };

  const handleExportVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (exportPass.length < 8) {
      pushToast("warning", lang === "vi" ? "Mật khẩu file tối thiểu 8 ký tự." : "Min 8 characters.");
      return;
    }
    if (exportPass !== exportPassConfirm) {
      pushToast("warning", lang === "vi" ? "Mật khẩu không khớp." : "Passwords do not match.");
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    const dest = await saveFileDialog({
      title: lang === "vi" ? "Xuất bản sao lưu" : "Export Backup",
      defaultPath: `hostdeck-backup-${stamp}.npvault`,
      filters: [{ name: "Hostdeck Backup", extensions: ["npvault"] }],
    });
    if (!dest) return;

    setExporting(true);
    try {
      const summary = await api.vaultExportBackup(exportPass, dest);
      setLastExport(summary);
      setExportPass("");
      setExportPassConfirm("");
      pushToast(
        "success",
        lang === "vi"
          ? `Đã xuất ${summary.serversExported} VPS.`
          : `Exported ${summary.serversExported} server(s).`
      );
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  const handleImportVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importPass) {
      pushToast("warning", lang === "vi" ? "Nhập mật khẩu giải mã file." : "Enter passphrase.");
      return;
    }
    const picked = await openFileDialog({
      title: lang === "vi" ? "Nhập bản sao lưu" : "Import Backup",
      multiple: false,
      filters: [{ name: "Hostdeck Backup", extensions: ["npvault", "json"] }],
    });
    if (!picked || Array.isArray(picked)) return;

    setImporting(true);
    try {
      const summary = await api.vaultImportBackup(importPass, picked);
      setLastImport(summary);
      setImportPass("");
      await refreshAll();
      await loadStats();
      pushToast(
        "success",
        lang === "vi"
          ? `Đã nhập ${summary.serversImported} VPS.`
          : `Imported ${summary.serversImported} server(s).`
      );
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setImporting(false);
    }
  };

  const handlePruneMetrics = async (keepDays: number) => {
    setPruning(`metrics-${keepDays}`);
    try {
      const deleted = await api.storagePruneMetrics(keepDays);
      await loadStats();
      pushToast("success", lang === "vi" ? `Đã xóa ${deleted} bản ghi.` : `Removed ${deleted} rows.`);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setPruning(null);
    }
  };

  const handlePruneAudits = async (keepDays: number) => {
    setPruning(`audits-${keepDays}`);
    try {
      const deleted = await api.storagePruneAuditLogs(keepDays);
      await loadStats();
      pushToast("success", lang === "vi" ? `Đã xóa ${deleted} bản ghi.` : `Removed ${deleted} rows.`);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setPruning(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 lg:p-5 space-y-4">
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* General Preferences */}
        <form
          onSubmit={(e) => void handleSavePreferences(e)}
          className="rounded-xl border border-border bg-surface p-4 space-y-4"
        >
          <h2 className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <Sliders className="size-3.5 text-muted" />
            {t("set.preferences")}
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="mb-1.5 block text-xs text-muted">
                {lang === "vi" ? "Giao diện" : "Theme"}
              </label>
              <div className="seg-track flex rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => setTheme("light")}
                  className={`flex h-7 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs transition-colors ${
                    theme === "light" ? "seg-active" : "text-muted hover:text-foreground"
                  }`}
                >
                  <Sun className="size-3.5" />
                  <span>{lang === "vi" ? "Sáng" : "Light"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTheme("dark")}
                  className={`flex h-7 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs transition-colors ${
                    theme === "dark" ? "seg-active" : "text-muted hover:text-foreground"
                  }`}
                >
                  <Moon className="size-3.5" />
                  <span>{lang === "vi" ? "Tối" : "Dark"}</span>
                </button>
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs text-muted">{t("set.language")}</label>
              <CustomSelect
                value={lang}
                onChange={(v) => setLang(v as "vi" | "en")}
                align="left"
                options={[
                  { value: "vi", label: "Tiếng Việt" },
                  { value: "en", label: "English" },
                ]}
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs text-muted">{t("set.autoLock")}</label>
              <CustomSelect
                value={String(form.autoLockMins)}
                onChange={(v) => setForm({ ...form, autoLockMins: Number(v) })}
                align="left"
                options={[
                  { value: "0", label: lang === "vi" ? "Tắt" : "Off" },
                  { value: "5", label: lang === "vi" ? "5 phút" : "5 min" },
                  { value: "15", label: lang === "vi" ? "15 phút" : "15 min" },
                  { value: "30", label: lang === "vi" ? "30 phút" : "30 min" },
                  { value: "60", label: lang === "vi" ? "60 phút" : "60 min" },
                ]}
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs text-muted">{t("set.pollInterval")}</label>
              <CustomSelect
                value={String(form.defaultMonitorIntervalSecs)}
                onChange={(v) => setForm({ ...form, defaultMonitorIntervalSecs: Number(v) })}
                align="left"
                options={[
                  { value: "2", label: lang === "vi" ? "2 giây" : "2s" },
                  { value: "3", label: lang === "vi" ? "3 giây" : "3s" },
                  { value: "5", label: lang === "vi" ? "5 giây" : "5s" },
                  { value: "10", label: lang === "vi" ? "10 giây" : "10s" },
                  { value: "30", label: lang === "vi" ? "30 giây" : "30s" },
                ]}
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs text-muted">{t("set.termFont")}</label>
              <CustomSelect
                value={String(form.terminalFontSize)}
                onChange={(v) => setForm({ ...form, terminalFontSize: Number(v) })}
                align="left"
                options={[
                  { value: "12", label: "12 px" },
                  { value: "13", label: "13 px" },
                  { value: "14", label: "14 px" },
                  { value: "15", label: "15 px" },
                  { value: "16", label: "16 px" },
                ]}
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs text-muted">{t("set.sshTimeout")}</label>
              <CustomSelect
                value={String(form.defaultSshTimeoutSecs)}
                onChange={(v) => setForm({ ...form, defaultSshTimeoutSecs: Number(v) })}
                align="left"
                options={[
                  { value: "10", label: lang === "vi" ? "10 giây" : "10s" },
                  { value: "15", label: lang === "vi" ? "15 giây" : "15s" },
                  { value: "30", label: lang === "vi" ? "30 giây" : "30s" },
                  { value: "60", label: lang === "vi" ? "60 giây" : "60s" },
                ]}
              />
            </div>
          </div>

          <div className="space-y-2">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={!!form.autoConnectOnUnlock}
                onChange={(e) => setForm({ ...form, autoConnectOnUnlock: e.target.checked })}
                className="rounded"
              />
              {lang === "vi" ? "Tự kết nối tất cả VPS sau khi mở khóa két" : "Automatically connect all servers after unlocking the vault"}
            </label>
            <p className="pl-6 text-xs text-muted">
              {lang === "vi" ? "Áp dụng từ lần mở khóa tiếp theo. Vẫn hỏi xác nhận khóa máy chủ mới hoặc thay đổi." : "Applies on the next unlock. New or changed host keys still require confirmation."}
            </p>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={form.confirmDangerousCommands}
                onChange={(e) =>
                  setForm({ ...form, confirmDangerousCommands: e.target.checked })
                }
                className="rounded"
              />
              {lang === "vi" ? "Hỏi lại trước khi xóa / dọn rác" : "Confirm destructive actions"}
            </label>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                checked={!!form.minimizeToTray}
                onChange={(e) =>
                  setForm({ ...form, minimizeToTray: e.target.checked })
                }
                className="rounded"
              />
              {lang === "vi"
                ? "Thu gọn xuống khay hệ thống khi bấm X (giữ MCP Server & SSH Tunnel chạy nền)"
                : "Minimize to system tray on close (keeps MCP Server & SSH Tunnels running)"}
            </label>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingPrefs}
              className="np-btn-primary flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            >
              {savingPrefs ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
              {t("set.savePrefs")}
            </button>
          </div>
        </form>

        {/* Change Master Password */}
        <form
          onSubmit={(e) => void handleChangeMasterPassword(e)}
          className="rounded-xl border border-border bg-surface p-4 space-y-3"
        >
          <h2 className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <KeyRound className="size-3.5 text-muted" />
            {t("set.changePass")}
          </h2>

          <div>
            <label className="mb-1 block text-xs text-muted">
              {lang === "vi" ? "Mật khẩu hiện tại" : "Current password"}
            </label>
            <input
              type="password"
              required
              value={curPass}
              onChange={(e) => setCurPass(e.target.value)}
              className="np-input h-9 w-full rounded-lg px-3 text-xs"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-muted">
                {lang === "vi" ? "Mật khẩu mới (≥ 8 ký tự)" : "New password (min 8)"}
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={newPass}
                onChange={(e) => setNewPass(e.target.value)}
                className="np-input h-9 w-full rounded-lg px-3 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">
                {lang === "vi" ? "Nhập lại" : "Confirm"}
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmPass}
                onChange={(e) => setConfirmPass(e.target.value)}
                className="np-input h-9 w-full rounded-lg px-3 text-xs"
              />
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={rotatingPass}
              className="np-btn flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            >
              {rotatingPass ? <Loader2 className="size-3.5 animate-spin" /> : <Lock className="size-3.5" />}
              {t("set.updatePass")}
            </button>
          </div>
        </form>
      </div>

      {/* Backup Export & Import */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <form
          onSubmit={(e) => void handleExportVault(e)}
          className="rounded-xl border border-border bg-surface p-4 space-y-3"
        >
          <h2 className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <Download className="size-3.5 text-muted" />
            {t("set.exportVault")} (.npvault)
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-muted">
                {lang === "vi" ? "Mật khẩu file" : "Passphrase"}
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={exportPass}
                onChange={(e) => setExportPass(e.target.value)}
                className="np-input h-9 w-full rounded-lg px-3 text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">
                {lang === "vi" ? "Nhập lại" : "Confirm"}
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={exportPassConfirm}
                onChange={(e) => setExportPassConfirm(e.target.value)}
                className="np-input h-9 w-full rounded-lg px-3 text-xs"
              />
            </div>
          </div>

          {lastExport && (
            <div className="rounded-lg bg-success-bg px-3 py-2 text-xs text-success">
              <div className="flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="size-3.5" />
                {lastExport.filePath}
              </div>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={exporting}
              className="np-btn-primary flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            >
              {exporting ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
              {lang === "vi" ? "Xuất file" : "Export"}
            </button>
          </div>
        </form>

        <form
          onSubmit={(e) => void handleImportVault(e)}
          className="rounded-xl border border-border bg-surface p-4 space-y-3"
        >
          <h2 className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <Upload className="size-3.5 text-muted" />
            {t("set.importVault")} (.npvault)
          </h2>

          <div>
            <label className="mb-1 block text-xs text-muted">
              {lang === "vi" ? "Mật khẩu file" : "Passphrase"}
            </label>
            <input
              type="password"
              required
              value={importPass}
              onChange={(e) => setImportPass(e.target.value)}
              className="np-input h-9 w-full rounded-lg px-3 text-xs"
            />
          </div>

          {lastImport && (
            <div className="rounded-lg bg-primary-light px-3 py-2 text-xs text-primary">
              +{lastImport.serversImported} VPS · +{lastImport.sshKeysImported} SSH key
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={importing}
              className="np-btn flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            >
              {importing ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
              {lang === "vi" ? "Chọn file" : "Choose file"}
            </button>
          </div>
        </form>
      </div>

      {/* Local Storage */}
      <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <Database className="size-3.5 text-muted" />
            {t("set.localDb")}
          </h2>
          <button
            type="button"
            onClick={() => void loadStats()}
            disabled={loadingStats}
            className="np-btn flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs"
          >
            <RefreshCw className={`size-3 ${loadingStats ? "animate-spin" : ""}`} />
            {t("common.refresh")}
          </button>
        </div>

        {stats && (
          <>
            <div className="flex items-center justify-between gap-2 rounded-lg bg-background px-3 py-2 font-mono-code text-xs">
              <span className="flex items-center gap-2 truncate text-muted">
                <HardDrive className="size-3.5 shrink-0" />
                <span className="truncate">{stats.dbPath}</span>
              </span>
              <span className="shrink-0 text-foreground">{formatBytes(stats.dbSizeBytes)}</span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              {[
                { label: "VPS", value: stats.serversCount },
                { label: "SSH Key", value: stats.sshKeysCount },
                { label: "Metrics", value: stats.metricSnapshotsCount },
                { label: "Snapshots", value: stats.configBackupsCount },
                { label: "Logs", value: stats.auditLogsCount },
                { label: "Alerts", value: stats.alertEventsCount },
              ].map((st) => (
                <div key={st.label} className="rounded-lg bg-background p-2.5">
                  <div className="text-[11px] text-muted">{st.label}</div>
                  <div className="mt-0.5 font-mono-code text-sm font-semibold text-foreground">
                    {st.value.toLocaleString()}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handlePruneMetrics(7)}
                disabled={pruning !== null}
                className="np-btn flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs"
              >
                <Trash2 className="size-3.5 text-muted" />
                {lang === "vi" ? "Xóa metrics > 7 ngày" : "Prune metrics > 7d"}
              </button>
              <button
                type="button"
                onClick={() => void handlePruneMetrics(0)}
                disabled={pruning !== null}
                className="np-btn flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs hover:text-error-strong"
              >
                <Trash2 className="size-3.5 text-danger" />
                {lang === "vi" ? "Xóa toàn bộ metrics" : "Clear metrics"}
              </button>
              <button
                type="button"
                onClick={() => void handlePruneAudits(30)}
                disabled={pruning !== null}
                className="np-btn flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs"
              >
                <Trash2 className="size-3.5 text-muted" />
                {lang === "vi" ? "Xóa log > 30 ngày" : "Prune logs > 30d"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
