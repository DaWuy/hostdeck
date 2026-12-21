// my-edition: user-defined order for the terminal snippet rail, kept in localStorage so
// the upstream snippets table (sorted by category, name) stays untouched.
//
// Dragging uses pointer events, not HTML5 drag-and-drop: Tauri's native file drop
// handler on Windows swallows HTML5 dragover/drop events inside the webview.
import type React from "react";
import { useMemo, useRef, useState } from "react";
import { applyOrder, moveId } from "./snippetOrder";

const STORAGE_KEY = "hostdeck.snippetOrder";

function readOrder(): string[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

interface DragState {
  id: string;
  target: number;
}

export function useSnippetOrder<T extends { id: string }>(items: T[]) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [order, setOrder] = useState<string[]>(readOrder);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const sorted = useMemo(() => applyOrder(items, order), [items, order]);

  const updateDrag = (next: DragState | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  // Insertion slot under the pointer: number of rows whose vertical middle is above it.
  const slotAt = (clientY: number): number => {
    const rows = listRef.current?.querySelectorAll<HTMLElement>("[data-snippet-row]");
    let slot = 0;
    rows?.forEach((el) => {
      const r = el.getBoundingClientRect();
      if (clientY > r.top + r.height / 2) slot += 1;
    });
    return slot;
  };

  const handleProps = (id: string) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      updateDrag({ id, target: slotAt(e.clientY) });
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const cur = dragRef.current;
      if (!cur || cur.id !== id) return;
      const target = slotAt(e.clientY);
      if (target !== cur.target) updateDrag({ id, target });
    },
    onPointerUp: () => {
      const cur = dragRef.current;
      if (cur && cur.id === id) {
        const next = moveId(sorted.map((s) => s.id), id, cur.target);
        setOrder(next);
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
          // storage full or disabled: order just won't persist
        }
      }
      updateDrag(null);
    },
    onPointerCancel: () => updateDrag(null),
    // The row itself runs the snippet on click; grabbing the handle must not.
    onClick: (e: React.MouseEvent<HTMLElement>) => e.stopPropagation(),
  });

  return {
    listRef,
    sorted,
    handleProps,
    draggingId: drag?.id ?? null,
    dropSlot: drag?.target ?? null,
  };
}
