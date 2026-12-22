// my-edition: Ctrl+C copies when text is selected, and only interrupts when nothing is.

interface CopyableTerminal {
  getSelection(): string;
  clearSelection(): void;
}

interface CopyKeyOptions {
  writeText: (text: string) => Promise<void>;
  onError: (err: unknown) => void;
  now?: () => number;
}

const KEY_C = 67; // xterm itself derives ^C from keyCode 67
const DOUBLE_PRESS_MS = 500;

/**
 * Handler for xterm's `attachCustomKeyEventHandler`; returning false keeps the key away
 * from the shell. Copying clears the selection, so the next Ctrl+C interrupts as usual.
 * Holding the keys down or a quick double press right after a copy is swallowed, so it
 * cannot stop the running program by accident.
 */
export function createCopyKeyHandler(
  term: CopyableTerminal,
  { writeText, onError, now = Date.now }: CopyKeyOptions
): (ev: KeyboardEvent) => boolean {
  let copiedAt = -Infinity;
  let heldSinceCopy = false;

  return (ev) => {
    if (ev.keyCode !== KEY_C || !ev.ctrlKey || ev.altKey || ev.metaKey) return true;
    if (ev.type !== "keydown") return true;

    if (!ev.repeat) heldSinceCopy = false;
    if (heldSinceCopy || now() - copiedAt < DOUBLE_PRESS_MS) {
      ev.preventDefault();
      return false;
    }

    const text = term.getSelection();
    if (!text) return true;

    ev.preventDefault();
    copiedAt = now();
    heldSinceCopy = true;
    writeText(text).then(() => term.clearSelection(), onError);
    return false;
  };
}
