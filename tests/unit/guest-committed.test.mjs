import assert from "node:assert/strict";
import { test } from "node:test";
import { committedGuestResult, committedRecoveryResult } from "../../src/lib/lobby/core.ts";

test("committed join and recovery retain the normal projected membership", async () => {
  const membership = { partyId: "party", participantId: "member", version: 7 };
  for (const outcome of ["joined", "recovered"]) {
    let reads = 0;
    const result = await committedGuestResult(outcome, async () => {
      reads++;
      return membership;
    });

    assert.deepEqual(result, { outcome, membership });
    assert.equal(reads, 1);
  }
});

test("recovery reconciles active membership only against the exact authenticated snapshot", async () => {
  const good = { party_id: "party", participant_id: "member", principal_id: "guest",
    status: "ACT_1", party_version: 12 };
  const reconcile = (snapshot, project = async () => null) =>
    committedRecoveryResult("guest", "party", "member", project, snapshot);
  assert.deepEqual(await reconcile(async () => [good]),
    { outcome: "recovered", membership: null, active: true });
  for (const bad of [
    [], [good, good], [{ ...good, party_id: "other" }], [{ ...good, participant_id: "other" }],
    [{ ...good, principal_id: "old" }], [{ ...good, status: "LOBBY" }],
    [{ ...good, status: "ACT_2" }], [{ ...good, party_version: -1 }],
    [{ ...good, party_version: null }],
  ]) {
    assert.deepEqual(await reconcile(async () => bad),
      { outcome: "recovered", membership: null, active: false });
  }
  assert.deepEqual(await reconcile(async () => { throw Error("unavailable"); },
    async () => { throw Error("projection unavailable"); }),
  { outcome: "recovered", membership: null, active: false });
  const membership = { partyId: "party", participantId: "member", version: 1 };
  assert.deepEqual(await reconcile(async () => { throw Error("not called"); }, async () => membership),
    { outcome: "recovered", membership, active: false });
  assert.deepEqual(await reconcile(async () => [good], async () => { throw Error("start raced projection"); }),
    { outcome: "recovered", membership: null, active: true });
});

test("committed join and one-time recovery remain successful when projection races or is unavailable", async () => {
  for (const outcome of ["joined", "recovered"]) {
    for (const project of [
      async () => { throw new Error("concurrent party version change"); },
      async () => { throw new Error("lobby unavailable"); },
      async () => null,
    ]) {
      assert.deepEqual(await committedGuestResult(outcome, project), { outcome, membership: null });
    }
  }
});
