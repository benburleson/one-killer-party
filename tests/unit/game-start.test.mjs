import assert from "node:assert/strict";
import { test } from "node:test";
import { startGame, startGateEnabled } from "../../src/lib/game/start-core.ts";
import { syntheticMysteryPackage, SYNTHETIC_SENTINELS } from "./fixtures/synthetic-mystery-package.mjs";

const party = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const host = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const session = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const other = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const timestamp = "2026-11-29T01:00:00+00:00";
const roles = Array.from({ length: 8 }, (_, i) => `role-${i + 1}`);
const pin = { mysteryId: "synthetic-mystery", version: "1.0.0-test.1", schemaVersion: 1, digestSha256: "a".repeat(64) };
const identity = () => ({ principalId: host, sessionId: session });
const row = () => ({
  party_id: party, status: "LOBBY", party_version: 12, phase_started_at: null,
  mystery_id: pin.mysteryId, mystery_version: pin.version, schema_version: pin.schemaVersion,
  digest_sha256: pin.digestSha256, character_ids: [...roles],
});
const ready = () => {
  const definition = syntheticMysteryPackage();
  definition.objectives = roles.map((characterId, index) => ({
    id: `objective-${index + 1}`, characterId, releasePhase: "ACT_1", description: `Placeholder ${index + 1}`,
  }));
  return definition;
};
const dependencies = (overrides = {}) => ({
  gate: () => true,
  identity: async () => identity(),
  snapshot: async () => [row()],
  load: async () => ({ ok: true, definition: ready() }),
  start: async () => [{ outcome: "started", party_version: 13, phase_started_at: timestamp }],
  ...overrides,
});
const call = (deps) => startGame(party, 12, true, deps);

test("start uses verified identity, immutable pin and exact registered refs", async () => {
  const calls = [];
  const result = await startGame(party.toUpperCase(), 12, true, dependencies({
    identity: async () => { calls.push("identity"); return identity(); },
    snapshot: async (...args) => { calls.push(["snapshot", ...args]); return [row()]; },
    load: async (actual) => { calls.push(["load", actual]); return { ok: true, definition: ready() }; },
    start: async (args) => {
      calls.push(["start", args]);
      return [{ outcome: "started", party_version: 13, phase_started_at: timestamp, secret: "ignored" }];
    },
  }));
  assert.deepEqual(result, { kind: "started", version: 13, phaseStartedAt: timestamp });
  assert.deepEqual(calls, [
    "identity", ["snapshot", party, host], ["load", pin], "identity",
    ["start", { p_host: host, p_party_id: party, p_expected_version: 12, p_mystery_id: pin.mysteryId,
      p_mystery_version: pin.version, p_schema_version: pin.schemaVersion,
      p_digest_sha256: pin.digestSha256, p_character_ids: roles }],
  ]);
  for (const sentinel of Object.values(SYNTHETIC_SENTINELS)) assert.ok(!JSON.stringify(result).includes(sentinel));
});

test("invalid inputs and snapshots cannot reach private load or mutation", async () => {
  let loads = 0, starts = 0;
  const guard = { load: async () => { loads++; throw Error("secret"); }, start: async () => { starts++; } };
  for (const [id, version, confirmation] of [
    ["bad", 12, true], [party, -1, true], [party, 1.5, true], [party, 2147483648, true],
    [party, "12", true], [party, 12, false], [party, 12, "true"],
  ]) assert.deepEqual(await startGame(id, version, confirmation, dependencies(guard)), { kind: "unavailable" });
  for (const value of [
    [], [row(), row()], null, [null], [{ ...row(), party_id: other }],
    [{ ...row(), status: "ACT_2" }], [{ ...row(), party_version: -1 }],
    [{ ...row(), phase_started_at: timestamp }], [{ ...row(), schema_version: null }],
    [{ ...row(), digest_sha256: null }], [{ ...row(), character_ids: [] }],
    [{ ...row(), character_ids: [...roles.slice(0, 7), roles[0]] }],
    [{ ...row(), character_ids: [...roles.slice(0, 7), "Bad id"] }],
    [{ ...row(), status: "ACT_1", phase_started_at: null }],
  ]) assert.deepEqual(await call(dependencies({ ...guard, snapshot: async () => value })), { kind: "unavailable" });
  for (const value of [null, { principalId: host, sessionId: "bad" }, { principalId: "bad", sessionId: session }]) {
    assert.deepEqual(await call(dependencies({ ...guard, identity: async () => value })), { kind: "unavailable" });
  }
  assert.equal(loads, 0);
  assert.equal(starts, 0);
});

test("start requires verified Act I package readiness and exact roster", async () => {
  const cases = [
    (p) => { p.publicEvents = p.publicEvents.filter((e) => e.releasePhase !== "ACT_1"); },
    (p) => { p.objectives = p.objectives.filter((o) => o.characterId !== "role-8"); },
    (p) => { p.objectives[0].releasePhase = "ACT_2"; },
    (p) => { p.startingDossiers.pop(); },
    (p) => { p.murdererBriefing = null; },
    (p) => { p.supportedPlayerCounts = [7]; },
    (p) => { p.characters.pop(); },
    (p) => { p.mysteryId = "different"; },
    (p) => { p.version = "different"; },
    (p) => { p.schemaVersion = 2; },
  ];
  let starts = 0;
  for (const modify of cases) {
    const definition = ready();
    modify(definition);
    const result = await call(dependencies({
      load: async () => ({ ok: true, definition }),
      start: async () => { starts++; },
    }));
    assert.deepEqual(result, { kind: "unavailable" });
  }
  assert.deepEqual(await call(dependencies({
    snapshot: async () => [{ ...row(), character_ids: [...roles.slice(0, 7), "other-role"] }],
    start: async () => { starts++; },
  })), { kind: "unavailable" });
  assert.deepEqual(await call(dependencies({
    load: async () => ({ ok: false, code: "CONTENT_UNAVAILABLE" }),
    start: async () => { starts++; },
  })), { kind: "unavailable" });
  assert.equal(starts, 0);
  const noItems = ready();
  noItems.items = noItems.items.filter((item) => item.releasePhase !== "ACT_1");
  assert.equal((await call(dependencies({ load: async () => ({ ok: true, definition: noItems }) }))).kind, "started");
});

test("rechecks both host and session after asynchronous load before mutation", async () => {
  for (const next of [null, { principalId: other, sessionId: session }, { principalId: host, sessionId: other }]) {
    let release, loaded;
    const wait = new Promise((resolve) => { release = resolve; });
    const loading = new Promise((resolve) => { loaded = resolve; });
    let identities = 0, starts = 0;
    const pending = call(dependencies({
      identity: async () => ++identities === 1 ? identity() : next,
      load: async () => { loaded(); await wait; return { ok: true, definition: ready() }; },
      start: async () => { starts++; },
    }));
    await loading;
    release();
    assert.deepEqual(await pending, { kind: "unavailable" });
    assert.equal(starts, 0);
  }
});

test("already-started reconciliation bypasses Storage and rechecks session", async () => {
  const args = [];
  const snapshot = async () => [{ ...row(), status: "ACT_1", phase_started_at: timestamp,
    mystery_id: null, mystery_version: null, schema_version: null, digest_sha256: null, character_ids: [] }];
  const dep = dependencies({
    snapshot, load: async () => { throw Error("Storage unavailable"); },
    start: async (value) => { args.push(value); return [{ outcome: "already_started", party_version: 13, phase_started_at: timestamp }]; },
  });
  assert.deepEqual(await call(dep), { kind: "already_started", version: 13, phaseStartedAt: timestamp });
  assert.equal(args[0].p_mystery_id, null);
  assert.equal(args[0].p_character_ids, null);
  let identities = 0, starts = 0;
  assert.deepEqual(await call(dependencies({
    snapshot, identity: async () => ++identities === 1 ? identity() : { principalId: host, sessionId: other },
    start: async () => { starts++; },
  })), { kind: "unavailable" });
  assert.equal(starts, 0);
});

test("already-started retry rejects missing or invalid expected versions before any RPC", async () => {
  let identities = 0, snapshots = 0, starts = 0;
  const dep = dependencies({
    identity: async () => { identities++; return identity(); },
    snapshot: async () => { snapshots++; return [{ ...row(), status: "ACT_1", phase_started_at: timestamp }]; },
    start: async () => { starts++; },
  });
  for (const version of [null, undefined, -1, 0.5, 2147483648, "12", NaN]) {
    assert.deepEqual(await startGame(party, version, true, dep), { kind: "unavailable" });
  }
  assert.equal(identities, 0);
  assert.equal(snapshots, 0);
  assert.equal(starts, 0);
});

test("only known well-formed outcomes are returned; uncertain command result is unknown", async () => {
  for (const outcome of ["conflict", "not_ready"]) {
    assert.deepEqual(await call(dependencies({
      start: async () => [{ outcome, party_version: 14, phase_started_at: null }],
    })), { kind: outcome });
  }
  assert.deepEqual(await call(dependencies({
    start: async () => [{ outcome: "unavailable", party_version: null, phase_started_at: null }],
  })), { kind: "unavailable" });
  for (const raw of [
    null, [], [{ outcome: "started", party_version: 14, phase_started_at: timestamp }],
    [{ outcome: "started", party_version: 13, phase_started_at: null }],
    [{ outcome: "already_started", party_version: 13, phase_started_at: "invalid" }],
    [{ outcome: "conflict", party_version: null, phase_started_at: null }],
    [{ outcome: "unavailable", party_version: 1, phase_started_at: null }],
    [{ outcome: "unexpected", party_version: 13, phase_started_at: timestamp }],
  ]) assert.deepEqual(await call(dependencies({ start: async () => raw })), { kind: "unknown" });
  assert.deepEqual(await call(dependencies({ start: async () => { throw Error("private"); } })), { kind: "unknown" });
  for (const key of ["identity", "snapshot", "load"]) {
    assert.deepEqual(await call(dependencies({ [key]: async () => { throw Error("private"); } })), { kind: "unavailable" });
  }
});

test("lost response followed by reconciliation needs no package availability", async () => {
  let committed = false, loads = 0;
  const dep = dependencies({
    snapshot: async () => [{ ...row(), ...(committed ? { status: "ACT_1", phase_started_at: timestamp, party_version: 13 } : {}) }],
    load: async () => { loads++; return { ok: true, definition: ready() }; },
    start: async () => {
      if (!committed) { committed = true; throw Error("response lost"); }
      return [{ outcome: "already_started", party_version: 13, phase_started_at: timestamp }];
    },
  });
  assert.deepEqual(await call(dep), { kind: "unknown" });
  assert.deepEqual(await call({ ...dep, load: async () => { throw Error("Storage down"); } }),
    { kind: "already_started", version: 13, phaseStartedAt: timestamp });
  assert.equal(loads, 1);
});

test("a competing start is reconciled by the authoritative command without another mutation", async () => {
  let release, loading, commands = 0;
  const wait = new Promise((resolve) => { release = resolve; });
  const entered = new Promise((resolve) => { loading = resolve; });
  const pending = call(dependencies({
    load: async () => { loading(); await wait; return { ok: true, definition: ready() }; },
    start: async (args) => {
      commands++;
      assert.equal(args.p_expected_version, 12);
      assert.deepEqual(args.p_character_ids, roles);
      return [{ outcome: "already_started", party_version: 13, phase_started_at: timestamp }];
    },
  }));
  await entered;
  release();
  assert.deepEqual(await pending, { kind: "already_started", version: 13, phaseStartedAt: timestamp });
  assert.equal(commands, 1);
});

test("the release gate is off unless exactly enabled and blocks every path before any read or mutation", async () => {
  for (const value of [undefined, null, "", "TRUE", "True", " true", "true ", "1", "yes", "enabled", true, 1]) {
    assert.equal(startGateEnabled(value), false, String(value));
  }
  assert.equal(startGateEnabled("true"), true);
  const guard = () => { throw Error("must not be reached"); };
  const closed = { identity: guard, snapshot: guard, load: guard, start: guard };
  for (const gate of [() => false, () => "true", () => 1, () => { throw Error("config"); }, undefined]) {
    assert.deepEqual(await startGame(party, 12, true, dependencies({ ...closed, gate })), { kind: "disabled" });
  }
  // Forged or stale inputs learn nothing more while the gate is closed.
  assert.deepEqual(await startGame("not-a-party", -1, "yes", dependencies({ ...closed, gate: () => false })), { kind: "disabled" });
  // A gate closed during preflight still prevents the mutation.
  let checks = 0;
  assert.deepEqual(await call(dependencies({ gate: () => ++checks === 1, start: guard })), { kind: "disabled" });
  assert.equal(checks, 2);
});
