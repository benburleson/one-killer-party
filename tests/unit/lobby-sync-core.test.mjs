import test from "node:test";
import assert from "node:assert/strict";
import { LobbySyncLoop } from "../../src/app/lobby-sync-core.ts";
import { startAwaitingCanonical } from "../../src/app/host/start-retry.ts";

const CONTEXT = "a".repeat(64);

function harness() {
  const requests = [];
  const timers = new Map();
  let nextTimer = 1;
  const events = { snapshots: [], unauthorized: 0, invalidations: [], reconnecting: [] };
  const env = {
    fetch(url, init) {
      let resolve;
      const promise = new Promise((done) => { resolve = done; });
      requests.push({ url, signal: init.signal, respond: (body, status = 200) => resolve(new Response(JSON.stringify(body), { status })) });
      return promise;
    },
    visible: () => true,
    online: () => true,
    setTimeout(callback, ms) { const id = nextTimer++; timers.set(id, { callback, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  const loop = new LobbySyncLoop("/sync", env, () => ({
    onSnapshot: (data) => events.snapshots.push(data),
    onUnauthorized: () => { events.unauthorized++; },
    onUnavailable: () => {},
    invalidate: (reset) => events.invalidations.push(!!reset),
    reconnecting: (value) => events.reconnecting.push(value),
  }));
  // Fire the pending poll timer (not the per-request abort timeout).
  const firePoll = () => {
    for (const [id, timer] of timers) {
      if (timer.ms !== 10000) { timers.delete(id); timer.callback(); return timer.ms; }
    }
    return null;
  };
  const settle = () => new Promise((done) => setImmediate(done));
  return { loop, requests, events, firePoll, settle };
}

test("overlapping triggers coalesce into the in-flight sync plus one follow-up", async () => {
  const { loop, requests, events, firePoll, settle } = harness();
  loop.reconcile();
  assert.equal(requests.length, 1);
  for (let i = 0; i < 5; i++) loop.reconcile();   // refresh clicks, focus, online
  assert.equal(requests.length, 1, "no new request while one is in flight");
  assert.equal(requests[0].signal.aborted, false, "triggers never cancel the in-flight sync");
  requests[0].respond({ context: CONTEXT, n: 1 });   // a slow response still completes
  await settle();
  assert.deepEqual(events.snapshots.map((s) => s.n), [1]);
  assert.equal(firePoll(), 0, "one immediate follow-up for the coalesced triggers");
  assert.equal(requests.length, 2);
  requests[1].respond({ context: CONTEXT, n: 2 });
  await settle();
  assert.equal(firePoll(), 5000, "then the ordinary interval, not another follow-up");
  assert.deepEqual(events.snapshots.map((s) => s.n), [1, 2]);
});

test("a trigger after the in-flight sync completes starts a new one directly", async () => {
  const { loop, requests, events, settle } = harness();
  loop.reconcile();
  requests[0].respond({ context: CONTEXT, n: 1 });
  await settle();
  loop.reconcile();
  assert.equal(requests.length, 2);
  assert.equal(events.snapshots.length, 1);
});

test("lifecycle restore still cancels and discards the in-flight response", async () => {
  const { loop, requests, events, settle } = harness();
  loop.reconcile();
  loop.restore();   // pageshow / popstate
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(requests.length, 2);
  requests[0].respond({ context: CONTEXT, n: "stale" });
  requests[1].respond({ context: CONTEXT, n: "fresh" });
  await settle();
  assert.deepEqual(events.snapshots.map((s) => s.n), ["fresh"]);
});

test("resync discards a poll in flight during an uncertain start, so only a later read counts", async () => {
  const { loop, requests, events, settle } = harness();
  let reconciled = 0;
  const count = () => { reconciled = events.snapshots.length; };
  loop.reconcile();                        // lobby poll starts while the start request is pending
  // The start action returns an unknown outcome: record the count, then resync.
  const checkedAt = reconciled;
  loop.resync();
  assert.equal(requests[0].signal.aborted, true);
  requests[0].respond({ context: CONTEXT, status: "LOBBY" });   // read before the outcome: discarded
  await settle(); count();
  assert.equal(startAwaitingCanonical("unknown", checkedAt, reconciled), true, "no retry from a pre-outcome read");
  requests[1].respond({ context: CONTEXT, status: "LOBBY" });
  await settle(); count();
  assert.equal(startAwaitingCanonical("unknown", checkedAt, reconciled), false, "a read started after the outcome allows a deliberate retry");
});

test("start retry gating fails closed only for an uncertain outcome", () => {
  assert.equal(startAwaitingCanonical("unknown", 3, 3), true);
  assert.equal(startAwaitingCanonical("unknown", 3, 4), false);
  assert.equal(startAwaitingCanonical("unknown", null, 9), true);
  for (const outcome of [undefined, "active", "conflict", "not_ready", "unavailable", "disabled"]) {
    assert.equal(startAwaitingCanonical(outcome, 3, 3), false, String(outcome));
  }
});

test("unauthorized sync resets all shown state, stops the loop and is reported once", async () => {
  const { loop, requests, events, firePoll, settle } = harness();
  loop.reconcile();
  requests[0].respond({}, 401);
  await settle();
  assert.equal(events.unauthorized, 1);
  assert.deepEqual(events.invalidations, [true], "a terminal denial is a full reset, not a suspension");
  assert.equal(firePoll(), null);
  loop.reconcile();
  assert.equal(requests.length, 1);
});

test("a 403 sync is a terminal full reset too; a transient failure only suspends", async () => {
  const denied = harness();
  denied.loop.reconcile();
  denied.requests[0].respond({}, 403);
  await denied.settle();
  assert.deepEqual(denied.events.invalidations, [true]);
  assert.equal(denied.events.unauthorized, 1);
  const transient = harness();
  transient.loop.reconcile();
  transient.requests[0].respond({}, 503);
  await transient.settle();
  assert.deepEqual(transient.events.invalidations, [false], "last-known public state may stay, marked stale");
  assert.equal(transient.events.unauthorized, 0);
});
