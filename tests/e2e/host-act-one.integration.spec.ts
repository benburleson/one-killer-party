import { execFileSync } from "node:child_process";
import { expect, test, type BrowserContext } from "@playwright/test";
import { startGame } from "../../src/lib/game/start-core.ts";
import { SYNTHETIC_SENTINELS } from "../unit/fixtures/synthetic-mystery-package.mjs";
import { verifiedSubmit } from "./local-auth";
import { writeDiagnostics } from "./diagnostics";
import { isolateLocalRateLimits } from "./local-isolation";
import {
  clearActiveMystery, loadTrustedPublishedMystery, readyActOneLobby, syntheticFixture, testContext,
} from "./act-one-fixture";

test.beforeEach(isolateLocalRateLimits);
test.afterEach(writeDiagnostics);

// Guest sync carries the selected party as a query parameter; match on the path alone.
const joinSync = (url: URL) => url.pathname === "/join/sync";

test("host readiness, Act I views and active recovery use synthetic trusted state", async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const contexts: BrowserContext[] = [];
  const mobile = testInfo.project.name === "integration-mobile";
  const { runtime, store, fixture, characters } = await syntheticFixture();
  try {
    const hostContext = await testContext(browser, mobile);
    contexts.push(hostContext);
    const host = await hostContext.newPage();
    const ownRequests: string[] = [];
    host.on("request", (request) => {
      if (/^\/api\/lobby\/[^/]+\/own-content$/.test(new URL(request.url()).pathname)) {
        ownRequests.push(request.method());
      }
    });
    const { partyPath, readiness, guests } = await readyActOneLobby(host, browser, mobile, contexts, characters);
    // Default deployment: the release gate is unset, so the real host action stays off.
    await expect(readiness.getByText("Starting is turned off for this deployment.", { exact: false })).toBeVisible();
    await readiness.getByRole("button", { name: "Review start" }).click();
    await expect(readiness.getByLabel("I understand that starting Act I cannot be undone.")).toBeDisabled();
    await expect(readiness.getByRole("button", { name: "Start party" })).toBeDisabled();
    await expect(host.getByText(/Status: LOBBY/)).toBeVisible();

    const partyId = partyPath.split("/").pop()!;
    const beforeResponse = await host.request.post(`/api/lobby/${partyId}/public-content`, {
      headers: { origin: "http://127.0.0.1:3000" },
    });
    expect(beforeResponse.ok()).toBe(true);
    const before = await beforeResponse.json();
    const principalId = before.context.principalId as string;
    expect(principalId).toMatch(/^[0-9a-f-]{36}$/i);
    const sessionId = execFileSync("docker", [
      "exec", "supabase_db_one-killer-party", "psql", "-X", "-At", "-v", "ON_ERROR_STOP=1",
      "-U", "postgres", "-d", "postgres", "-c",
      `SELECT id FROM auth.sessions WHERE user_id = '${principalId}' ORDER BY created_at DESC LIMIT 1`,
    ], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/i);
    const started = await startGame(partyId, before.context.partyVersion, true, {
      gate: () => true,
      identity: async () => ({ principalId, sessionId }),
      async snapshot(id, principal) {
        const { data, error } = await runtime.rpc("get_game_start_snapshot", { p_party_id: id, p_host: principal });
        if (error) throw new Error("Start snapshot unavailable");
        return data;
      },
      load: (pin) => loadTrustedPublishedMystery(pin, store),
      async start(args) {
        const { data, error } = await runtime.rpc("start_party_act_1", args);
        if (error) throw new Error("Start command unavailable");
        return data;
      },
    });
    expect(started.kind).toBe("started");
    const act = host.getByRole("region", { name: "Act I" });
    await expect(act.getByRole("heading", { name: "Public announcements" })).toBeVisible({ timeout: 20_000 });
    await expect(act.getByText(fixture.publicEvents[0].script, { exact: true })).toBeVisible();
    await expect(act.getByText("Synthetic public Act I artifact.", { exact: true })).toBeVisible();
    await expect(act.getByText(fixture.publicEvents[1].script, { exact: true })).toHaveCount(0);
    await expect(host.getByRole("button", { name: "Save assignment" })).toHaveCount(0);
    await expect(host.getByRole("button", { name: "Rotate invite" })).toHaveCount(0);
    for (const marker of [...Object.values(SYNTHETIC_SENTINELS), "PRIVATE-HOST-ACT-ONE"]) {
      expect(await host.content()).not.toContain(marker);
    }
    expect(ownRequests).toEqual([]);
    const ownResponse = host.waitForResponse((response) =>
      /^\/api\/lobby\/[^/]+\/own-content$/.test(new URL(response.url()).pathname));
    await act.getByRole("button", { name: "My Character" }).click();
    const privateResponse = await ownResponse;
    expect(privateResponse.status()).toBe(200);
    expect(privateResponse.headers()["cache-control"]).toContain("no-store");
    await expect(act.getByRole("heading", { name: "Your private briefing" })).toBeVisible();
    await expect(act.getByText(fixture.murdererBriefing.guiltNotice, { exact: true })).toBeVisible();
    // Released character items are shown with the clues, only when deliberately opened.
    await expect(act.getByText("PRIVATE-HOST-ACT-ONE", { exact: true })).toHaveCount(0);
    await act.getByRole("button", { name: "Show my private clues", exact: true }).click();
    await expect(act.getByText("PRIVATE-HOST-ACT-ONE", { exact: true })).toBeVisible();
    await act.getByRole("button", { name: "Hide my private clues", exact: true }).click();
    await expect(act.getByText("PRIVATE-HOST-ACT-ONE", { exact: true })).toHaveCount(0);
    await act.getByRole("button", { name: "Close My Character", exact: true }).click();
    await expect(act.getByRole("heading", { name: "Your private briefing" })).toHaveCount(0);
    await act.getByRole("button", { name: "Show my private clues", exact: true }).click();
    await expect(act.getByText("PRIVATE-HOST-ACT-ONE", { exact: true })).toBeVisible();
    await host.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await expect(act.getByText("PRIVATE-HOST-ACT-ONE", { exact: true })).toHaveCount(0);
    await host.reload();
    await expect(act.getByRole("heading", { name: "Public announcements" })).toBeVisible();
    await expect(act.getByText("PRIVATE-HOST-ACT-ONE", { exact: true })).toHaveCount(0);

    // The guest's own browser shows public narration after the committed start.
    const oldGuestAct = guests[0].getByRole("region", { name: "Act I" });
    await expect(oldGuestAct.getByText(fixture.publicEvents[0].script, { exact: true })).toBeVisible({ timeout: 20_000 });
    // Freeze that browser's sync on its last authorized snapshot, so only the private-read denial below can clear it.
    const lastAuthorizedSync = await (await guests[0].request.get(`/join/sync?party=${partyId}`)).json();
    await guests[0].route(joinSync, (route) => route.fulfill({ json: lastAuthorizedSync }));
    // An authorized public response, kept to be delivered late after a denial below.
    const authorizedPublic = await guests[0].request.post(`/api/lobby/${partyId}/public-content`, {
      headers: { origin: "http://127.0.0.1:3000" },
    });
    expect(authorizedPublic.status()).toBe(200);
    const authorizedPublicBody = await authorizedPublic.json();

    const guestRow = host.getByRole("listitem").filter({ has: host.getByText("Act Guest 1", { exact: true }) });
    await guestRow.getByLabel("I have deliberately confirmed this guest’s identity out of band.").check();
    await guestRow.getByRole("button", { name: "Start guest recovery" }).click();
    const credential = await guestRow.getByTestId("recovery-credential").textContent();
    if (!credential) throw new Error("Recovery credential unavailable");
    const recoveredContext = await testContext(browser, mobile);
    contexts.push(recoveredContext);
    const recovered = await recoveredContext.newPage();
    await recovered.goto("/join");
    await recovered.getByRole("button", { name: "Lost access to your guest session? Recover it" }).click();
    await recovered.getByLabel("Recovery credential").fill(credential);
    await verifiedSubmit(recovered, "Recover membership");
    // Recovery after start routes the new browser to the recovered ACT_1 membership.
    await expect(recovered.getByText("Playing as Act Guest 1", { exact: true })).toBeVisible();
    await expect(recovered.getByRole("region", { name: "Act I" })
      .getByRole("heading", { name: "Public announcements" })).toBeVisible();
    // The old browser's deliberate private read is now denied: public and private content clear at once.
    const deniedRead = guests[0].waitForResponse((response) =>
      /^\/api\/lobby\/[^/]+\/own-content$/.test(new URL(response.url()).pathname));
    await oldGuestAct.getByRole("button", { name: "My Character" }).click();
    expect((await deniedRead).status()).toBe(404);
    await expect(oldGuestAct.getByText("This page no longer has access to this party’s content.", { exact: false })).toBeVisible();
    await expect(oldGuestAct.getByText(fixture.publicEvents[0].script, { exact: true })).toHaveCount(0);
    await expect(oldGuestAct.getByText("Synthetic public Act I artifact.", { exact: true })).toHaveCount(0);

    // A public read still in flight when access is denied cannot restore content when it arrives late.
    const publicRead = (url: URL) => /^\/api\/lobby\/[^/]+\/public-content$/.test(url.pathname);
    let releasePublic = () => {};
    const publicReleased = new Promise<void>((resolve) => { releasePublic = resolve; });
    let publicHeld = () => {};
    const heldPublic = new Promise<void>((resolve) => { publicHeld = resolve; });
    let publicDelivered = () => {};
    const deliveredPublic = new Promise<void>((resolve) => { publicDelivered = resolve; });
    await guests[0].route(publicRead, async (route) => {
      publicHeld();
      await publicReleased;
      await route.fulfill({ json: authorizedPublicBody }).catch(() => {});
      publicDelivered();
    });
    await oldGuestAct.getByRole("button", { name: "Retry" }).click();
    await heldPublic;
    const deniedAgain = guests[0].waitForResponse((response) =>
      /^\/api\/lobby\/[^/]+\/own-content$/.test(new URL(response.url()).pathname));
    await oldGuestAct.getByRole("button", { name: "My Character" }).click();
    expect((await deniedAgain).status()).toBe(404);
    await expect(oldGuestAct.getByText("This page no longer has access to this party’s content.", { exact: false })).toBeVisible();
    releasePublic();
    await deliveredPublic;
    await guests[0].waitForTimeout(500);
    await expect(oldGuestAct.getByText("This page no longer has access to this party’s content.", { exact: false })).toBeVisible();
    await expect(oldGuestAct.getByText(fixture.publicEvents[0].script, { exact: true })).toHaveCount(0);
    await expect(oldGuestAct.getByText("Synthetic public Act I artifact.", { exact: true })).toHaveCount(0);
    await guests[0].unroute(publicRead);
    await guests[0].unroute(joinSync);
    await expect(guests[0].getByText("This browser no longer has access to that lobby. Ask the host for help."))
      .toBeVisible({ timeout: 20_000 });
    await expect(host.getByRole("heading", { name: "Players (8/8)" })).toBeVisible();
    await expect(host.getByRole("list", { name: "Public character roster" })
      .getByRole("listitem").filter({ hasText: characters[0].publicName })).toContainText("Assigned to Act Guest 1");
  } finally {
    clearActiveMystery();
    for (const context of contexts) await context.close().catch(() => {});
  }
});
