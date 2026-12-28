import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { configureTurnstile, createPartyButton, requestMagicLink, signIn, verifiedSubmit } from "./local-auth";
import { watchDiagnostics, writeDiagnostics } from "./diagnostics";
import { isolateLocalRateLimits, localJoinRateLimited } from "./local-isolation";

test.beforeEach(isolateLocalRateLimits);
test.afterEach(writeDiagnostics);

async function admissionCategory(page: Page): Promise<string> {
  if (await page.getByRole("heading", { name: "You’re in the lobby" }).count()) return "joined";
  if (await page.getByText("This party is full. Ask the host for help.").count()) return "full";
  if (await page.getByText("Guest sign-in was unavailable. Please refresh and retry. If this continues, contact the host.").count()) {
    return "auth_unavailable";
  }
  if (await page.getByText("That invitation could not be used. Check the code or ask the host for help.").count()) {
    return localJoinRateLimited() ? "rate_limited" : "unavailable";
  }
  return "timeout";
}

async function newTestContext(browser: Browser, testInfo: TestInfo) {
  const { viewport, isMobile, hasTouch } = testInfo.project.use;
  const context = await browser.newContext({ baseURL: "http://127.0.0.1:3000", viewport, isMobile, hasTouch });
  await configureTurnstile(context);
  return watchDiagnostics(context);
}

// Guest sync carries the selected party as a query parameter; match on the path alone.
const joinSync = (url: URL) => url.pathname === "/join/sync";

test("local host sign-in, party access, isolation and sign-out", async ({ page, browser }, testInfo) => {
  await configureTurnstile(page.context());
  watchDiagnostics(page.context());
  let stage = "sign-in screen";
  let admissionOutcomes: string[] = [];
  const guestContexts: BrowserContext[] = [];
  try {
    await page.goto("/host");
    await expect(page.getByRole("heading", { name: "Host sign in" })).toBeVisible();
    await expect(page.getByLabel("Email address")).toBeVisible();
    await expect(page.getByLabel("Email address")).toBeEmpty();
    await page.screenshot({ path: testInfo.outputPath("host-sign-in.png"), fullPage: true });

    stage = "unauthenticated access";
    await page.goto("/host/00000000-0000-4000-8000-000000000001");
    await expect(page.getByLabel("Email address")).toBeVisible();

    stage = "invalid callback";
    await page.goto("/auth/callback?code=invalid");
    await expect(page.getByLabel("Email address")).toBeVisible();

    stage = "host A authentication";
    await signIn(page);
    stage = "party creation is disabled before hydration";
    const unhydrated = await browser.newContext({
      baseURL: "http://127.0.0.1:3000",
      storageState: await page.context().storageState(),
      viewport: testInfo.project.use.viewport,
      isMobile: testInfo.project.use.isMobile,
      hasTouch: testInfo.project.use.hasTouch,
    });
    let hydrate!: () => void;
    const hydration = new Promise<void>(resolve => { hydrate = resolve; });
    try {
      const staticPage = await unhydrated.newPage();
      await staticPage.route("**/_next/static/**/*.js", async route => {
        await hydration;
        await route.continue().catch(() => {});
      });
      await staticPage.goto("/host", { waitUntil: "commit" });
      await expect(staticPage.getByRole("button", { name: "Create a Blackwood Affair party" })).toBeDisabled();
      await expect(staticPage.locator('input[name="partyId"]')).toHaveValue("");
      hydrate();
      await expect(staticPage.getByRole("button", { name: "Create a Blackwood Affair party" })).toBeEnabled();
      await expect(staticPage.locator('input[name="partyId"]')).toHaveValue(/^[0-9a-f-]{36}$/);
    } finally {
      hydrate();
      await unhydrated.close();
    }
    stage = "party creation has a stable ID before enabling submission";
    const create = await createPartyButton(page);
    await expect(page.locator('input[name="partyId"]')).toHaveValue(/^[0-9a-f-]{36}$/);
    stage = "party creation";
    await create.click();
    // The creation response may contain the one-time invite; never screenshot it.
    const invite = page.getByRole("region", { name: "New invite" });
    await expect(invite).toBeVisible();
    const code = await invite.locator("strong").textContent();
    if (!code || !/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(code)) throw new Error("Invalid invite");
    const joinLink = new URL(await invite.getByLabel("Reusable invite link").inputValue());
    if (joinLink.origin !== "http://127.0.0.1:3000" || joinLink.pathname !== "/join" ||
        new URLSearchParams(joinLink.hash.slice(1)).get("code") !== code) {
      throw new Error("Invalid join link");
    }
    const partyLink = invite.getByRole("link", { name: "Open party" });
    const partyPath = await partyLink.getAttribute("href");
    if (!partyPath || !/^\/host\/[0-9a-f-]+$/i.test(partyPath)) throw new Error("Party link unavailable");

    stage = "reload and return to lobby";
    await page.goto(partyPath);
    await expect(page.getByText("No players have joined yet.")).toBeVisible();
    await page.reload();
    await expect(page.getByText("No players have joined yet.")).toBeVisible();
    await page.reload();
    await expect(page.getByText("No players have joined yet.")).toBeVisible();
    await expect(page.getByRole("region", { name: "New invite" })).toHaveCount(0);

    stage = "host B isolation";
    const other = await newTestContext(browser, testInfo);
    try {
      const otherPage = await other.newPage();
      await signIn(otherPage);
      const foreignSync = await otherPage.request.get(`${partyPath}/sync`);
      expect(foreignSync.ok()).toBe(false);
      expect(await foreignSync.text()).not.toContain("participants");
      await otherPage.goto(partyPath);
      await expect(otherPage.getByRole("heading", { name: "Host lobby" })).toBeVisible();
      await expect(otherPage.getByText("No players have joined yet.")).toHaveCount(0);
      await expect(otherPage.getByRole("button", { name: "Rotate invite" })).toHaveCount(0);
      await otherPage.goto("/join");
      await expect(otherPage.getByRole("heading", { name: "Open this invitation in a private window" })).toBeVisible();
      await expect(otherPage.getByRole("button", { name: "Join party" })).toHaveCount(0);
      await expect(otherPage.getByLabel("Recovery credential")).toHaveCount(0);
    } finally {
      await other.close();
    }

    const makeGuest = async (displayName: string, code: string) => {
      const context = await newTestContext(browser, testInfo);
      guestContexts.push(context);
      const guestPage = await context.newPage();
      await guestPage.goto("/join");
      await guestPage.getByLabel("Eight-character invitation code").fill(code);
      await guestPage.getByLabel("Your display name").fill(displayName);
      await verifiedSubmit(guestPage, "Join party");
      return guestPage;
    };

    stage = "invite fragment and first guest admission";
    const guestContext = await newTestContext(browser, testInfo);
    guestContexts.push(guestContext);
    const guestPage = await guestContext.newPage();
    expect(guestPage.viewportSize()).toEqual(testInfo.project.use.viewport);
    expect(await guestPage.evaluate(() => navigator.maxTouchPoints > 0)).toBe(Boolean(testInfo.project.use.hasTouch));
    const guestRequestUrls: string[] = [];
    guestPage.on("request", (request) => guestRequestUrls.push(request.url()));
    await guestPage.goto(joinLink.href);
    await expect(guestPage.getByLabel("Eight-character invitation code")).toHaveValue(code);
    await expect.poll(() => guestPage.evaluate(() => window.location.hash)).toBe("");
    await guestPage.getByLabel("Your display name").fill("Alex Guest");
    await verifiedSubmit(guestPage, "Join party");
    await expect(guestPage.getByText("Your display name: Alex Guest")).toBeVisible();
    stage = "host sees live guest admission";
    await expect(page.getByRole("heading", { name: "Players (1/8)" })).toBeVisible({ timeout: 15000 });
    const guestHostSync = await guestPage.request.get(`${partyPath}/sync`);
    expect(guestHostSync.ok()).toBe(false);
    expect(await guestHostSync.text()).not.toContain("participants");
    await guestPage.screenshot({
      path: testInfo.outputPath("guest-waiting-lobby.png"),
      fullPage: true,
    });
    for (const requestUrl of guestRequestUrls) {
      const request = new URL(requestUrl);
      if (request.searchParams.has("code") || request.searchParams.has("token") || requestUrl.includes(code)) {
        throw new Error("Invitation credential appeared in a request URL");
      }
    }

    stage = "same-session guest reconnect and safe host roster";
    await guestPage.reload();
    await expect(guestPage.getByText("Your display name: Alex Guest")).toBeVisible();
    await expect(guestPage.getByRole("button", { name: "Join party" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Players (1/8)" })).toBeVisible();
    const alexRow = page.getByRole("list").filter({ has: page.getByRole("button", { name: "Save assignment" }) }).getByRole("listitem").filter({ has: page.getByText("Alex Guest", { exact: true }) });
    await expect(alexRow.getByText(/Participant ID:/)).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("host-safe-roster.png"),
      fullPage: true,
    });

    stage = "public role assignment and stale-version conflict";
    stage = "public character roster renders eight cards";
    await expect(page.getByRole("list", { name: "Public character roster" }).getByRole("listitem"))
      .toHaveCount(8);
    stage = "host public roster spoiler check";
    const publicRosterHtml = await page.content();
    for (const privateMarker of ["is_murderer", "isMurderer", "privateDossier", "solution"]) {
      if (publicRosterHtml.includes(privateMarker)) throw new Error("Private marker in host public roster");
    }
    stage = "host assignment first submission";
    const staleHostPage = await page.context().newPage();
    await staleHostPage.route("**/sync", (route) => route.abort());
    await staleHostPage.goto(partyPath);
    const staleAlexRow = staleHostPage.getByRole("list").filter({ has: staleHostPage.getByRole("button", { name: "Save assignment" }) }).getByRole("listitem").filter({ has: staleHostPage.getByText("Alex Guest", { exact: true }) });
    await staleAlexRow.getByLabel("Assigned public character").selectOption("margot");
    await alexRow.getByLabel("Assigned public character").selectOption("vivienne");
    await alexRow.getByRole("button", { name: "Save assignment" }).click();
    stage = "host assignment confirms server result";
    await expect(alexRow.getByRole("status")).toContainText("Character assignment updated.");
    stage = "host public roster reflects assignment";
    await expect(
      page.getByRole("list", { name: "Public character roster" })
        .getByRole("listitem").filter({ hasText: "Vivienne Blackwood" }),
    ).toContainText("Assigned to Alex Guest");
    stage = "stale host assignment submits old version";
    await staleAlexRow.getByRole("button", { name: "Save assignment" }).click();
    stage = "stale version is rejected";
    await expect(staleAlexRow.getByText("The party changed since this roster loaded. Refresh and retry."))
      .toContainText("The party changed since this roster loaded. Refresh and retry.");
    stage = "stale selection is retained";
    await expect(staleAlexRow.getByLabel("Assigned public character")).toHaveValue("margot");
    stage = "stale roster refresh is explained";
    await expect(staleAlexRow.getByText(/roster changed while you were editing/)).toBeVisible();
    await staleHostPage.unroute("**/sync");
    stage = "guest sees assigned public character live";
    await expect(guestPage.getByRole("heading", { name: "Vivienne Blackwood" })).toBeVisible({ timeout: 15000 });
    stage = "guest recovers from malformed snapshot";
    await guestPage.route(joinSync, (route) =>
      route.fulfill({ json: { memberships: "malformed" } }));
    await guestPage.getByRole("button", { name: "Refresh assignment" }).click();
    await expect(guestPage.getByText("Reconnecting to the lobby…")).toBeVisible();
    await expect(guestPage.getByRole("heading", { name: "Vivienne Blackwood" })).toBeVisible();
    await guestPage.unroute(joinSync);
    await guestPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(guestPage.getByText("Reconnecting to the lobby…")).toHaveCount(0);
    stage = "coalesced guest refresh keeps the in-flight sync and lets the follow-up win";
    const snapshot = await (await guestPage.request.get("/join/sync")).json();
    // The rendered lobby comes from the selected membership; the held response clears its assignment.
    expect(snapshot.selected?.assignedCharacterId).toBe("vivienne");
    snapshot.selected.assignedCharacterId = null;
    snapshot.selected.assignedCharacter = null;
    const barrier = () => { let open!: () => void; const done = new Promise<void>((resolve) => { open = resolve; }); return { done, open }; };
    const firstStarted = barrier(), firstReleased = barrier(), firstFinished = barrier();
    const secondStarted = barrier(), secondReleased = barrier();
    let intercepted = 0;
    let firstDelivered = false;
    await guestPage.route(joinSync, async (route) => {
      const index = ++intercepted;
      if (index === 1) {
        firstStarted.open();
        try {
          await firstReleased.done;
          // Fails if the held request was aborted: ordinary triggers must not cancel it.
          await route.fulfill({ json: snapshot });
          firstDelivered = true;
        } catch {
          firstDelivered = false;
        } finally {
          firstFinished.open();
        }
      } else if (index === 2) {
        secondStarted.open();
        await secondReleased.done;
        await route.continue();
      } else {
        await route.continue();
      }
    });
    await guestPage.getByRole("button", { name: "Refresh assignment" }).click();
    await firstStarted.done;
    // A second refresh while the first is in flight is coalesced into one follow-up.
    await guestPage.getByRole("button", { name: "Refresh assignment" }).click();
    firstReleased.open();
    await firstFinished.done;
    expect(firstDelivered).toBe(true);
    // The follow-up is held, so the held (older) response is what is rendered now.
    await secondStarted.done;
    await expect(guestPage.getByText("Waiting for the host to assign your character.")).toBeVisible();
    await expect(guestPage.getByRole("heading", { name: "Vivienne Blackwood" })).toHaveCount(0);
    expect(intercepted).toBe(2);
    const freshResponse = guestPage.waitForResponse((response) =>
      new URL(response.url()).pathname === "/join/sync" && response.status() === 200);
    secondReleased.open();
    await freshResponse;
    // The fresh canonical read restores the assignment.
    await expect(guestPage.getByRole("heading", { name: "Vivienne Blackwood" })).toBeVisible();
    expect(intercepted).toBe(2);
    await guestPage.unroute(joinSync);
    const guestPublicHtml = await guestPage.content();
    for (const privateMarker of ["is_murderer", "isMurderer", "privateDossier", "solution"]) {
      if (guestPublicHtml.includes(privateMarker)) throw new Error("Private marker in guest assignment view");
    }

    stage = "confirmed role reassignment and clearing";
    await guestPage.route(joinSync, (route) => route.abort());
    await alexRow.getByLabel("Assigned public character").selectOption("margot");
    await alexRow.getByLabel("I confirm changing or clearing this assigned character.").check();
    await alexRow.getByRole("button", { name: "Save assignment" }).click();
    await expect(alexRow.getByRole("status")).toContainText("Character assignment updated.");
    await expect(guestPage.getByText("Reconnecting to the lobby…")).toBeVisible({ timeout: 15000 });
    await guestPage.unroute(joinSync);
    await guestPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(guestPage.getByRole("heading", { name: "Margot Sinclair" })).toBeVisible({ timeout: 15000 });
    await expect(staleHostPage.getByRole("list", { name: "Public character roster" })
      .getByRole("listitem").filter({ hasText: "Margot Sinclair" }))
      .toContainText("Assigned to Alex Guest", { timeout: 15000 });
    await expect(staleAlexRow.getByLabel("Assigned public character")).toHaveValue("margot");
    await alexRow.getByLabel("Assigned public character").selectOption("");
    await alexRow.getByLabel("I confirm changing or clearing this assigned character.").check();
    await alexRow.getByRole("button", { name: "Save assignment" }).click();
    await expect(alexRow.getByRole("status")).toContainText("Character assignment updated.");
    await expect(guestPage.getByText("Waiting for the host to assign your character.")).toBeVisible({ timeout: 15000 });

    stage = "guest assignment privacy";
    const otherGuestPage = await makeGuest("Other Guest", code);
    await expect(otherGuestPage.getByText("Waiting for the host to assign your character.")).toBeVisible();
    const otherGuestHtml = await otherGuestPage.content();
    if (otherGuestHtml.includes("Margot Sinclair") || otherGuestHtml.includes("Vivienne Blackwood")) {
      throw new Error("Guest saw another participant's assigned character");
    }
    const guestSync = await otherGuestPage.request.get("/join/sync");
    const guestSyncText = await guestSync.text();
    expect(guestSync.ok()).toBe(true);
    expect(guestSyncText).not.toContain("Alex Guest");
    expect(guestSyncText).not.toContain(code);
    expect(guestSyncText).not.toContain("participants");

    stage = "guest session protected from host sign-in";
    await guestPage.goto("/host");
    const syncRequestsAfterLeaving = guestRequestUrls.filter((url) => new URL(url).pathname === "/join/sync").length;
    await guestPage.waitForTimeout(5500);
    expect(guestRequestUrls.filter((url) => new URL(url).pathname === "/join/sync").length).toBe(syncRequestsAfterLeaving);
    await expect(guestPage.getByRole("status")).toContainText("open host sign-in in a separate browser");
    await expect(guestPage.getByLabel("Email address")).toHaveCount(0);
    await guestPage.screenshot({
      path: testInfo.outputPath("guest-session-preserved.png"),
      fullPage: true,
    });
    const hostLoginContext = await newTestContext(browser, testInfo);
    guestContexts.push(hostLoginContext);
    const hostLoginPage = await hostLoginContext.newPage();
    const hostMagicLink = await requestMagicLink(hostLoginPage);
    const hostMagicUrl = new URL(hostMagicLink);
    await guestPage.goto(hostMagicUrl.href);
    await expect(guestPage).toHaveURL(/\/host\?auth=error$/);
    await expect(guestPage.getByRole("status")).toContainText("This browser already has an authenticated session");
    await guestPage.goto("/join");
    await expect(guestPage.getByText("Your display name: Alex Guest")).toBeVisible();

    await page.goto(partyPath);
    await alexRow.getByLabel("Assigned public character").selectOption("vivienne");
    await alexRow.getByRole("button", { name: "Save assignment" }).click();
    await expect(guestPage.getByRole("heading", { name: "Vivienne Blackwood" })).toBeVisible({ timeout: 15000 });
    await expect(otherGuestPage.getByRole("heading", { name: "Vivienne Blackwood" })).toHaveCount(0);
    stage = "host-assisted recovery initiation";
    await alexRow.getByLabel("I have deliberately confirmed this guest’s identity out of band.").check();
    stage = "host-assisted recovery submission";
    await alexRow.getByRole("button", { name: "Start guest recovery" }).click();
    stage = "host-assisted recovery credential";
    const recoveryToken = await alexRow.getByTestId("recovery-credential").textContent();
    if (!recoveryToken) throw new Error("Recovery credential unavailable");
    stage = "host-assisted recovery browser setup";
    const recoveryContexts = await Promise.all([
      newTestContext(browser, testInfo),
      newTestContext(browser, testInfo),
    ]);
    guestContexts.push(...recoveryContexts);
    const recoveryPages = await Promise.all(recoveryContexts.map((context) => context.newPage()));
    for (const recoveryPage of recoveryPages) {
      await recoveryPage.goto("/join");
      await expect(recoveryPage.getByLabel("Recovery credential")).toHaveCount(0);
      await expect(recoveryPage.locator('[data-test-turnstile="guest_join"]')).toHaveCount(1);
      await recoveryPage.getByRole("button", { name: "Lost access to your guest session? Recover it" }).click();
      await recoveryPage.getByLabel("Recovery credential").fill(recoveryToken);
    }
    stage = "host-assisted recovery widget ready";
    for (const recoveryPage of recoveryPages) {
      await expect(recoveryPage.locator('[data-test-turnstile="guest_join"]')).toHaveCount(0);
      await expect(recoveryPage.locator('[data-test-turnstile="guest_recovery"]')).toHaveCount(1);
      await expect(recoveryPage.getByRole("button", { name: "Recover membership" })).toBeEnabled();
    }
    stage = "host-assisted recovery challenge and submission";
    await Promise.all(recoveryPages.map((recoveryPage) =>
      verifiedSubmit(recoveryPage, "Recover membership")));
    stage = "host-assisted recovery single-use outcome";
    await expect.poll(async () => {
      const outcomes = await Promise.all(recoveryPages.map(async (recoveryPage) => ({
        recovered: await recoveryPage.getByText("Your display name: Alex Guest").count(),
        rejected: await recoveryPage.getByText("Recovery could not be confirmed. Check your party access or ask the host for help before requesting another credential.").count(),
      })));
      return outcomes.reduce((sum, outcome) => sum + outcome.recovered, 0) === 1 &&
        outcomes.reduce((sum, outcome) => sum + outcome.rejected, 0) === 1;
    }).toBe(true);
    const recoveredPage = await recoveryPages[0].getByText("Your display name: Alex Guest").count() === 1
      ? recoveryPages[0] : recoveryPages[1];
    await expect(recoveredPage.getByRole("heading", { name: "Vivienne Blackwood" })).toBeVisible();
    stage = "host-assisted recovery old principal isolation";
    await expect(guestPage.getByText("This browser no longer has access to that lobby. Ask the host for help.")).toBeVisible({ timeout: 15000 });
    await expect(guestPage.getByLabel("Eight-character invitation code")).toBeVisible();
    await guestPage.getByLabel("Eight-character invitation code").fill(code);
    await guestPage.getByLabel("Your display name").fill("Alex Guest");
    await verifiedSubmit(guestPage, "Join party");
    await expect(guestPage.getByText("That invitation could not be used. Check the code or ask the host for help.")).toBeVisible();

    stage = "confirmed host removal and fresh replacement identity";
    await page.goto(partyPath);
    const recoveredRow = page.getByRole("listitem").filter({ has: page.getByText("Alex Guest", { exact: true }) });
    await recoveredRow.getByLabel("I confirm removing this participant before the game starts.").check();
    await recoveredRow.getByRole("button", { name: "Remove participant" }).click();
    await expect(page.getByRole("heading", { name: "Players (1/8)" })).toBeVisible();
    await expect(recoveredPage.getByText("This browser no longer has access to that lobby. Ask the host for help.")).toBeVisible({ timeout: 15000 });
    await recoveredPage.getByLabel("Eight-character invitation code").fill(code);
    await recoveredPage.getByLabel("Your display name").fill("Alex Guest");
    await verifiedSubmit(recoveredPage, "Join party");
    await expect(recoveredPage.getByText("That invitation could not be used. Check the code or ask the host for help.")).toBeVisible();
    const replacementPage = await makeGuest("Replacement", code);
    await expect(replacementPage.getByText("Your display name: Replacement")).toBeVisible();

    stage = "atomic last-slot concurrent admission";
    const fillers = [];
    for (let index = 1; index <= 5; index++) {
      fillers.push(await makeGuest(`Guest ${index}`, code));
    }
    const finalOneContext = await newTestContext(browser, testInfo);
    const finalTwoContext = await newTestContext(browser, testInfo);
    guestContexts.push(finalOneContext, finalTwoContext);
    const finalOne = await finalOneContext.newPage();
    const finalTwo = await finalTwoContext.newPage();
    for (const finalPage of [finalOne, finalTwo]) {
      await finalPage.goto("/join");
      await finalPage.getByLabel("Eight-character invitation code").fill(code);
      await finalPage.getByLabel("Your display name").fill("Last slot");
    }
    await Promise.all([
      verifiedSubmit(finalOne, "Join party"),
      verifiedSubmit(finalTwo, "Join party"),
    ]);
    await expect.poll(async () => {
      admissionOutcomes = await Promise.all([finalOne, finalTwo].map(admissionCategory));
      return admissionOutcomes.filter((value) => value === "joined").length === 1 &&
        admissionOutcomes.filter((value) => value === "full").length === 1;
    }, { timeout: 15_000 }).toBe(true);
    await page.goto(partyPath);
    await expect(page.getByRole("heading", { name: "Players (8/8)" })).toBeVisible();

    stage = "sign-out";
    await page.goto("/host");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByLabel("Email address")).toBeVisible();
    await page.goto(partyPath);
    await expect(page.getByLabel("Email address")).toBeVisible();
  } catch {
    // Playwright errors may contain URLs or DOM text; retain only a safe stage.
    throw new Error(`Local integration failed at: ${stage}${admissionOutcomes.length ? `; outcomes=${admissionOutcomes.join(",")}` : ""}`);
  } finally {
    await Promise.all(guestContexts.map((context) => context.close()));
  }
});
