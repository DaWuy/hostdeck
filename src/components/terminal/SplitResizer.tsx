// my-edition: draggable divider between the two terminal panes in split mode.
// The ratio is remembered per split direction; double-click resets it to 50/50.
import React, { useCallback, useState } from "react";

export type SplitDirection = "vertical" | "horizontal";

const MIN_PCT = 15;
const MAX_PCT = 85;
const storageKey = (dir: SplitDirection) => `hostdeck.splitRatio.${dir}`;

export function clampPct(pct: number): number {
  if (!Number.isFinite(pct)) return 50;
  return Math.min(MAX_PCT, Math.max(MIN_PCT, pct));
}

function readPct(dir: SplitDirection): number {
  try {
    const raw = window.localStorage.getItem(storageKey(dir));
    return raw === null ? 50 : clampPct(Number(raw));
  } catch {
    return 50;
  }
}

/** Size, in percent, of the first pane for each split direction. */
export function useSplitRatio() {
  const [ratios, setRatios] = useState<Record<SplitDirection, number>>(() => ({
    vertical: readPct("vertical"),
    horizontal: readPct("horizontal"),
  }));

  const setRatio = useCallback((dir: SplitDirection, pct: number, persist: boolean) => {
    const value = clampPct(pct);
    setRatios((prev) => (prev[dir] === value ? prev : { ...prev, [dir]: value }));
    if (persist) {
      try {
        window.localStorage.setItem(storageKey(dir), String(Math.round(value * 10) / 10));
      } catch {
        // storage unavailable: ratio just won't persist
      }
    }
  }, []);

  return { ratios, setRatio };
}

/** CSS grid template for the pane container: first pane gets `pct`, second the rest. */
export function splitTemplate(dir: SplitDirection, pct: number): React.CSSProperties {
  const tracks = `minmax(0, ${pct}fr) minmax(0, ${100 - pct}fr)`;
  return dir === "vertical" ? { gridTemplateColumns: tracks } : { gridTemplateRows: tracks };
}

interface Props {
  direction: SplitDirection;
  pct: number;
  onChange: (pct: number, persist: boolean) => void;
  title?: string;
}

/** Absolutely positioned inside the (relative) pane container, centred on the split line. */
export const SplitResizer: React.FC<Props> = ({ direction, pct, onChange, title }) => {
  const [dragging, setDragging] = useState(false);
  const vertical = direction === "vertical";

  const pctFromEvent = (e: React.PointerEvent<HTMLDivElement>): number | null => {
    const box = e.currentTarget.parentElement?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return null;
    return vertical
      ? ((e.clientX - box.left) / box.width) * 100
      : ((e.clientY - box.top) / box.height) * 100;
  };

  return (
    <div
      role="separator"
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(pct)}
      aria-valuemin={MIN_PCT}
      aria-valuemax={MAX_PCT}
      title={title}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (!dragging) return;
        const next = pctFromEvent(e);
        if (next !== null) onChange(next, false);
      }}
      onPointerUp={(e) => {
        if (!dragging) return;
        setDragging(false);
        const next = pctFromEvent(e);
        onChange(next ?? pct, true);
      }}
      onPointerCancel={() => setDragging(false)}
      onDoubleClick={() => onChange(50, true)}
      style={vertical ? { left: `${pct}%` } : { top: `${pct}%` }}
      className={`group absolute z-20 touch-none select-none ${
        vertical
          ? "top-0 bottom-0 w-2 -translate-x-1/2 cursor-col-resize"
          : "left-0 right-0 h-2 -translate-y-1/2 cursor-row-resize"
      }`}
    >
      <div
        className={`absolute transition-colors ${
          vertical ? "inset-y-0 left-1/2 w-0.5 -translate-x-1/2" : "inset-x-0 top-1/2 h-0.5 -translate-y-1/2"
        } ${dragging ? "bg-primary" : "bg-transparent group-hover:bg-primary/60"}`}
      />
    </div>
  );
};
