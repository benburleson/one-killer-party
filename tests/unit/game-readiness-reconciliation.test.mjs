import assert from "node:assert/strict";
import { test } from "node:test";
import { reconcileStartResult } from "../../src/lib/game/readiness-reconciliation.ts";

const party = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const timestamp = "2026-11-29T01:00:00Z";
const row = () => ({
  party_id: party, status: "LOBBY", party_version: 12, phase_started_at: null,
  mystery_id: "synthetic-mystery", mystery_version: "1.0.0-test.1", schema_version: 1,
  digest_sha256: "a".repeat(64), character_ids: Array.from({ length: 8 }, (_, i) => `role-${i + 1}`),
});
const active = () => [{ ...row(), status: "ACT_1", party_version: 13, phase_started_at: timestamp }];
const result = (kind) => kind === "started" || kind === "already_started"
  ? { kind, version: 13, phaseStartedAt: timestamp } : { kind };

test("every outcome is reconciled with an authoritative read, without any command", async () => {
  for (const kind of ["started", "already_started", "conflict", "not_ready", "unavailable", "unknown"]) {
    let reads = 0;
    assert.deepEqual(await reconcileStartResult(party, 12, result(kind), async () => { reads++; return active(); }),
      { kind: "active" });
    assert.equal(reads, 1);
  }
});

test("lobby result never assumes success or automatically replays an uncertain command", async () => {
  for (const [kind, expected] of [
    ["started", "unknown"], ["already_started", "unknown"], ["unknown", "unknown"],
    ["conflict", "conflict"], ["not_ready", "not_ready"], ["unavailable", "unavailable"],
  ]) {
    const read = async () => [row()];
    assert.deepEqual(await reconcileStartResult(party, 12, result(kind), read), { kind: expected });
    assert.deepEqual(await reconcileStartResult(party, 12, result(kind), read), { kind: expected });
  }
  assert.deepEqual(await reconcileStartResult(party, 12, result("unknown"),
    async () => [{ ...row(), party_version: 13 }]), { kind: "conflict" });
});

test("failed, malformed or wrong-party canonical reads leave outcomes uncertain", async () => {
  for (const read of [
    async () => { throw Error("private diagnostic"); },
    async () => [],
    async () => [{ ...row(), party_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" }],
    async () => [{ ...row(), status: "ACT_2" }],
  ]) {
    assert.deepEqual(await reconcileStartResult(party, 12, result("started"), read), { kind: "unknown" });
  }
  assert.deepEqual(await reconcileStartResult(party, -1, result("unknown"), active), { kind: "unavailable" });
});
