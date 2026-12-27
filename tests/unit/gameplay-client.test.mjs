import test from "node:test";
import assert from "node:assert/strict";
import {
  ACT_ONE_NOTICE, OwnContentLifecycle, OwnContentRequest as HostOwnRequest, cumulativeClues,
  parseGameplayOwn as parseHostOwn, parseGameplayPublic as parseHostPublic,
} from "../../src/app/gameplay-client.ts";

const expected = {
  partyId: "party", version: 3, participantId: "participant", characterId: "character",
  phaseStartedAt: "2026-01-01T00:00:00Z", context: "context", isHost: true,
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

test("a player context is accepted only for the non-host scope it was reconciled with", () => {
  const player = { ...expected, isHost: false };
  const playerContext = { ...context, isHost: false };
  assert.deepEqual(parseHostOwn({ context: playerContext, content: ownContent }, player), ownContent);
  assert.equal(parseHostOwn({ context, content: ownContent }, player), null);
  assert.equal(parseHostPublic({ context: playerContext, content: publicContent }, expected), null);
});

test("clues are cumulative, labelled by scope and never duplicated; private items need an open section", () => {
  const item = (id, kind = "EVIDENCE") => ({ id, releasePhase: "ACT_1", kind, text: id });
  const shared = [item("public-1"), item("public-2", "RUMOR")];
  assert.deepEqual(cumulativeClues(shared, null).map(({ item: { id }, scope }) => [id, scope]),
    [["public-1", "public"], ["public-2", "public"]]);
  assert.deepEqual(cumulativeClues(shared, [item("own-1", "PERSONAL_KNOWLEDGE"), item("public-1")])
    .map(({ item: { id }, scope }) => [id, scope]),
  [["public-1", "public"], ["public-2", "public"], ["own-1", "own"]]);
  assert.deepEqual(cumulativeClues([], []), []);
  assert.equal(parseHostPublic({ context, content: { ...publicContent, items: [item("x"), item("x")] } }, expected), null);
});

test("the act notice is one generic sentence and private intent survives suspension but not close", () => {
  assert.doesNotMatch(ACT_ONE_NOTICE, /murder|briefing|objective|clue|\d/i);
  const lifecycle = new OwnContentLifecycle();
  const generation = lifecycle.begin();
  assert.equal(lifecycle.suspend(), true);
  assert.equal(lifecycle.isCurrent(generation), false);
  assert.equal(lifecycle.shouldResume(), true);
  lifecycle.close();
  assert.equal(lifecycle.shouldResume(), false);
});

test("a denied public refresh clears content that was shown; transient failures keep it marked stale", async () => {
  const { readGameplayPublic, publicStateAfter } = await import("../../src/app/gameplay-client.ts");
  const signal = new AbortController().signal;
  const reply = (status, body) => async () => new Response(JSON.stringify(body), { status });
  const ok = await readGameplayPublic(expected, signal, reply(200, { context, content: publicContent }));
  assert.equal(ok.kind, "ok");
  const shown = publicStateAfter(null, ok, "stable", "key");
  assert.deepEqual(shown, { stable: "stable", key: "key", content: publicContent, status: "ready" });
  for (const status of [401, 403, 404]) {
    const read = await readGameplayPublic(expected, signal, reply(status, { error: "Content unavailable" }));
    assert.deepEqual(read, { kind: "denied" }, String(status));
    assert.deepEqual(publicStateAfter(shown, read, "stable", "key"),
      { stable: "stable", key: "key", content: null, status: "denied" }, String(status));
  }
  const otherContext = await readGameplayPublic(expected, signal,
    reply(200, { context: { ...context, participantId: "other" }, content: publicContent }));
  assert.deepEqual(otherContext, { kind: "denied" }, "a response for another view context is not shown");
  for (const fetcher of [reply(503, {}), reply(500, {}), async () => { throw new TypeError("offline"); },
    async () => new Response("not json", { status: 200 })]) {
    const read = await readGameplayPublic(expected, signal, fetcher);
    assert.deepEqual(read, { kind: "unavailable" });
    assert.deepEqual(publicStateAfter(shown, read, "stable", "key").content, publicContent);
    assert.equal(publicStateAfter(shown, read, "stable", "key").status, "error");
    assert.equal(publicStateAfter(shown, read, "other-party", "key").content, null, "never across party views");
  }
});

test("a denied private read is distinguished from a transient failure", async () => {
  const reply = (status, body) => async () => new Response(JSON.stringify(body), { status });
  const request = new HostOwnRequest();
  assert.equal((await request.read(expected, reply(200, { context, content: ownContent }))).kind, "ok");
  for (const status of [401, 403, 404]) {
    assert.deepEqual(await request.read(expected, reply(status, { error: "Content unavailable" })), { kind: "denied" }, String(status));
  }
  assert.deepEqual(await request.read(expected, reply(200, { context: { ...context, participantId: "other" }, content: ownContent })),
    { kind: "denied" }, "a response for another view context");
  for (const fetcher of [reply(503, {}), async () => { throw new TypeError("offline"); }]) {
    assert.deepEqual(await request.read(expected, fetcher), { kind: "unavailable" });
  }
  // A superseded read reports nothing, so it can neither show nor clear content.
  let release;
  const pending = request.read(expected, () => new Promise((resolve) => { release = resolve; }));
  request.invalidate();
  release(new Response(JSON.stringify({ error: "Content unavailable" }), { status: 404 }));
  assert.deepEqual(await pending, { kind: "superseded" });
});

test("an invalidated public read cannot restore content, even when its response arrives successfully", async () => {
  const { PublicContentRequest } = await import("../../src/app/gameplay-client.ts");
  const success = () => new Response(JSON.stringify({ context, content: publicContent }), { status: 200 });
  const request = new PublicContentRequest();
  assert.deepEqual(await request.read(expected, async () => success()), { kind: "ok", content: publicContent });

  // A delayed authorized response released after invalidation (for example a private denial) is rejected.
  let release;
  let signal;
  const delayed = request.read(expected, (_url, init) => {
    signal = init.signal;
    return new Promise((resolve) => { release = resolve; });
  });
  request.invalidate();
  assert.equal(signal.aborted, true, "the in-flight read is aborted");
  release(success());
  assert.deepEqual(await delayed, { kind: "superseded" });

  // A newer read supersedes an older one, whatever order the responses arrive in.
  let releaseOld;
  const older = request.read(expected, () => new Promise((resolve) => { releaseOld = resolve; }));
  const newer = request.read(expected, async () => success());
  assert.deepEqual(await newer, { kind: "ok", content: publicContent });
  releaseOld(success());
  assert.deepEqual(await older, { kind: "superseded" });
});
