import React, { useState } from "react";
import {
  BookOpen,
  Bug,
  Check,
  Copy,
  Download,
  ExternalLink,
  Github,
  LifeBuoy,
  Mail,
  MessageCircle,
  User,
} from "lucide-react";
import { api } from "../../lib/api";
import { useAppStore } from "../../stores/appStore";
import { ProductMark } from "../product-brand/ProductMark";

const APP_VERSION = "1.1.0";
const REPO_URL = "https://github.com/ttkienn/hostdeck";
const RELEASES_URL = "https://github.com/ttkienn/hostdeck/releases";
const ISSUES_URL = "https://github.com/ttkienn/hostdeck/issues/new";
const GITHUB_AUTHOR_URL = "https://github.com/ttkienn";
const FACEBOOK_URL = "https://www.facebook.com/ttkiennn/";
const AUTHOR_EMAIL = "ttk.trungkien333@gmail.com";

export const AboutView: React.FC = () => {
  const { lang, pushToast } = useAppStore();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const openUrl = async (url: string) => {
    try {
      await api.openExternalUrl(url);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      pushToast("info", lang === "vi" ? "Đã sao chép." : "Copied.");
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      pushToast("error", lang === "vi" ? "Không thể sao chép." : "Clipboard denied.");
    }
  };

  const contacts = [
    {
      key: "github",
      label: "GitHub",
      value: "github.com/ttkienn",
      copyVal: GITHUB_AUTHOR_URL,
      url: GITHUB_AUTHOR_URL,
      icon: Github,
    },
    {
      key: "facebook",
      label: "Facebook",
      value: "facebook.com/ttkiennn",
      copyVal: FACEBOOK_URL,
      url: FACEBOOK_URL,
      icon: MessageCircle,
    },
    {
      key: "email",
      label: "Email",
      value: AUTHOR_EMAIL,
      copyVal: AUTHOR_EMAIL,
      url: `mailto:${AUTHOR_EMAIL}`,
      icon: Mail,
    },
  ];

  const supportLinks = [
    {
      key: "issues",
      title: lang === "vi" ? "Báo lỗi & Góp ý tính năng" : "Report a Bug / Request Feature",
      sub: "github.com/ttkienn/hostdeck/issues",
      url: ISSUES_URL,
      icon: Bug,
    },
    {
      key: "releases",
      title: lang === "vi" ? "Kiểm tra bản cập nhật mới" : "Check for New Releases",
      sub: "github.com/ttkienn/hostdeck/releases",
      url: RELEASES_URL,
      icon: Download,
    },
    {
      key: "docs",
      title: lang === "vi" ? "Tài liệu & Hướng dẫn cấu hình MCP" : "Documentation & MCP Setup Guide",
      sub: "github.com/ttkienn/hostdeck",
      url: REPO_URL,
      icon: BookOpen,
    },
  ];

  const versionSummary = `Hostdeck v${APP_VERSION} · Windows (64-bit)`;

  return (
    <div className="h-full overflow-y-auto p-4 lg:p-5">
      <div className="mx-auto max-w-4xl space-y-4">
        {/* App Header Card */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-surface p-5">
          <div className="flex items-center gap-3.5">
            <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground">
              <ProductMark className="size-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-semibold text-foreground">Hostdeck</h1>
                <span className="rounded-md bg-secondary px-2 py-0.5 font-mono-code text-[11px] font-medium text-foreground">
                  v{APP_VERSION}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-muted">
                {lang === "vi"
                  ? "Ứng dụng quản lý VPS Linux cục bộ trên Windows."
                  : "Local desktop Linux VPS manager for Windows."}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void copyText("version", versionSummary)}
              className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            >
              {copiedKey === "version" ? (
                <Check className="size-3.5 text-success" />
              ) : (
                <Copy className="size-3.5" />
              )}
              <span>{lang === "vi" ? "Chép phiên bản" : "Copy version"}</span>
            </button>
            <button
              type="button"
              onClick={() => void openUrl(REPO_URL)}
              className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            >
              <Github className="size-3.5" />
              <span>GitHub</span>
              <ExternalLink className="size-3" />
            </button>
          </div>
        </div>

        {/* 2-Column Author & Support */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Author Card */}
          <div className="space-y-3 rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <User className="size-3.5 text-primary" />
                <span>{lang === "vi" ? "Tác giả" : "Author"}</span>
              </div>
              <span className="text-xs font-medium text-foreground">Thiệu Trung Kiên</span>
            </div>

            <div className="space-y-2">
              {contacts.map((c) => {
                const Icon = c.icon;
                return (
                  <div
                    key={c.key}
                    className="flex items-center justify-between gap-2 rounded-lg bg-background px-3 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Icon className="size-4 shrink-0 text-muted" />
                      <div className="min-w-0">
                        <div className="text-[11px] text-muted">{c.label}</div>
                        <div className="truncate font-mono-code text-xs text-foreground">
                          {c.value}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void copyText(c.key, c.copyVal)}
                        title={lang === "vi" ? "Sao chép" : "Copy"}
                        className="np-btn inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted hover:text-foreground"
                      >
                        {copiedKey === c.key ? (
                          <Check className="size-3.5 text-success" />
                        ) : (
                          <Copy className="size-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void openUrl(c.url)}
                        className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-[11px] font-medium"
                      >
                        <span>{lang === "vi" ? "Mở" : "Open"}</span>
                        <ExternalLink className="size-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Support Card */}
          <div className="space-y-3 rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <LifeBuoy className="size-3.5 text-primary" />
                <span>{lang === "vi" ? "Liên hệ & Hỗ trợ" : "Support & Links"}</span>
              </div>
            </div>

            <div className="space-y-2">
              {supportLinks.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => void openUrl(item.url)}
                    className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg bg-background px-3 py-2.5 text-left transition-colors hover:bg-item-hover"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Icon className="size-4 shrink-0 text-muted" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-foreground">{item.title}</div>
                        <div className="truncate font-mono-code text-[11px] text-muted">
                          {item.sub}
                        </div>
                      </div>
                    </div>
                    <ExternalLink className="size-3.5 shrink-0 text-muted" />
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Local Storage Info Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-4 py-3 text-xs text-muted">
          <span>
            {lang === "vi"
              ? "Dữ liệu lưu cục bộ tại %APPDATA%\\com.nodepilot.app\\nodepilot.db · Không gửi telemetry."
              : "Data stored locally at %APPDATA%\\com.nodepilot.app\\nodepilot.db · No telemetry."}
          </span>
          <span className="font-mono-code text-[11px] text-foreground">v{APP_VERSION}</span>
        </div>
      </div>
    </div>
  );
};
