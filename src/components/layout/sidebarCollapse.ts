// my-edition: icon-only sidebar state, shared by every <Sidebar /> instance and persisted.
// Ctrl+B toggles it, except while typing (terminal, inputs, editors), where Ctrl+B
// belongs to bash/tmux or the field.
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "hostdeck.sidebarCollapsed";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

let collapsed = read();

export function setSidebarCollapsed(next: boolean) {
  if (next === collapsed) return;
  collapsed = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
  } catch {
    // storage unavailable: state just won't persist
  }
  listeners.forEach((fn) => fn());
}

export function toggleSidebarCollapsed() {
  setSidebarCollapsed(!collapsed);
}

export function useSidebarCollapsed(): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => collapsed,
  );
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.closest(".xterm")) return true;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

// Registered once at module load, so several Sidebar instances never double-toggle.
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.repeat) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    if (e.key.toLowerCase() !== "b" || isTyping(e.target)) return;
    e.preventDefault();
    toggleSidebarCollapsed();
  });
}
