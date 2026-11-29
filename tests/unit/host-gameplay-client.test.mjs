import test from "node:test";
import assert from "node:assert/strict";
import { HostOwnRequest, parseHostOwn, parseHostPublic } from "../../src/app/host/gameplay-client.ts";

const expected = {
  partyId: "party", version: 3, participantId: "participant", characterId: "character",
  phaseStartedAt: "2026-01-01T00:00:00Z", context: "context",
};
const context = {
  partyId: expected.partyId, partyVersion: expected.version, participantId: expected.participantId,
  characterId: expected.characterId, phaseStartedAt: expected.phaseStartedAt,
  phase: "ACT_1", isHost: true, context: expected.context,
};
const publicContent = { events: [{ id: "opening", releasePhase: "ACT_1", order: 1, script: "Opening" }], items: [] };
const ownContent = {
  dossier: {
    character: { id: "character", publicName: "Name", archetype: "Role", description: "Description" },
    biography: "Biography", relationships: [], interpersonalPrompts: [],
  },
  items: [], objectives: [{ id: "objective", description: "Objective" }],
};

test("host gameplay responses must match the complete reconciled context", () => {
  assert.deepEqual(parseHostPublic({ context, content: publicContent }, expected), publicContent);
  assert.deepEqual(parseHostOwn({ context, content: ownContent }, expected), ownContent);
  for (const [field, value] of Object.entries({
    partyId: "other", partyVersion: 4, phase: "LOBBY", phaseStartedAt: null,
    participantId: "other", characterId: "other", isHost: false, context: "other",
  })) {
    const changed = { ...context, [field]: value };
    assert.equal(parseHostPublic({ context: changed, content: publicContent }, expected), null, field);
    assert.equal(parseHostOwn({ context: changed, content: ownContent }, expected), null, field);
  }
  assert.equal(parseHostOwn({ context, content: ownContent }, { ...expected, context: null }), null);
});

test("malformed, wrong-character and future-phase content fails closed", () => {
  assert.equal(parseHostPublic({ context, content: { ...publicContent, events: [{ ...publicContent.events[0], releasePhase: "ACT_2" }] } }, expected), null);
  assert.equal(parseHostOwn({ context, content: { ...ownContent, dossier: { ...ownContent.dossier, character: { ...ownContent.dossier.character, id: "other" } } } }, expected), null);
  assert.equal(parseHostOwn({ context, content: { ...ownContent, briefing: { guiltNotice: "notice" } } }, expected), null);
  assert.equal(parseHostOwn({ context, content: { ...ownContent, items: [{ id: "x", releasePhase: "ACT_1", kind: "UNKNOWN", text: "x" }] } }, expected), null);
});

test("own content is requested only on open and invalidated delayed responses cannot reappear", async () => {
  const request = new HostOwnRequest();
  let resolve;
  let calls = 0;
  const fetcher = (_url, options) => {
    calls++;
    assert.equal(options.method, "POST");
    assert.equal(options.cache, "no-store");
    return new Promise((done) => { resolve = done; });
  };
  assert.equal(calls, 0);
  const pending = request.open(expected, fetcher);
  request.invalidate();
  resolve(new Response(JSON.stringify({ context, content: ownContent }), { status: 200 }));
  assert.equal(await pending, null);
  assert.equal(calls, 1);
  assert.deepEqual(await request.open(expected, async () =>
    new Response(JSON.stringify({ context, content: ownContent }), { status: 200 })), ownContent);
});
