import assert from "node:assert/strict";
import { test } from "node:test";
import { checkGameReadiness } from "../../src/lib/game/readiness-core.ts";
import { syntheticMysteryPackage, SYNTHETIC_SENTINELS } from "./fixtures/synthetic-mystery-package.mjs";

const party = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const host = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const session = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const other = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const roles = Array.from({ length: 8 }, (_, i) => `role-${i + 1}`);
const row = () => ({
  party_id: party, status: "LOBBY", party_version: 12, phase_started_at: null,
  mystery_id: "synthetic-mystery", mystery_version: "1.0.0-test.1", schema_version: 1,
  digest_sha256: "a".repeat(64), character_ids: [...roles],
});
const ready = () => {
  const definition = syntheticMysteryPackage();
  definition.objectives = roles.map((characterId, i) => ({
    id: `objective-${i + 1}`, characterId, releasePhase: "ACT_1", description: `Placeholder ${i + 1}`,
  }));
  return definition;
};
const identity = () => ({ principalId: host, sessionId: session });
const deps = (overrides = {}) => ({
  identity: async () => identity(),
  startSnapshot: async () => [row()],
  readinessSnapshot: async () => [{ ...row(), roster_ready: true, pin_published: true }],
  load: async () => ({ ok: true, definition: ready() }),
  ...overrides,
});
const call = (overrides = {}) => checkGameReadiness(party, 12, deps(overrides));

test("ready uses canonical snapshots and exposes only a safe advisory", async () => {
  const calls = [];
  const result = await call({
    identity: async () => { calls.push("identity"); return identity(); },
    startSnapshot: async (...args) => { calls.push(["startSnapshot", ...args]); return [row()]; },
    readinessSnapshot: async (...args) => { calls.push(["readinessSnapshot", ...args]); return [{ ...row(), roster_ready: true, pin_published: true }]; },
    load: async () => { calls.push("load"); return { ok: true, definition: ready() }; },
  });
  assert.deepEqual(result, { kind: "ready" });
  assert.deepEqual(calls, ["identity", ["startSnapshot", party, host], ["readinessSnapshot", party, host],
    "load", ["startSnapshot", party, host], ["readinessSnapshot", party, host], "identity"]);
  for (const secret of Object.values(SYNTHETIC_SENTINELS)) assert.ok(!JSON.stringify(result).includes(secret));
});

test("roster eligibility, pin publication and canonical package validation control readiness", async () => {
  assert.deepEqual(await call({ readinessSnapshot: async () => [{ ...row(), roster_ready: false, pin_published: true }] }),
    { kind: "incomplete" });
  assert.deepEqual(await call({ readinessSnapshot: async () => [{ ...row(), roster_ready: true, pin_published: false }] }),
    { kind: "unavailable" });
  for (const modify of [
    (p) => { p.objectives = []; },
    (p) => { p.publicEvents = []; },
    (p) => { p.startingDossiers.pop(); },
    (p) => { p.mysteryId = "other"; },
  ]) {
    const definition = ready();
    modify(definition);
    assert.deepEqual(await call({ load: async () => ({ ok: true, definition }) }), { kind: "unavailable" });
  }
  assert.deepEqual(await call({ load: async () => ({ ok: false, code: "CONTENT_UNAVAILABLE" }) }),
    { kind: "unavailable" });
  assert.deepEqual(await call({ startSnapshot: async () => [{ ...row(), schema_version: null }] }),
    { kind: "unavailable" });
});

test("stale versions, mismatched snapshots and changes during loading cannot report ready", async () => {
  assert.deepEqual(await checkGameReadiness(party, 11, deps()), { kind: "stale" });
  assert.deepEqual(await call({ readinessSnapshot: async () => [{ ...row(), party_version: 13, roster_ready: true, pin_published: true }] }),
    { kind: "stale" });
  for (const field of ["party_version", "character_ids", "roster_ready", "pin_published"]) {
    let reads = 0;
    const result = await call({
      readinessSnapshot: async () => {
        reads++;
        const value = { ...row(), roster_ready: true, pin_published: true };
        if (reads > 1) value[field] = field === "party_version" ? 13 :
          field === "character_ids" ? [...roles.slice(0, 7), "other"] : false;
        return [value];
      },
    });
    assert.deepEqual(result, { kind: "stale" }, field);
  }
});

test("identity and failures are rechecked and fail closed", async () => {
  for (const next of [null, { principalId: other, sessionId: session }, { principalId: host, sessionId: other }]) {
    let count = 0;
    assert.deepEqual(await call({ identity: async () => ++count === 1 ? identity() : next }), { kind: "unavailable" });
  }
  for (const name of ["identity", "startSnapshot", "readinessSnapshot", "load"]) {
    assert.deepEqual(await call({ [name]: async () => { throw Error("private diagnostic"); } }), { kind: "unavailable" });
  }
  for (const raw of [null, [], [null], [{ ...row(), roster_ready: "true", pin_published: true }]]) {
    assert.deepEqual(await call({ readinessSnapshot: async () => raw }), { kind: "unavailable" });
  }
  assert.deepEqual(await checkGameReadiness("invalid", 12, deps()), { kind: "unavailable" });
});

test("already-started reconciliation requires coherent authority but never loads private package", async () => {
  const active = { ...row(), status: "ACT_1", party_version: 13, phase_started_at: "2026-11-29T01:00:00Z",
    mystery_id: null, mystery_version: null, schema_version: null, digest_sha256: null, character_ids: [] };
  const overrides = {
    startSnapshot: async () => [active],
    readinessSnapshot: async () => [{ ...active, roster_ready: false, pin_published: false }],
    load: async () => { throw Error("must not load"); },
  };
  assert.deepEqual(await call(overrides), { kind: "stale" });
  assert.deepEqual(await checkGameReadiness(party, 13, deps(overrides)), { kind: "already_started" });
});
