import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";

test("production fonts use a pinned local package with distributed license", () => {
  const layout = readFileSync(new URL("../../src/app/layout.tsx", import.meta.url), "utf8");
  const packageJson = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  assert.doesNotMatch(layout, /next\/font\/google/);
  assert.match(layout, /geist\/font\/sans/);
  assert.match(layout, /geist\/font\/mono/);
  assert.match(packageJson.dependencies.geist, /^\d+\.\d+\.\d+$/);
  const license = readFileSync(new URL("../../public/licenses/geist-OFL.txt", import.meta.url), "utf8");
  assert.equal(license, readFileSync(new URL("../../node_modules/geist/LICENSE.txt", import.meta.url), "utf8"));
  assert.match(license, /Copyright \(c\) 2023 Vercel/);
});
