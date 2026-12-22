import React, { useState } from "react";
import { Lock, KeyRound, Eye, EyeOff, ArrowRight, Sun, Moon } from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { extractErrorMessage } from "../../lib/format";

export const VaultGate: React.FC = () => {
  const { vault, setupVault, unlockVault, theme, toggleTheme } = useAppStore();
  const { t, lang, setLang } = useT();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isSetup = !vault.initialized;

  const strength = (() => {
    if (!password) return { label: "", pct: 0, color: "bg-secondary" };
    let score = 0;
    if (password.length >= 8) score++;
    if (password.length >= 12) score++;
    if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score++;
    if (/\d/.test(password)) score++;
    if (/[^A-Za-z0-9]/.test(password)) score++;
    if (score <= 2) return { label: t("vault.weak"), pct: 33, color: "bg-error" };
    if (score <= 3) return { label: t("vault.fair"), pct: 66, color: "bg-warning" };
    return { label: t("vault.strong"), pct: 100, color: "bg-success" };
  })();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (isSetup && password.length < 8) {
      setError(lang === "vi" ? "Tối thiểu 8 ký tự." : "At least 8 characters.");
      return;
    }
    if (isSetup && password !== confirmPassword) {
      setError(lang === "vi" ? "Mật khẩu không khớp." : "Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      if (isSetup) {
        await setupVault(password);
      } else {
        await unlockVault(password);
      }
      setPassword("");
      setConfirmPassword("");
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 w-full flex-1 items-center justify-center overflow-y-auto bg-background p-6">
      <div className="w-full max-w-sm rounded-2xl border border-border bg-surface p-6 shadow-card">
        <div className="mb-5 flex items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold text-foreground">
              {isSetup ? t("vault.createTitle") : t("vault.unlockTitle")}
            </h1>
            {isSetup && (
              <p className="mt-0.5 text-xs text-muted">{t("vault.createDesc")}</p>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "Light mode" : "Dark mode"}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-item-hover hover:text-foreground"
            >
              {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </button>
            <button
              type="button"
              onClick={() => setLang(lang === "vi" ? "en" : "vi")}
              className="inline-flex h-8 cursor-pointer items-center justify-center rounded-lg px-2 font-mono-code text-xs font-medium text-muted transition-colors hover:bg-item-hover hover:text-foreground"
            >
              {lang.toUpperCase()}
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
              <input
                id="vault-pass"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
                placeholder={isSetup ? t("vault.minChars") : t("vault.enterPass")}
                className="h-10 w-full rounded-xl border border-border bg-background pl-9 pr-9 text-sm text-foreground placeholder:text-muted outline-hidden transition-colors focus:border-focus focus:bg-surface"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Ẩn" : "Hiện"}
                className="absolute right-2 top-1/2 inline-flex size-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-muted hover:text-foreground"
                tabIndex={-1}
              >
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
            {isSetup && password.length > 0 && (
              <div className="mt-2 flex items-center gap-2">
                <div className="h-1 flex-1 overflow-hidden rounded-full bg-secondary">
                  <div
                    className={`h-full transition-all duration-200 ${strength.color}`}
                    style={{ width: `${strength.pct}%` }}
                  />
                </div>
                <span className="text-[11px] font-medium text-muted">{strength.label}</span>
              </div>
            )}
          </div>

          {isSetup && (
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
              <input
                id="vault-confirm"
                type={showPassword ? "text" : "password"}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder={t("vault.reenterPass")}
                className="h-10 w-full rounded-xl border border-border bg-background pl-9 pr-3 text-sm text-foreground placeholder:text-muted outline-hidden transition-colors focus:border-focus focus:bg-surface"
              />
            </div>
          )}

          {error && (
            <div className="rounded-lg bg-error-bg px-3 py-2 text-xs text-error-strong">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary-hover disabled:opacity-50"
          >
            {busy ? (
              <span>{t("vault.deriving")}</span>
            ) : (
              <>
                <span>{isSetup ? t("vault.createBtn") : t("vault.unlockBtn")}</span>
                <ArrowRight className="size-4" />
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
};
