export interface TerminalHistoryEntry {
  id: string;
  command: string;
  serverId: string;
  serverName: string;
  lastUsedAt: number;
  count: number;
}

const STORAGE_KEY = "hostdeck_term_history_v1";
const MAX_HISTORY_ENTRIES = 200;

/**
 * Tracks a single terminal session's typed/pasted input and emits completed commands on Enter.
 * Strips ANSI escape sequences (e.g. arrow keys) and discards aborted lines (Ctrl+C / Ctrl+U).
 */
export class TerminalInputTracker {
  private buffer = "";
  private inEsc = false;
  private escBuf = "";
  private dirtyFromHistoryNav = false;

  feed(data: string): string[] {
    const completed: string[] = [];
    for (let i = 0; i < data.length; i++) {
      const ch = data[i];
      if (this.inEsc) {
        this.escBuf += ch;
        if (this.escBuf.startsWith("[")) {
          if (this.escBuf.length > 1 && ch >= "@" && ch <= "~") {
            const seq = this.escBuf;
            this.inEsc = false;
            this.escBuf = "";
            // Arrow Up/Down recalls remote shell history we cannot see in the local buffer
            if (seq === "[A" || seq === "[B") {
              this.dirtyFromHistoryNav = true;
              this.buffer = "";
            }
          } else if (this.escBuf.length > 16) {
            this.inEsc = false;
            this.escBuf = "";
          }
        } else if (this.escBuf.startsWith("O")) {
          if (this.escBuf.length >= 2) {
            if (this.escBuf === "OA" || this.escBuf === "OB") {
              this.dirtyFromHistoryNav = true;
              this.buffer = "";
            }
            this.inEsc = false;
            this.escBuf = "";
          }
        } else {
          this.inEsc = false;
          this.escBuf = "";
        }
        continue;
      }

      if (ch === "\x1b") {
        this.inEsc = true;
        this.escBuf = "";
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && data[i + 1] === "\n") i++;
        const candidate = this.buffer.trim();
        this.buffer = "";
        const wasDirty = this.dirtyFromHistoryNav;
        this.dirtyFromHistoryNav = false;
        if (!wasDirty && isRecordableCommand(candidate)) {
          completed.push(candidate);
        }
        continue;
      }
      if (ch === "\x7f" || ch === "\x08") {
        this.buffer = this.buffer.slice(0, -1);
        continue;
      }
      // Ctrl+C, Ctrl+U, Ctrl+D, Ctrl+R abort or alter remote line buffer
      if (ch === "\x03" || ch === "\x15" || ch === "\x04" || ch === "\x12") {
        this.buffer = "";
        this.dirtyFromHistoryNav = ch === "\x12";
        continue;
      }
      // Tab completion may expand the command on the remote shell
      if (ch === "\t") {
        this.dirtyFromHistoryNav = true;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code >= 0x20) {
        if (this.buffer.length < 2000) {
          this.buffer += ch;
        }
      }
    }
    return completed;
  }

  reset(): void {
    this.buffer = "";
    this.inEsc = false;
    this.escBuf = "";
    this.dirtyFromHistoryNav = false;
  }
}

/** Filters out trivial 1-char confirmations, whitespace-only lines, and obvious inline secrets. */
export function isRecordableCommand(cmd: string): boolean {
  const trimmed = cmd.trim();
  if (trimmed.length < 2) return false;
  if (trimmed.startsWith(" ")) return false;
  // Skip bare yes/no confirmations
  if (/^(y|n|yes|no|exit|logout)$/i.test(trimmed)) return false;
  // Skip lines containing obvious inline password exports/flags
  if (/(?:PGPASSWORD|MYSQL_PWD|PASS(?:WORD)?)\s*=\s*\S+/i.test(trimmed)) return false;
  if (/--password(?:=|\s+)\S+/i.test(trimmed)) return false;
  return true;
}

export function loadTerminalHistory(): TerminalHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is TerminalHistoryEntry =>
          x &&
          typeof x.command === "string" &&
          x.command.trim().length > 0 &&
          typeof x.serverId === "string"
      )
      .slice(0, MAX_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

export function saveTerminalHistory(entries: TerminalHistoryEntry[]): void {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(entries.slice(0, MAX_HISTORY_ENTRIES))
    );
  } catch {
    // ignore storage quota errors
  }
}

export function appendTerminalHistory(
  entries: TerminalHistoryEntry[],
  command: string,
  serverId: string,
  serverName: string,
  now = Date.now()
): TerminalHistoryEntry[] {
  const clean = command.trim();
  if (!isRecordableCommand(clean)) return entries;

  const existing = entries.find(
    (e) => e.command === clean && e.serverId === serverId
  );
  const rest = entries.filter(
    (e) => !(e.command === clean && e.serverId === serverId)
  );
  const updated: TerminalHistoryEntry = existing
    ? {
        ...existing,
        serverName: serverName || existing.serverName,
        lastUsedAt: now,
        count: existing.count + 1,
      }
    : {
        id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
        command: clean,
        serverId,
        serverName,
        lastUsedAt: now,
        count: 1,
      };
  return [updated, ...rest].slice(0, MAX_HISTORY_ENTRIES);
}

/** Formats clipboard text for pasting into an xterm PTY, respecting bracketed paste mode. */
export function formatTerminalPaste(raw: string, bracketedPasteMode: boolean): string {
  const normalized = raw.replace(/\r\n/g, "\r").replace(/\n/g, "\r");
  if (!normalized) return "";
  if (bracketedPasteMode) {
    return `\x1b[200~${normalized}\x1b[201~`;
  }
  return normalized;
}
