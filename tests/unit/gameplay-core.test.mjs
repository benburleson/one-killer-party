import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { gameplayBrowserContext, getOwnGameplayCore, getPublicGameplayCore } from "../../src/lib/mystery-content/gameplay-core.ts";
import { syntheticMysteryPackage } from "./fixtures/synthetic-mystery-package.mjs";

const party = "10000000-0000-4000-8000-000000000001";
const principal = "10000000-0000-4000-8000-000000000002";
const session = "10000000-0000-4000-8000-000000000003";
const participant = "10000000-0000-4000-8000-000000000004";
const host = "10000000-0000-4000-8000-000000000005";
const identity = () => ({ principalId: principal, sessionId: session, isHost: false });
const row = () => ({
  party_id: party, principal_id: principal, participant_id: participant,
  host_principal_id: host, assigned_character_id: "role-1", status: "ACT_1",
  party_version: 12, phase_started_at: "2026-01-01T00:00:00Z",
  mystery_id: "synthetic-mystery", mystery_version: "1.0.0-test.1",
  schema_version: 1, digest_sha256: "a".repeat(64),
});
const deps = (overrides = {}) => ({
  identity: async () => identity(),
  snapshot: async () => [row()],
  load: async () => ({ ok: true, definition: syntheticMysteryPackage() }),
  ...overrides,
});

test("authorized projections return server-only guard context and the pinned definition", async () => {
  let actualPin;
  for (const get of [getPublicGameplayCore, getOwnGameplayCore]) {
    const result = await get(party, deps({
      load: async (pin) => { actualPin = pin; return { ok: true, definition: syntheticMysteryPackage() }; },
    }));
    assert.equal(result.kind, "ok");
    assert.deepEqual(result.context, {
      partyId: party, principalId: principal, sessionId: session, participantId: participant,
      characterId: "role-1", isHost: false, phase: "ACT_1", partyVersion: 12,
      phaseStartedAt: "2026-01-01T00:00:00Z",
    });
    assert.deepEqual(actualPin, { mysteryId: "synthetic-mystery", version: "1.0.0-test.1", schemaVersion: 1, digestSha256: "a".repeat(64) });
    const safeContext = gameplayBrowserContext(result.context, "test-key");
    assert.equal(safeContext.context, createHmac("sha256", "test-key").update(`lobby-sync:${principal}:${session}`).digest("hex"));
    assert.equal("sessionId" in safeContext, false);
    assert.equal(JSON.stringify(safeContext).includes(session), false);
  }
});

test("membership and verified owner are independently enforced before loading", async () => {
  let loads = 0;
  const load = async () => { loads++; throw Error("must not load"); };
  const outsider = { ...row(), participant_id: null, principal_id: null, assigned_character_id: null };
  assert.equal((await getPublicGameplayCore(party, deps({ snapshot: async () => [outsider], load }))).kind, "unauthorized");
  assert.equal((await getPublicGameplayCore(party, deps({ snapshot: async () => [{ ...outsider, digest_sha256: null, status: "ACT_2" }], load }))).kind, "unauthorized");
  assert.equal((await getPublicGameplayCore(party, deps({ snapshot: async () => [], load }))).kind, "unauthorized");
  assert.equal((await getPublicGameplayCore("bad", deps({ load }))).kind, "unauthorized");
  assert.equal((await getPublicGameplayCore(party, deps({ identity: async () => ({ ...identity(), isHost: true }), snapshot: async () => [outsider], load }))).kind, "unauthorized");
  assert.equal((await getPublicGameplayCore(party, deps({ snapshot: async () => [{ ...outsider, host_principal_id: principal }], load }))).kind, "unauthorized");
  assert.equal((await getOwnGameplayCore(party, deps({ snapshot: async () => [{ ...row(), assigned_character_id: null }], load }))).kind, "unauthorized");
  assert.equal(loads, 0);
  const ownerDeps = deps({
    identity: async () => ({ ...identity(), isHost: true }),
    snapshot: async () => [{ ...outsider, host_principal_id: principal }],
  });
  assert.equal((await getPublicGameplayCore(party, ownerDeps)).kind, "ok");
  assert.equal((await getOwnGameplayCore(party, ownerDeps)).kind, "unauthorized");
  const playingFormerHost = deps({ snapshot: async () => [{ ...row(), host_principal_id: principal }] });
  assert.equal((await getPublicGameplayCore(party, playingFormerHost)).kind, "ok");
  assert.equal((await getOwnGameplayCore(party, playingFormerHost)).kind, "ok");
});

test("legacy, malformed, missing, unsupported and failing snapshots fail closed", async () => {
  let loads = 0;
  for (const bad of [null, [row(), row()], [{ ...row(), digest_sha256: null }],
    [{ ...row(), status: "ACT_2" }], [{ ...row(), phase_started_at: null }],
    [{ ...row(), participant_id: null }], [{ ...row(), host_principal_id: null }]]) {
    const result = await getPublicGameplayCore(party, deps({
      snapshot: async () => bad, load: async () => { loads++; throw Error("private"); },
    }));
    assert.equal(result.kind, "unavailable");
  }
  assert.equal(loads, 0);
  assert.equal((await getPublicGameplayCore(party, deps({ snapshot: async () => { throw Error("private"); } }))).kind, "unavailable");
  assert.equal((await getPublicGameplayCore(party, deps({ load: async () => ({ ok: false, code: "CONTENT_UNAVAILABLE" }) }))).kind, "unavailable");
});

test("all independent authorization and snapshot changes after loading prevent disclosure", async () => {
  const changes = [
    { party_version: 13 }, { status: "LOBBY", phase_started_at: null },
    { phase_started_at: "2026-01-01T00:00:01Z" }, { host_principal_id: session },
    { participant_id: session }, { assigned_character_id: "role-2" },
    { participant_id: null, principal_id: null, assigned_character_id: null },
    { mystery_id: "changed" }, { mystery_version: "1.0.1" }, { schema_version: 2 },
    { digest_sha256: "b".repeat(64) },
  ];
  for (const change of changes) {
    let snapshots = 0;
    const result = await getOwnGameplayCore(party, deps({
      snapshot: async () => [++snapshots === 1 ? row() : { ...row(), ...change }],
    }));
    assert.equal(result.kind, "unavailable", JSON.stringify(change));
  }
  for (const after of [null, { ...identity(), principalId: host }, { ...identity(), sessionId: host }, { ...identity(), isHost: true }]) {
    let identities = 0;
    const result = await getPublicGameplayCore(party, deps({ identity: async () => ++identities === 1 ? identity() : after }));
    assert.equal(result.kind, "unavailable");
  }
  let identities = 0;
  const ownerLostVerification = await getPublicGameplayCore(party, deps({
    identity: async () => ({ ...identity(), isHost: ++identities === 1 }),
    snapshot: async () => [{ ...row(), host_principal_id: principal }],
  }));
  assert.equal(ownerLostVerification.kind, "unavailable");
});
