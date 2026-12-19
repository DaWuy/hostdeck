import type { ComponentProps } from "react";

// Hostdeck logo — Hướng 1: Khối chữ B / Cổng trạm (Bastion Gate)
export function ProductMark(props: ComponentProps<"svg">) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
      <rect x="4.5" y="4" width="4.5" height="16" rx="1.2" />
      <path d="M11 4h4.4a3.3 3.3 0 0 1 0 6.6H11V4z" />
      <path d="M11 12.6h5.3a3.7 3.7 0 0 1 0 7.4H11v-7.4z" />
    </svg>
  );
}
