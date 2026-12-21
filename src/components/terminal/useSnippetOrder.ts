// my-edition: user-defined order for the terminal snippet rail, kept in localStorage so
// the upstream snippets table (sorted by category, name) stays untouched.
//
// Dragging uses pointer events, not HTML5 drag-and-drop: Tauri's native file drop
// handler on Windows swallows HTML5 dragover/drop events inside the webview.
// The grabbed card follows the pointer and the others slide aside live.
import type React from "react";
import { useMemo, useRef, useState } from "react";
import { applyOrder, arrayMove, dragTargetIndex, shiftFor } from "./snippetOrder";

const STORAGE_KEY = "hostdeck.snippetOrder";
const SLIDE = "transform 160ms cubic-bezier(0.2, 0, 0, 1)";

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
  from: number;
  /** Pointer travel since grab, clamped to the list. */
  dy: number;
  /** Distance between two consecutive rows (row height + gap). */
  step: number;
  target: number;
}

export function useSnippetOrder<T extends { id: string }>(items: T[]) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [order, setOrder] = useState<string[]>(readOrder);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const startYRef = useRef(0);
  // One frame without transitions right after a drop, so rows don't animate back
  // from their temporary offsets once they take their new DOM positions.
  const [settling, setSettling] = useState(false);

  const sorted = useMemo(() => applyOrder(items, order), [items, order]);

  const updateDrag = (next: DragState | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  const rowStep = (): number => {
    const rows = listRef.current?.querySelectorAll<HTMLElement>("[data-snippet-row]");
    if (!rows || rows.length === 0) return 0;
    if (rows.length === 1) return rows[0].getBoundingClientRect().height;
    return rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top;
  };

  const handleProps = (id: string) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      const from = sorted.findIndex((s) => s.id === id);
      if (from < 0) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      startYRef.current = e.clientY;
      updateDrag({ id, from, dy: 0, step: rowStep(), target: from });
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const cur = dragRef.current;
      if (!cur || cur.id !== id) return;
      const count = sorted.length;
      const raw = e.clientY - startYRef.current;
      const dy = Math.max(-cur.from * cur.step, Math.min((count - 1 - cur.from) * cur.step, raw));
      updateDrag({ ...cur, dy, target: dragTargetIndex(cur.from, dy, cur.step, count) });
    },
    onPointerUp: () => {
      const cur = dragRef.current;
      if (cur && cur.id === id && cur.target !== cur.from) {
        const next = arrayMove(sorted.map((s) => s.id), cur.from, cur.target);
        setSettling(true);
        setOrder(next);
        requestAnimationFrame(() => requestAnimationFrame(() => setSettling(false)));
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

  /** Inline style for the row at `index`: follows the pointer, or slides aside. */
  const rowStyle = (index: number, id: string): React.CSSProperties | undefined => {
    if (!drag) return settling ? { transition: "none" } : undefined;
    if (id === drag.id) {
      return {
        transform: `translateY(${drag.dy}px) scale(1.02)`,
        transition: "none",
        position: "relative",
        zIndex: 10,
      };
    }
    return {
      transform: `translateY(${shiftFor(index, drag.from, drag.target, drag.step)}px)`,
      transition: SLIDE,
    };
  };

  return {
    listRef,
    sorted,
    handleProps,
    rowStyle,
    draggingId: drag?.id ?? null,
  };
}
