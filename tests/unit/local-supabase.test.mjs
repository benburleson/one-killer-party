import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { localEnvironment, options, setupFailureCategory } from "../../scripts/local-supabase.mjs";

const status = {
  API_URL: "http://127.0.0.1:54321",
  DB_URL: "postgresql://postgres@127.0.0.1:54322/postgres",
  ANON_KEY: "local-anon",
  SERVICE_ROLE_KEY: "local-service",
};

test("local setup refuses remote targets and unsafe credential exports", () => {
  assert.equal(localEnvironment(status).PLAYWRIGHT_LOCAL_SUPABASE, "1");
  for (const patch of [
    { API_URL: "https://example.supabase.co" },
    { DB_URL: "postgresql://postgres@example.test:54322/postgres" },
    { ANON_KEY: "local\nEVIL=1" },
    { SERVICE_ROLE_KEY: "" },
  ]) assert.throws(() => localEnvironment({ ...status, ...patch }));
});

test("rejected preflight never acquires or cleans up a local stack", () => {
  const result = spawnSync(process.execPath, [
    new URL("../../scripts/local-supabase.mjs", import.meta.url).pathname, "browser",
  ], {
    env: { ...process.env, APP_URL: "https://example.test" },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /remote application configuration refused/);
  assert.doesNotMatch(result.stdout + result.stderr, /Cleanup|starting disposable/);
});

test("repeatability is explicit, bounded and cannot turn into blanket retries", () => {
  assert.deepEqual(options(["browser", "--runs=3", "--", "-g", "My Character"]), {
    mode: "browser", runs: 3, reuse: false, browserArgs: ["-g", "My Character"],
  });
  for (const argv of [
    ["browser", "--runs=4"], ["browser", "--", "--retries=3"],
    ["browser", "--", "--workers=4"], ["database", "--runs=3"], ["remote"],
  ]) assert.throws(() => options(argv));
});

test("setup failures report only allowlisted categories", () => {
  assert.equal(setupFailureCategory("Error: toomanyrequests: secret-token-abc"), "image-pull-rate-limited");
  assert.equal(setupFailureCategory("Bind for 0.0.0.0:54322 failed: port is already allocated"), "port-conflict");
  assert.equal(setupFailureCategory("container is unhealthy"), "service-health-timeout");
  assert.equal(setupFailureCategory("Cannot connect to the Docker daemon"), "docker-unavailable");
  assert.equal(setupFailureCategory("******host failed"), "unclassified");
  assert.equal(setupFailureCategory(undefined), "unclassified");
});
