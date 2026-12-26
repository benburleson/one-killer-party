import assert from "node:assert/strict";
import { test } from "node:test";
import { pendingLobbyResolved, pendingLobbyStatus } from "../../src/app/join/guest-lobby-state.ts";

test("recovery waits for its own membership, not another lobby", () => {
  const target = { partyId: "party-a", participantId: "member-a" };
  const other = { partyId: "party-b", participantId: "member-b" };
  assert.equal(pendingLobbyResolved("recovered", target, [other]), false);
  assert.equal(pendingLobbyResolved("recovered", target, [{ ...other, participantId: "member-a" }]), false);
  assert.equal(pendingLobbyResolved("recovered", target, [other, target]), true);
  assert.equal(pendingLobbyResolved("recovered", null, [other]), false);
  assert.equal(pendingLobbyResolved("existing", null, []), true);
  assert.equal(pendingLobbyResolved("joined", null, [other]), true);
});

test("pending lobby offers retry only while synchronization can continue", () => {
  for (const kind of ["joined", "recovered", "existing"]) {
    const waiting = pendingLobbyStatus(kind, false);
    assert.equal(waiting.canRetry, true);
    if (kind === "recovered") assert.match(waiting.message, /do not submit it again/);
    else assert.match(waiting.message, /keep trying/);
    const unauthorized = pendingLobbyStatus(kind, true);
    assert.equal(unauthorized.canRetry, false);
    assert.match(unauthorized.message, /no longer has authorized access/);
    assert.match(unauthorized.message, /Reload the page or ask the host/);
    assert.doesNotMatch(unauthorized.message, /keep trying/);
  }
  assert.match(pendingLobbyStatus("recovered", true).message, /^Recovery completed\./);
  assert.match(pendingLobbyStatus("joined", true).message, /^You joined the party\./);
});

test("admission replaces a stale requested party", async () => {
  const { selectionAfterAdmission } = await import("../../src/app/join/guest-lobby-state.ts");
  assert.equal(selectionAfterAdmission({ membership: { partyId: "joined-party" } }), "joined-party");
  assert.equal(selectionAfterAdmission({ recoveryTarget: { partyId: "recovered-party" } }), "recovered-party");
  // Join committed, projection unavailable: no known party, so the stale request is dropped.
  assert.equal(selectionAfterAdmission({}), null);
  assert.equal(selectionAfterAdmission({ membership: null, recoveryTarget: undefined }), null);
});
