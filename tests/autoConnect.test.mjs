import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { build } from "esbuild";

const { outputText } = ts.transpileModule(readFileSync(new URL("../src/lib/autoConnect.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { connectServerBatch } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("../src/stores/appStore.ts", import.meta.url))],
  bundle: true, platform: "node", format: "esm", write: false,
  plugins: [{ name: "mock-tauri-api", setup(builder) {
    builder.onResolve({ filter: /^\.\.\/lib\/api$/ }, () => ({ path: "mock-api", namespace: "test" }));
    builder.onLoad({ filter: /.*/, namespace: "test" }, () => ({ contents: "export const api = globalThis.__hostdeckTestApi;" }));
  } }],
});
let instance = 0;

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const success = { ok: true, hostKeyStatus: "trusted", latencyMs: 5, fingerprint: "SHA256:test", osInfo: "Linux" };
const server = (id, connected = false) => ({ id, name: id, connected });

async function loadStore(t, enabled, servers, connect) {
  t.mock.method(globalThis, "setTimeout", () => 0);
  const settings = { autoConnectOnUnlock: enabled };
  globalThis.__hostdeckTestApi = {
    vaultUnlock: async () => ({ initialized: true, unlocked: true }),
    vaultLock: async () => ({ initialized: true, unlocked: false }),
    settingsGet: async () => settings,
    listServers: async () => servers,
    listSshKeys: async () => [], listSnippets: async () => [],
    demoVpsStatus: async () => ({ running: false }), connectServer: connect,
  };
  const { useAppStore } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}#${instance++}`);
  delete globalThis.__hostdeckTestApi;
  return useAppStore;
}

async function idle(store) {
  if (!store.getState().autoConnecting) return;
  await new Promise((resolve) => {
    const unsubscribe = store.subscribe((state) => {
      if (!state.autoConnecting) { unsubscribe(); resolve(); }
    });
  });
}

test("batch connects at most three servers concurrently, skipping connected and duplicate IDs", async () => {
  const waiting = [];
  const calls = [];
  const finished = [];
  const run = connectServerBatch([server("online", true), server("a"), server("a"), server("b"), server("c"), server("d")], {
    signal: new AbortController().signal, shouldConnect: () => true,
    connect: (id) => { calls.push(id); const pending = deferred(); waiting.push(pending); return pending.promise; },
    onResult: () => {}, onError: () => assert.fail("unexpected error"), onFinish: (item) => finished.push(item.id),
  });
  assert.deepEqual(calls, ["a", "b", "c"]);
  waiting[0].resolve(success);
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(calls, ["a", "b", "c", "d"]);
  for (const pending of waiting) pending.resolve(success);
  await run;
  assert.equal(finished.length, 4);
});

test("disabled preference does not connect on unlock", async (t) => {
  let calls = 0;
  const store = await loadStore(t, false, [server("a")], async () => { calls++; return success; });
  await store.getState().unlockVault("test-password");
  assert.equal(calls, 0);
  assert.equal(store.getState().autoConnecting, false);
});

test("unlock loads preferences then auto-connects only offline servers without trusting host keys", async (t) => {
  const calls = [];
  const store = await loadStore(t, true, [server("a"), server("online", true), server("b")], async (...args) => { calls.push(args); return success; });
  await store.getState().unlockVault("test-password");
  await idle(store);
  assert.deepEqual(calls, [["a", false], ["b", false]]);
  assert.ok(store.getState().servers.every((item) => item.connected));
  assert.deepEqual(store.getState().connectingServerIds, []);
});

test("unknown and changed host keys are queued separately for user approval", async (t) => {
  const store = await loadStore(t, true, [server("new"), server("changed")], async (id) => ({ ...success, ok: false, hostKeyStatus: id === "new" ? "unknown" : "mismatch" }));
  await store.getState().unlockVault("test-password");
  await idle(store);
  assert.equal(store.getState().hostKeyPrompt.serverId, "new");
  assert.equal(store.getState().hostKeyQueue.length, 1);
  store.getState().setHostKeyPrompt(null);
  assert.equal(store.getState().hostKeyPrompt.serverId, "changed");
  store.getState().setHostKeyPrompt(null);
  assert.equal(store.getState().hostKeyPrompt, null);
  assert.ok(store.getState().servers.every((item) => !item.connected));
});

test("one failed server does not prevent the others from connecting", async (t) => {
  const store = await loadStore(t, true, [server("failed"), server("healthy")], async (id) => {
    if (id === "failed") throw new Error("SSH unavailable");
    return success;
  });
  await store.getState().unlockVault("test-password");
  await idle(store);
  assert.equal(store.getState().servers.find((item) => item.id === "failed").connected, false);
  assert.equal(store.getState().servers.find((item) => item.id === "healthy").connected, true);
});

test("locking cancels queued work and prevents late results or prompts from reappearing", async (t) => {
  const pending = [];
  const calls = [];
  const store = await loadStore(t, true, [server("a"), server("b"), server("c"), server("queued")], async (id) => {
    calls.push(id); const request = deferred(); pending.push(request); return request.promise;
  });
  await store.getState().unlockVault("test-password");
  const running = store.getState().autoConnecting;
  assert.equal(running, true);
  await store.getState().autoConnectSavedServers();
  assert.equal(calls.length, 3);
  await store.getState().lockVault();
  for (const request of pending) request.resolve({ ...success, ok: false, hostKeyStatus: "unknown" });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(calls.length, 3);
  assert.equal(store.getState().vault.unlocked, false);
  assert.equal(store.getState().autoConnecting, false);
  assert.equal(store.getState().hostKeyPrompt, null);
  assert.deepEqual(store.getState().hostKeyQueue, []);
  assert.deepEqual(store.getState().connectingServerIds, []);
});
