import { writeFile } from "node:fs/promises";
import { test, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { safeErrorName, safeFailure, safeMethod, safeRoute } from "./diagnostics-safe";

// Local failure diagnostics for the browser integration suite. Records only allowlisted
// categories: error names (no messages), console message counts by type, request method,
// route template, Chromium network error code and status. No messages, URL values, headers,
// bodies, query strings, fragments, cookies or storage (see diagnostics-safe.ts).
// Written to the test's own output directory on failure, never in CI (whose artifact
// allowlist is unchanged) and never to stdout.

type Entry = { at: number; page: number; kind: string; detail: string };
const records = new WeakMap<TestInfo, { start: number; pages: number; entries: Entry[]; console: Record<string, number> }>();

function current() {
  const info = test.info();
  let record = records.get(info);
  if (!record) {
    record = { start: Date.now(), pages: 0, entries: [], console: {} };
    records.set(info, record);
  }
  return record;
}

function watchPage(page: Page) {
  const record = current();
  const id = ++record.pages;
  const add = (kind: string, detail: string) =>
    record.entries.push({ at: Date.now() - record.start, page: id, kind, detail });
  add("page", "opened");
  page.on("pageerror", (error) => add("pageerror", safeErrorName(error.name)));
  page.on("console", (message) => {
    const type = /^[a-z]{1,16}$/.test(message.type()) ? message.type() : "other";
    record.console[type] = (record.console[type] ?? 0) + 1;
  });
  page.on("requestfailed", (request) =>
    add("requestfailed", `${safeMethod(request.method())} ${safeRoute(request.url())} ${safeFailure(request.failure()?.errorText)}`));
  page.on("response", (response) => {
    if (response.status() >= 500) add("response", `${safeMethod(response.request().method())} ${safeRoute(response.url())} ${response.status()}`);
  });
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) add("navigated", safeRoute(frame.url())); });
  page.on("crash", () => add("crash", "page crashed"));
  page.on("close", () => add("page", "closed"));
}

export function watchDiagnostics(context: BrowserContext) {
  if (process.env.CI) return context;
  context.pages().forEach(watchPage);
  context.on("page", watchPage);
  return context;
}

// Playwright requires hook fixtures to be destructured; this hook uses none.
export async function writeDiagnostics({}, testInfo: TestInfo) {
  const record = records.get(testInfo);
  if (process.env.CI || !record || testInfo.status === testInfo.expectedStatus) return;
  await writeFile(testInfo.outputPath("diagnostics.json"),
    JSON.stringify({ status: testInfo.status, console: record.console, entries: record.entries }, null, 2));
}
