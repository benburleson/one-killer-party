import { execFileSync } from "node:child_process";
import { expect, test, type BrowserContext } from "@playwright/test";
import { SYNTHETIC_SENTINELS } from "../unit/fixtures/synthetic-mystery-package.mjs";
import { writeDiagnostics } from "./diagnostics";
import { isolateLocalRateLimits } from "./local-isolation";
import { clearActiveMystery, readyActOneLobby, syntheticFixture, testContext } from "./act-one-fixture";

// Runs only in the gate-enabled projects, against a disposable local stack
// whose app server was started with GAME_START_ENABLED=true (see
// `npm run local:supabase -- browser --start-enabled`).
test.beforeEach(isolateLocalRateLimits);
test.afterEach(writeDiagnostics);

function partyRow(partyId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(partyId)) throw new Error("Invalid party id");
  const [status, version, startedAt] = execFileSync("docker", [
    "exec", "supabase_db_one-killer-party", "psql", "-X", "-At", "-F", "|", "-v", "ON_ERROR_STOP=1",
    "-U", "postgres", "-d", "postgres", "-c",
    `SELECT status, version, phase_started_at IS NOT NULL FROM public.parties WHERE id = '${partyId}'`,
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("|");
  return { status, version: Number(version), started: startedAt === "t" };
}

test("an enabled deployment starts Act I through the confirmed host action", async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  expect(process.env.GAME_START_ENABLED, "gate-enabled suite needs the enabled disposable stack").toBe("true");
  const contexts: BrowserContext[] = [];
  const mobile = testInfo.project.name === "gate-enabled-mobile";
  const { fixture, characters } = await syntheticFixture();
  try {
    const hostContext = await testContext(browser, mobile);
    contexts.push(hostContext);
    const host = await hostContext.newPage();
    const { partyId, readiness, guests } = await readyActOneLobby(host, browser, mobile, contexts, characters);
    const before = partyRow(partyId);
    expect(before).toMatchObject({ status: "LOBBY", started: false });

    // The gate is on, but nothing starts without a deliberate, confirmed review.
    await expect(readiness.getByText("Starting is turned off for this deployment.", { exact: false })).toHaveCount(0);
    await readiness.getByRole("button", { name: "Review start" }).click();
    const start = readiness.getByRole("button", { name: "Start party" });
    await expect(start).toBeDisabled();
    await readiness.getByRole("button", { name: "Cancel" }).click();
    await expect(start).toHaveCount(0);
    expect(partyRow(partyId)).toEqual(before);

    await readiness.getByRole("button", { name: "Review start" }).click();
    await readiness.getByLabel("I understand that starting Act I cannot be undone.").check();
    await expect(start).toBeEnabled();
    await start.click();

    // Host and guests reach Act I without a manual reload; the start committed exactly once.
    const act = host.getByRole("region", { name: "Act I" });
    await expect(act.getByRole("heading", { name: "Public announcements" })).toBeVisible({ timeout: 20_000 });
    await expect(act.getByText(fixture.publicEvents[0].script, { exact: true })).toBeVisible();
    await expect(act.getByText(fixture.publicEvents[1].script, { exact: true })).toHaveCount(0);
    expect(partyRow(partyId)).toEqual({ status: "ACT_1", version: before.version + 1, started: true });
    for (const guest of guests) {
      await expect(guest.getByRole("region", { name: "Act I" })
        .getByText(fixture.publicEvents[0].script, { exact: true })).toBeVisible({ timeout: 20_000 });
    }

    // Admission is closed and the start cannot be repeated.
    await expect(host.getByRole("button", { name: "Save assignment" })).toHaveCount(0);
    await expect(host.getByRole("button", { name: "Rotate invite" })).toHaveCount(0);
    await expect(host.getByRole("button", { name: "Review start" })).toHaveCount(0);
    await expect(host.getByRole("button", { name: "Start party" })).toHaveCount(0);

    // A guest reload resumes Act I; no private content is rendered unasked.
    await guests[0].reload();
    await expect(guests[0].getByRole("region", { name: "Act I" })
      .getByText(fixture.publicEvents[0].script, { exact: true })).toBeVisible({ timeout: 20_000 });
    for (const page of [host, guests[0]]) {
      const html = await page.content();
      for (const marker of [...Object.values(SYNTHETIC_SENTINELS), "PRIVATE-HOST-ACT-ONE"]) {
        expect(html).not.toContain(marker);
      }
    }
    expect(partyRow(partyId)).toEqual({ status: "ACT_1", version: before.version + 1, started: true });
  } finally {
    clearActiveMystery();
    for (const context of contexts) await context.close().catch(() => {});
  }
});
