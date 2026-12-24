import { writeFile } from "node:fs/promises";
import { test, type BrowserContext, type Page, type TestInfo } from "@playwright/test";

// Local failure diagnostics for the browser integration suite. Records only categories:
// error names and truncated messages, console message counts by type, and request
// method/path/status. No headers, bodies, query strings, cookies or storage.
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

function path(url: string) {
  try { return new URL(url).pathname; } catch { return "(invalid url)"; }
}

function watchPage(page: Page) {
  const record = current();
  const id = ++record.pages;
  const add = (kind: string, detail: string) =>
    record.entries.push({ at: Date.now() - record.start, page: id, kind, detail: detail.slice(0, 200) });
  add("page", "opened");
  page.on("pageerror", (error) => add("pageerror", `${error.name}: ${error.message}`));
  page.on("console", (message) => { record.console[message.type()] = (record.console[message.type()] ?? 0) + 1; });
  page.on("requestfailed", (request) =>
    add("requestfailed", `${request.method()} ${path(request.url())} ${request.failure()?.errorText ?? ""}`));
  page.on("response", (response) => {
    if (response.status() >= 500) add("response", `${response.request().method()} ${path(response.url())} ${response.status()}`);
  });
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) add("navigated", path(frame.url())); });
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
// eslint-disable-next-line no-empty-pattern
export async function writeDiagnostics({}, testInfo: TestInfo) {
  const record = records.get(testInfo);
  if (process.env.CI || !record || testInfo.status === testInfo.expectedStatus) return;
  await writeFile(testInfo.outputPath("diagnostics.json"),
    JSON.stringify({ status: testInfo.status, console: record.console, entries: record.entries }, null, 2));
}
