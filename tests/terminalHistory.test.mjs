import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const { outputText } = ts.transpileModule(
  readFileSync(new URL("../src/lib/terminalHistory.ts", import.meta.url), "utf8"),
  {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }
);
const mod = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);
const {
  TerminalInputTracker,
  appendTerminalHistory,
  formatTerminalPaste,
  isRecordableCommand,
} = mod;

test("tracks typed commands with backspace and ignores aborted lines", () => {
  const tracker = new TerminalInputTracker();
  assert.deepEqual(tracker.feed("dockre\x7f\x7fer ps\r"), ["docker ps"]);
  // Aborted with Ctrl+C
  assert.deepEqual(tracker.feed("rm -rf /tmp/foo\x03\r"), []);
  // Arrow Up recalled remote history -> don't record corrupted fragment
  assert.deepEqual(tracker.feed("\x1b[A\r"), []);
  // Next normal command still works
  assert.deepEqual(tracker.feed("uptime\r"), ["uptime"]);
});

test("skips secrets and trivial confirmations", () => {
  assert.equal(isRecordableCommand("y"), false);
  assert.equal(isRecordableCommand("PGPASSWORD=secret psql -U app"), false);
  assert.equal(isRecordableCommand("mysql --password=abc app"), false);
  assert.equal(isRecordableCommand("systemctl status nginx"), true);
});

test("deduplicates history per server and moves reused commands to top", () => {
  let list = [];
  list = appendTerminalHistory(list, "docker ps", "s1", "prod", 100);
  list = appendTerminalHistory(list, "uptime", "s1", "prod", 200);
  list = appendTerminalHistory(list, "docker ps", "s1", "prod", 300);
  assert.equal(list.length, 2);
  assert.equal(list[0].command, "docker ps");
  assert.equal(list[0].count, 2);
  assert.equal(list[1].command, "uptime");
});

test("normalizes newlines and wraps bracketed paste when enabled", () => {
  assert.equal(formatTerminalPaste("echo 1\r\necho 2", false), "echo 1\recho 2");
  assert.equal(
    formatTerminalPaste("echo 1\necho 2", true),
    "\x1b[200~echo 1\recho 2\x1b[201~"
  );
});
