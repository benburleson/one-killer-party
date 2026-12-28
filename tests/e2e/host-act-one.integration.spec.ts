import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { expect, test, type Browser, type BrowserContext } from "@playwright/test";
import { startGame } from "../../src/lib/game/start-core.ts";
import { publishMysteryDefinition, type PublicationBinding } from "../../src/lib/mystery-content/publication.ts";
import { PRIVATE_BUCKET, loadTrustedPublicMystery, loadTrustedPublishedMystery } from "../../src/lib/mystery-content/trusted-loader-core.ts";
import { EIGHT_ROLE_PROTOTYPE_RULES } from "../../src/lib/mystery-content/validate.ts";
import { SYNTHETIC_SENTINELS, syntheticMysteryPackage } from "../unit/fixtures/synthetic-mystery-package.mjs";
import { configureTurnstile, createPartyButton, signIn, verifiedSubmit } from "./local-auth";
import { watchDiagnostics, writeDiagnostics } from "./diagnostics";
import { isolateLocalRateLimits } from "./local-isolation";

test.beforeEach(isolateLocalRateLimits);
test.afterEach(writeDiagnostics);

// This setup follows the trusted local publication/start path used by the
// existing active-mystery browser test, not an application test endpoint.
async function syntheticFixture() {
  const status = JSON.parse(execFileSync("npx", ["supabase", "status", "-o", "json"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }));
  if (process.env.PLAYWRIGHT_LOCAL_SUPABASE !== "1" ||
      process.env.APP_URL !== "http://127.0.0.1:3000" ||
      status.API_URL !== "http://127.0.0.1:54321" ||
      !/^postgres(?:ql)?:\/\/[^@]+@127\.0\.0\.1:54322\/postgres$/.test(status.DB_URL) ||
      !status.ANON_KEY || !status.SERVICE_ROLE_KEY || !status.JWT_SECRET) {
    throw new Error("Disposable local Supabase is required");
  }
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    aud: "authenticated", exp: now + 300, iat: now, iss: "supabase",
    role: "mystery_operator", sub: "00000000-0000-4000-8000-000000000001",
  })}`;
  const token = `${unsigned}.${createHmac("sha256", status.JWT_SECRET).update(unsigned).digest("base64url")}`;
  const auth = { auth: { persistSession: false, autoRefreshToken: false } };
  const operator = createClient(status.API_URL, status.ANON_KEY, {
    ...auth, global: { headers: { Authorization: "Bearer " + token } },
  });
  const runtime = createClient(status.API_URL, status.SERVICE_ROLE_KEY, auth);
  const fixture = syntheticMysteryPackage();
  fixture.mysteryId = `synthetic-host-${randomUUID().replaceAll("-", "")}`;
  fixture.version = "v1";
  fixture.title = "Synthetic Host Mystery";
  fixture.items[0].text = "Synthetic public Act I artifact.";
  fixture.objectives = fixture.characters.map(({ id }, index) => ({
    id: `objective-${index + 1}`,
    characterId: id,
    releasePhase: "ACT_1",
    description: `${SYNTHETIC_SENTINELS.objective}-${index + 1}`,
  }));
  fixture.items.push({ ...fixture.items[3], id: "host-act-one", releasePhase: "ACT_1",
    audience: { kind: "CHARACTER", characterId: "role-3" }, text: "PRIVATE-HOST-ACT-ONE" });
  const metadata = { provenance: "synthetic:e2e", approvedBy: "local-test-operator", approvalReference: "issue-82-e2e" };
  const approvedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 300_000).toISOString();
  const store = {
    async upload(path: string, bytes: Uint8Array) {
      const { error } = await operator.storage.from(PRIVATE_BUCKET).upload(path, bytes, {
        contentType: "application/json", upsert: false,
      });
      if (error) throw new Error("Synthetic upload unavailable");
    },
    async download(path: string) {
      const { data, error } = await runtime.storage.from(PRIVATE_BUCKET).download(path);
      if (error || !data) throw new Error("Synthetic download unavailable");
      return new Uint8Array(await data.arrayBuffer());
    },
    async lookup(ref: { mysteryId: string; version: string; schemaVersion: number; digestSha256: string }) {
      const { data, error } = await runtime.rpc("get_published_mystery", {
        p_mystery_id: ref.mysteryId, p_version: ref.version,
        p_schema_version: ref.schemaVersion, p_digest_sha256: ref.digestSha256,
      });
      if (error) throw new Error("Synthetic lookup unavailable");
      return data;
    },
    async register(ref: { mysteryId: string; version: string; schemaVersion: number; digestSha256: string },
      path: string, ruleSetId: string, values: typeof metadata) {
      const { data, error } = await operator.rpc("publish_mystery_version", {
        p_mystery_id: ref.mysteryId, p_version: ref.version, p_schema_version: ref.schemaVersion,
        p_digest_sha256: ref.digestSha256, p_object_path: path, p_rule_set_id: ruleSetId,
        p_provenance: values.provenance, p_approved_by: values.approvedBy,
        p_approval_reference: values.approvalReference,
      });
      if (error) throw new Error("Synthetic registration unavailable");
      return data;
    },
  };
  const active = await runtime.rpc("get_active_mystery");
  if (active.error || !Array.isArray(active.data) || active.data.length !== 1 ||
      active.data[0].mystery_id !== null) throw new Error("Expected no active mystery");
  const published = await publishMysteryDefinition(fixture, EIGHT_ROLE_PROTOTYPE_RULES, {
    target: "local" as const, projectRef: "local", artifact: {},
    async verify(_artifact: unknown, binding: PublicationBinding) {
      return { binding, ...metadata, approvedAt, expiresAt };
    },
  }, store);
  if (!published.ok) throw new Error(`Synthetic publication failed: ${published.code}`);
  const publicPackage = await loadTrustedPublicMystery(published.ref, store);
  if (!publicPackage.ok) throw new Error("Synthetic public package verification failed");
  execFileSync("node", [
    "--experimental-strip-types", "scripts/activate-mystery-local.mjs", "--local",
    published.ref.mysteryId, published.ref.version, String(published.ref.schemaVersion),
    published.ref.digestSha256, "--confirm-local-activation",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  return { runtime, store, fixture, characters: publicPackage.projection.characters };
}

async function testContext(browser: Browser, mobile: boolean) {
  const context = await browser.newContext({
    baseURL: "http://127.0.0.1:3000",
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 720 },
    isMobile: mobile, hasTouch: mobile,
  });
  await configureTurnstile(context);
  return watchDiagnostics(context);
}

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
    await signIn(host);
    await (await createPartyButton(host)).click();
    const invite = host.getByRole("region", { name: "New invite" });
    await expect(invite).toBeVisible();
    const code = await invite.locator("strong").textContent();
    const partyPath = await invite.getByRole("link", { name: "Open party" }).getAttribute("href");
    if (!code || !/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(code) ||
        !partyPath || !/^\/host\/[0-9a-f-]+$/i.test(partyPath)) throw new Error("Invalid synthetic party invite");
    await invite.getByRole("link", { name: "Open party" }).click();

    const readiness = host.getByRole("region", { name: "Start readiness" });
    await expect(readiness.getByText(/party is not ready/i)).toBeVisible();
    await expect(readiness.getByRole("button", { name: "Review start" })).toHaveCount(0);
    const guests = [];
    for (let index = 0; index < 7; index++) {
      const context = await testContext(browser, mobile);
      contexts.push(context);
      const page = await context.newPage();
      await page.goto(`/join#code=${code}`);
      await page.getByLabel("Your display name").fill(`Act Guest ${index + 1}`);
      await verifiedSubmit(page, "Join party");
      await expect(page.getByText(`Your display name: Act Guest ${index + 1}`)).toBeVisible();
      guests.push(page);
    }
    await expect(host.getByRole("heading", { name: "Players (7/8)" })).toBeVisible({ timeout: 15_000 });
    await host.getByLabel("Player display name").fill("Act Host");
    await host.getByRole("button", { name: "Join as a player" }).click();
    await expect(host.getByRole("heading", { name: "Players (8/8)" })).toBeVisible({ timeout: 15_000 });
    await expect(readiness.getByText(/party is not ready/i)).toBeVisible();

    const participants = host.getByRole("list").filter({ has: host.getByRole("button", { name: "Save assignment" }) });
    const names = ["Act Guest 1", "Act Guest 2", "Act Host (host)", "Act Guest 3",
      "Act Guest 4", "Act Guest 5", "Act Guest 6", "Act Guest 7"];
    for (const [index, name] of names.entries()) {
      const row = participants.getByRole("listitem").filter({ has: host.getByText(name, { exact: true }) });
      await row.getByLabel("Assigned public character").selectOption(characters[index].id);
      await row.getByRole("button", { name: "Save assignment" }).click();
      await expect(row.getByRole("status")).toContainText("Character assignment updated.");
    }
    await expect(readiness.getByText(/all eight assigned players and the mystery are ready/i)).toBeVisible();
    await readiness.getByRole("button", { name: "Review start" }).click();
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
    execFileSync("docker", [
      "exec", "supabase_db_one-killer-party", "psql", "-X", "-v", "ON_ERROR_STOP=1",
      "-U", "postgres", "-d", "postgres", "-c",
      "UPDATE private_mystery.active_version SET mystery_id=NULL,version=NULL,schema_version=NULL,digest_sha256=NULL WHERE singleton",
    ], { stdio: ["ignore", "ignore", "ignore"] });
    for (const context of contexts) await context.close().catch(() => {});
  }
});
