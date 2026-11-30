import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("../../scripts/publish-mystery.mjs", import.meta.url));

// Node 22 releases before type stripping was unflagged (e.g. 22.16 in the dev
// container) print exactly this diagnostic, plus Node's one-time trace hint,
// before any program output. Later releases print nothing. Tolerate only this
// exact leading block; any other warning or output still fails the assertion.
const typeStrippingWarning = new RegExp(
  "^\\(node:\\d+\\) ExperimentalWarning: Type Stripping is an experimental feature " +
    "and might change at any time\\r?\\n" +
    "\\(Use `node --trace-warnings \\.\\.\\.` to show where the warning was created\\)\\r?\\n",
);

test("publisher rejects production and implicit targets before reading credentials", () => {
  for (const args of [
    ["--target", "production"],
    [],
  ]) {
    const result = spawnSync(process.execPath, [
      // Specific warning code (not a category) emitted on Node 22.16 when the
      // publisher imports .ts sources without a package "type" field.
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--experimental-strip-types",
      script,
      ...args,
    ], {
      encoding: "utf8",
      env: {
        ...process.env,
        SUPABASE_URL: "https://production.example.invalid",
        SUPABASE_ANON_KEY: "synthetic-anon-key",
        SUPABASE_JWT_SECRET: "synthetic-signing-secret",
      },
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr.replace(typeStrippingWarning, ""), /^INVALID_ARGUMENTS\r?\n$/);
    // Scan the original, unfiltered output for credential leakage.
    assert.doesNotMatch(result.stdout + result.stderr, /synthetic|production\.example/);
  }
});
