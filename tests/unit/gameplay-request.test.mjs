import assert from "node:assert/strict";
import { test } from "node:test";
import { gameplayMethodResponse, gameplayRequest } from "../../src/lib/mystery-content/gameplay-request.ts";

test("gameplay requests are same-origin, on-demand and never cache any outcome", async () => {
  const params = Promise.resolve({ partyId: "party" });
  let calls = 0;
  const read = async (id) => {
    calls++;
    assert.equal(id, "party");
    return { kind: "ok", context: { phase: "LOBBY" }, content: { events: [] } };
  };
  const success = await gameplayRequest(params, { sameOrigin: async () => true, read });
  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), { context: { phase: "LOBBY" }, content: { events: [] } });
  const denied = await gameplayRequest(params, { sameOrigin: async () => false, read });
  assert.equal(denied.status, 403);
  assert.equal(calls, 1);
  const unauthorized = await gameplayRequest(params, {
    sameOrigin: async () => true, read: async () => ({ kind: "unauthorized" }),
  });
  const unavailable = await gameplayRequest(params, {
    sameOrigin: async () => true, read: async () => ({ kind: "unavailable" }),
  });
  const failed = await gameplayRequest(params, {
    sameOrigin: async () => true, read: async () => { throw Error("private exception"); },
  });
  const badOrigin = await gameplayRequest(params, {
    sameOrigin: async () => { throw Error("private exception"); }, read,
  });
  for (const [response, status] of [[denied, 403], [unauthorized, 404], [unavailable, 503],
    [failed, 503], [badOrigin, 503]]) {
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: "Content unavailable" });
  }
  const method = gameplayMethodResponse();
  const options = gameplayMethodResponse(true);
  assert.equal(method.status, 405);
  assert.equal(options.status, 204);
  assert.equal(method.headers.get("allow"), "POST, OPTIONS");
  assert.equal(options.headers.get("allow"), "POST, OPTIONS");
  for (const response of [success, denied, unauthorized, unavailable, failed, badOrigin, method, options]) {
    assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
  }
});
