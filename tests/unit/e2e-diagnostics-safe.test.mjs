import assert from "node:assert/strict";
import test from "node:test";
import { safeErrorName, safeFailure, safeMethod, safeRoute } from "../e2e/diagnostics-safe.ts";

// Sentinels stand in for values that must never reach local diagnostics.json (#90).
const SENTINELS = [
  "3f2504e0-4f89-11d3-9a0c-0305e82c3301",
  "eyJhbGciOiJIUzI1NiJ9.sentinel.sig",
  "invite-SENTINELCODE",
  "sentinel@example.test",
  "tok_sentinel_123",
  "private-sentinel",
  "sentinel",
  "alice-sentinel-smith",
];

test("route templates keep fixed words only", () => {
  assert.equal(safeRoute("http://127.0.0.1:3000/host"), "/host");
  assert.equal(safeRoute("http://127.0.0.1:54321/auth/v1/health"), "/auth/v1/health");
  assert.equal(safeRoute("http://127.0.0.1:3000/_next/static/chunks/0x3zgld0yn029.js"), "/_next/static/chunks/:value");
  assert.equal(safeRoute("http://127.0.0.1:3000/host/3f2504e0-4f89-11d3-9a0c-0305e82c3301"), "/host/:value");
  assert.equal(safeRoute("http://127.0.0.1:3000/host/alice"), "/host/:value");
  assert.equal(safeRoute("http://127.0.0.1:3000/join/private-code"), "/join/:value");
  assert.equal(safeRoute("not a url"), "(invalid url)");
});

test("sentinel values never survive normalization", () => {
  for (const value of SENTINELS) {
    const outputs = [
      safeRoute(`http://127.0.0.1:3000/join/${encodeURIComponent(value)}?token=${value}#${value}`),
      safeRoute(`http://127.0.0.1:54321/auth/v1/verify?token=${value}&type=magiclink`),
      safeRoute(`http://127.0.0.1:3000/host/${value}`),
      safeRoute(`http://127.0.0.1:3000/api/lobby/${value}/sync`),
      safeRoute(`http://127.0.0.1:3000/${value}`),
      safeErrorName(`${value}`), safeErrorName(`TypeError: ${value}`),
      safeFailure(`net::ERR_FAILED ${value}`), safeFailure(value),
      safeMethod(value),
    ];
    for (const output of outputs) assert.ok(!output.includes(value) && !/sentinel/i.test(output), output);
  }
});

test("allowlisted categories pass through", () => {
  assert.equal(safeErrorName("TypeError"), "TypeError");
  assert.equal(safeFailure("net::ERR_NETWORK_CHANGED"), "net::ERR_NETWORK_CHANGED");
  assert.equal(safeMethod("POST"), "POST");
});
