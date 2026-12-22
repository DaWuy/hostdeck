// my-edition: keeps passwords out of the saved command history, which is plain text on disk.

interface ScreenTerminal {
  readonly buffer: {
    readonly active: { readonly type: "normal" | "alternate" };
    readonly normal: {
      getLine(y: number): { isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined;
    };
  };
  registerMarker(cursorYOffset?: number): { readonly line: number; dispose(): void } | undefined;
}

/** The echo travels to the server and back, so a fast typist's Enter can be ahead of it. */
const RECHECK_AFTER_MS = [250, 750];

const SECRET_PATTERNS = [
  // password=…, API_KEY: …, --token …, export DB_PASS=…
  /(pass(word|wd|phrase)?|pwd|secret|token|key|credentials?)["']?\s*[=:]\s*\S/i,
  /--?(pass(word|wd|phrase)?|pwd|secret|token|api-?key|auth)(=|\s+)\S/i,
  /\b(bearer|basic)\s+[\w.+/=-]{8,}/i,
  /:\/\/[^\s/:@]*:[^\s/@]+@/, // scheme://user:password@host
  /\b(mysql|mysqldump|mysqladmin|mariadb|mariadb-dump)\b.*\s-p\S/i,
  /\b(sshpass|chpasswd|htpasswd)\b/i,
  /\bredis-cli\b.*\s-a\s*\S/i,
  /\blogin\b.*\s-p\s*\S/i, // docker login -p …
  /\b(curl|wget)\b.*\s(-u|--user)[=\s]*\S+:\S/i,
  /\b(ghp_|gho_|github_pat_|glpat-|sk-|xox[a-z]-|AKIA|eyJ)[\w-]{8,}/, // well-known token formats
];

export function looksSecret(command: string): boolean {
  return SECRET_PATTERNS.some((re) => re.test(command));
}

/** The full text of the line at `row`, joined back together if the terminal wrapped it. */
function logicalLine(term: ScreenTerminal, row: number): string {
  const buffer = term.buffer.normal;
  let y = row;
  while (y > 0 && buffer.getLine(y)?.isWrapped) y--;
  let text = buffer.getLine(y)?.translateToString() ?? "";
  for (y++; buffer.getLine(y)?.isWrapped; y++) text += buffer.getLine(y)?.translateToString() ?? "";
  return text.trimEnd();
}

/**
 * Calls `onEchoed` only if the typed command is visible on the line where Enter was pressed.
 * A password prompt shows nothing, so what is typed there is never reported. Full-screen
 * programs (vim, nano, less…) are skipped: text typed there is not a command.
 */
export function whenEchoed(term: ScreenTerminal, command: string, onEchoed: () => void): void {
  if (term.buffer.active.type === "alternate") return;
  const marker = term.registerMarker(0);
  if (!marker) return;
  const check = (attempt: number) => {
    // The line is -1 once it scrolled out of the buffer or the terminal was closed.
    if (marker.line >= 0 && logicalLine(term, marker.line).endsWith(command)) {
      marker.dispose();
      onEchoed();
    } else if (marker.line >= 0 && attempt < RECHECK_AFTER_MS.length) {
      setTimeout(() => check(attempt + 1), RECHECK_AFTER_MS[attempt]);
    } else {
      marker.dispose();
    }
  };
  check(0);
}
