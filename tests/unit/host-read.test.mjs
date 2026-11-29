import assert from "node:assert/strict";
import { test } from "node:test";
import { hostService } from "../../src/lib/host/core.ts";
import { readHostRoster } from "../../src/lib/host/read-core.ts";

const host = "a0000000-0000-4000-8000-000000000001";
const guest = "a0000000-0000-4000-8000-000000000002";
const party = "b0000000-0000-4000-8000-000000000001";
const member = "c0000000-0000-4000-8000-000000000001";
const time = "2026-11-29T06:00:00Z";
const characters = Array.from({ length: 8 }, (_, i) => ({
  id: `role-${i + 1}`, publicName: `Role ${i + 1}`, archetype: "Public", description: "Public",
}));
const row = (changes = {}) => ({
  party_id: party, status: "LOBBY", party_version: 3, phase_started_at: null,
  mystery_id: "synthetic", mystery_version: "v1", schema_version: 1, digest_sha256: "a".repeat(64),
  character_ids: characters.map((c) => c.id), ...changes,
});
const identity = { id: host, isHost: true, context: "session" };
const roster = [{ participant_id: member, principal_id: guest, display_name: "Guest", assigned_character_id: "role-1", party_version: 3 }];
function dependencies(overrides = {}) {
  return {
    identity: async () => identity, snapshot: async () => [row()], roster: async () => roster,
    catalog: async () => ({ title: "Synthetic", characters, dossierAvailable: true }),
    ...overrides,
  };
}

test("host list and detail accept both phases and reject invalid phase timestamps", async () => {
  let state = { ...row({ status: "ACT_1", phase_started_at: time }), version: 3 };
  const svc = hostService({ user: async () => host, rpc: async () => ({ data: [state], error: null }) });
  assert.deepEqual(await svc.list(), [{ partyId: party, status: "ACT_1", version: 3, phaseStartedAt: time }]);
  assert.deepEqual(await svc.get(party), { partyId: party, status: "ACT_1", version: 3, phaseStartedAt: time, mysteryId: "synthetic" });
  for (const change of [{ status: "ACT_2" }, { phase_started_at: null }, { party_version: -1 }]) {
    state = { ...row({ status: "ACT_1", phase_started_at: time }), version: 3, ...change };
    await assert.rejects(() => svc.get(party), /Unavailable/);
  }
});

test("roster uses exact pin and returns only safe state in both phases", async () => {
  for (const phase of ["LOBBY", "ACT_1"]) {
    const snapshot = row({ status: phase, phase_started_at: phase === "LOBBY" ? null : time });
    const result = await readHostRoster(host, party, dependencies({
      snapshot: async () => [snapshot],
      catalog: async (pin) => {
        assert.equal(pin.digestSha256, "a".repeat(64));
        return { title: "Synthetic", characters, dossierAvailable: true };
      },
    }));
    assert.equal(result.status, phase);
    assert.equal(result.phaseStartedAt, phase === "LOBBY" ? null : time);
    assert.equal(result.participants[0].isHost, false);
    assert.equal(JSON.stringify(result).includes(guest), false);
  }
});

test("empty and playing-host rosters work; legacy pin is not repinned", async () => {
  const legacyIds = characters.map((c) => c.id);
  const result = await readHostRoster(host, party, dependencies({
    snapshot: async () => [row({ mystery_id: "blackwood-affair", mystery_version: "first-playtest-placeholder-v1",
      schema_version: null, digest_sha256: null, character_ids: legacyIds })],
    roster: async () => [], catalog: async (pin) => {
      assert.equal(pin, null);
      return { title: "Legacy", characters, dossierAvailable: false };
    },
  }));
  assert.equal(result.participants.length, 0);
  const playing = await readHostRoster(host, party, dependencies({ roster: async () => [{ ...roster[0], principal_id: host }] }));
  assert.equal(playing.participants[0].isHost, true);
});

test("changed owner session, phase, pin or revision and malformed rosters fail closed", async () => {
  for (const change of [
    { status: "ACT_1", phase_started_at: time, party_version: 4 },
    { party_version: 4 }, { digest_sha256: "b".repeat(64) }, { party_id: guest },
    { status: "ACT_2" }, { character_ids: Array(8).fill("role-1") },
  ]) {
    let calls = 0;
    await assert.rejects(() => readHostRoster(host, party, dependencies({
      snapshot: async () => [row(++calls === 1 ? {} : change)],
    })), /unavailable/);
  }
  for (const change of [
    { identity: async () => ({ ...identity, isHost: false }) },
    { identity: (() => { let n = 0; return async () => ({ ...identity, context: ++n === 1 ? "one" : "two" }); })() },
    { roster: async () => [{ ...roster[0], party_version: 4 }] },
    { roster: async () => [roster[0], roster[0]] },
    { roster: async () => [{ ...roster[0], assigned_character_id: "other" }] },
    { snapshot: async () => [] },
  ]) await assert.rejects(() => readHostRoster(host, party, dependencies(change)), /unavailable/);
});
