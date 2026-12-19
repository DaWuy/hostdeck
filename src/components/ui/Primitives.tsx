import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export type BadgeTone = "success" | "warning" | "error" | "neutral" | "primary";

export const StatusBadge: React.FC<{
  tone: BadgeTone;
  children: React.ReactNode;
  className?: string;
}> = ({ tone, children, className = "" }) => {
  const styles: Record<BadgeTone, string> = {
    success: "bg-success-bg text-success",
    warning: "bg-warning-bg text-warning",
    error: "bg-error-bg text-error-strong",
    neutral: "bg-neutral-bg text-neutral",
    primary: "bg-primary-light text-primary",
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${styles[tone]} ${className}`}
    >
      {children}
    </span>
  );
};

export const ProgressBar: React.FC<{
  value: number;
  warnAt?: number;
  dangerAt?: number;
  className?: string;
}> = ({ value, warnAt = 70, dangerAt = 85, className = "" }) => {
  const clamped = Math.max(0, Math.min(100, value));
  const barColor =
    clamped >= dangerAt
      ? "bg-error"
      : clamped >= warnAt
      ? "bg-warning"
      : "bg-primary";
  return (
    <div className={`h-1.5 w-full overflow-hidden rounded-full bg-secondary ${className}`}>
      <div
        className={`h-full rounded-full transition-[width] duration-300 ${barColor}`}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
};

export interface SelectOption {
  value: string;
  label: string;
}

export const CustomSelect: React.FC<{
  value: string;
  onChange: (val: string) => void;
  options: SelectOption[];
  placeholder?: string;
  className?: string;
  align?: "left" | "right";
}> = ({ value, onChange, options, placeholder = "Chọn...", className = "", align = "right" }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const active = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className={`relative ${className}`}>
      <button
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="group flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 text-left text-xs text-foreground outline-hidden transition-colors hover:bg-surface-hover focus-visible:border-focus aria-expanded:border-focus"
      >
        <span className={`truncate ${active ? "text-foreground" : "text-muted"}`}>
          {active ? active.label : placeholder}
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted transition-transform group-aria-expanded:rotate-180" />
      </button>

      <div
        role="listbox"
        className={`absolute ${
          align === "left" ? "left-0" : "right-0"
        } z-40 mt-2 flex min-w-full w-56 max-h-72 overflow-y-auto flex-col gap-1 rounded-2xl border border-border bg-surface-overlay p-1 shadow-popover transition-all duration-150 ${
          open
            ? "pointer-events-auto translate-y-0 scale-100 opacity-100"
            : "pointer-events-none -translate-y-1 scale-95 opacity-0"
        }`}
      >
        {options.map((opt) => {
          const isSelected = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              role="option"
              aria-selected={isSelected}
              onClick={() => {
                onChange(opt.value);
                setOpen(false);
              }}
              className={`flex min-h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-3 text-left text-sm transition-colors hover:bg-item-hover ${
                isSelected ? "font-medium text-foreground" : "text-foreground/85"
              }`}
            >
              <span className="truncate">{opt.label}</span>
              {isSelected && <Check className="size-4 shrink-0 text-primary" />}
            </button>
          );
        })}
      </div>
    </div>
  );
};
