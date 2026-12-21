import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// Compile with the project's TypeScript dependency so tests also run on Node 20.
const source = readFileSync(new URL("../src/lib/metricsPolling.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { startMetricsPolling } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

function timers(t) {
  const pending = new Map();
  let id = 0;
  t.mock.method(globalThis, "setTimeout", (callback, delay) => {
    pending.set(++id, { callback, delay });
    return id;
  });
  t.mock.method(globalThis, "clearTimeout", (timer) => pending.delete(timer));
  return {
    pending,
    run() {
      assert.equal(pending.size, 1);
      const [timer, { callback, delay }] = pending.entries().next().value;
      pending.delete(timer);
      callback();
      return delay;
    },
  };
}

const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

test("fetches immediately, primes CPU sampling, then follows the configured interval", async (t) => {
  const clock = timers(t);
  let requests = 0;
  let interval = 5000;
  const values = [];
  const stop = startMetricsPolling(async () => ++requests, (value) => values.push(value), () => interval);
  assert.equal(requests, 1);
  await flush();
  assert.deepEqual(values, [1]);
  assert.equal(clock.run(), 1000);
  await flush();
  assert.deepEqual(values, [1, 2]);
  interval = 8000;
  assert.equal(clock.run(), 5000);
  await flush();
  assert.equal(clock.pending.values().next().value.delay, 8000);
  stop();
  assert.equal(clock.pending.size, 0);
});

test("waits for the current request and ignores its result after stopping", async (t) => {
  const clock = timers(t);
  let resolve;
  let requests = 0;
  const values = [];
  const stop = startMetricsPolling(() => {
    requests++;
    return new Promise((done) => { resolve = done; });
  }, (value) => values.push(value), () => 5000);
  assert.equal(requests, 1);
  assert.equal(clock.pending.size, 0);
  stop();
  resolve({ cpu: 25 });
  await flush();
  assert.deepEqual(values, []);
  assert.equal(clock.pending.size, 0);
});

test("retries a failed request without publishing fake metrics", async (t) => {
  const clock = timers(t);
  let requests = 0;
  const values = [];
  const stop = startMetricsPolling(async () => {
    if (++requests === 1) throw new Error("Temporary SSH failure");
    return { cpu: 12 };
  }, (value) => values.push(value), () => 5000);
  await flush();
  assert.deepEqual(values, []);
  assert.equal(clock.run(), 5000);
  await flush();
  assert.deepEqual(values, [{ cpu: 12 }]);
  assert.equal(clock.pending.values().next().value.delay, 1000);
  stop();
});
