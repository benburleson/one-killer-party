import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import {
  assertStartupPortsAvailable, localEnvironment, mergeReservedPorts, options,
  probeTcpPort, setupFailureCategory, startupBindPorts, startupPorts,
} from "../../scripts/local-supabase.mjs";

const script = fileURLToPath(new URL("../../scripts/local-supabase.mjs", import.meta.url));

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
    script, "browser",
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
    mode: "browser", runs: 3, reuse: false, browserArgs: ["-g", "My Character"], startEnabled: false,
  });
  assert.deepEqual(options(["browser", "--reuse", "--start-enabled"]), {
    mode: "browser", runs: 1, reuse: true, browserArgs: [], startEnabled: true,
  });
  for (const argv of [
    ["browser", "--runs=4"], ["browser", "--", "--retries=3"],
    ["browser", "--", "--workers=4"], ["database", "--runs=3"], ["remote"],
    ["database", "--start-enabled"], ["prepare", "--start-enabled"], ["browser", "--start-enabled=true"],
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

test("startup port set matches the enabled published endpoints, including mail UI", () => {
  const config = readFileSync(new URL("../../supabase/config.toml", import.meta.url), "utf8");
  const ports = {};
  for (const [section, key, service] of [
    ["api", "port", "api"], ["db", "port", "database"], ["studio", "port", "studio"],
    ["local_smtp", "port", "mail-ui"], ["analytics", "port", "analytics"],
    ["edge_runtime", "inspector_port", "edge-inspector"],
  ]) {
    const body = config.split(`\n[${section}]\n`)[1].split(/\n\[/)[0];
    if (section !== "db") assert.match(body, /^enabled = true$/m);
    ports[body.match(new RegExp(`^${key} = (\\d+)$`, "m"))[1]] = service;
  }
  assert.deepEqual(startupPorts, ports);
  assert.match(config, /\[db.pooler\]\nenabled = false/);
  assert.doesNotMatch(config, /^(smtp_port|pop3_port) =/m);
});

test("preflight checks both address families and emits only configured port details", async () => {
  const seen = [];
  await assert.rejects(assertStartupPortsAvailable(async (port, host) => {
    seen.push([port, host]);
    if (port === 54324 && host === "::") return "EADDRINUSE";
    if (port === 54321 && host === "0.0.0.0") return "EADDRINUSE";
    return "available";
  }), { message: "Setup: TCP port preflight failed (category: port-conflict; busy: api=54321, mail-ui=54324)" });
  assert.deepEqual(seen, Object.keys(startupPorts).flatMap(port => [
    [Number(port), "0.0.0.0"], [Number(port), "::"],
  ]));
  await assertStartupPortsAvailable(async (_port, host) => host === "::" ? "EAFNOSUPPORT" : "available");
  await assert.rejects(assertStartupPortsAvailable(async port =>
    port === 54322 ? "synthetic sensitive probe error" : "available"),
  { message: "Setup: TCP port preflight failed (category: port-probe-unavailable; unchecked: database=54322)" });
});

test("TCP probing reports an occupied socket without touching its listener", async () => {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  try {
    assert.equal(await probeTcpPort(port, "0.0.0.0"), "EADDRINUSE");
    assert.equal(listener.listening, true);
  } finally {
    await new Promise(resolve => listener.close(resolve));
  }
  assert.equal(await probeTcpPort(port, "0.0.0.0"), "available");
});

test("prepare fails on a busy port without running start, reset or stop", () => {
  // Stub sockets and child processes in a fresh Node process; never touch Docker.
  const mocks = `
    import childProcess from "node:child_process";
    import net from "node:net";
    import { EventEmitter } from "node:events";
    import { syncBuiltinESMExports } from "node:module";
    childProcess.spawnSync = (command, args) => {
      process.stdout.write("mock command: " + [command, ...args].join(" ") + "\\n");
      return { status: 0 };
    };
    net.createServer = () => Object.assign(new EventEmitter(), {
      listen({port, host}, callback) {
        queueMicrotask(() => port === 54324 && host === "0.0.0.0"
          ? this.emit("error", {code: "EADDRINUSE"})
          : callback());
      },
      close(callback) { callback(); },
    });
    syncBuiltinESMExports();
  `;
  const result = spawnSync(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(mocks)}`, script, "prepare",
  ], {
    env: { ...process.env, APP_URL: "", NEXT_PUBLIC_SUPABASE_URL: "" },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout.trim(), "mock command: docker info");
  assert.equal(result.stderr.trim(), "Setup: TCP port preflight failed (category: port-conflict; busy: mail-ui=54324)");
});

test("only explicit bind errors yield allowlisted ports and normal retry output is not a bind error", () => {
  const retry = "Retrying after 2s: mirror/image:54322";
  const transient = "Retrying after 4s: Bind for 0.0.0.0:54324 failed: port is already allocated";
  const actual = [
    "Error response from daemon: Bind for 0.0.0.0:54322 failed: port is already allocated",
    "Error: listen tcp [::]:8083: bind: address already in use",
    "Error: listen failed for host TCP port 54323: address in use",
    "Error: port 54322 is already in use",
    "Error: Bind for 10.1.1.1:23456 failed: port is already allocated",
    "secret-token-abc url=postgres://secret@127.0.0.1:54321 address already in use",
  ].join("\n");
  assert.equal(setupFailureCategory(`${retry}\n${transient}\nfailed to pull image`), "image-pull-failed");
  assert.equal(startupBindPorts(`${retry}\n${transient}`), "");
  assert.equal(setupFailureCategory(`Rate limit exceeded; Retrying in 2s\n${actual}`), "port-conflict");
  assert.equal(startupBindPorts(actual), "edge-inspector=8083, database=54322, studio=54323");
  assert.equal(startupBindPorts("address already in use"), "");
});

test("CI reservations preserve existing ranges and add only missing startup ports", () => {
  assert.equal(mergeReservedPorts("\n"), "8083,54321,54322,54323,54324,54327");
  assert.equal(mergeReservedPorts("1000-1010,8083,54320-54324,65535\n"), "1000-1010,8083,54320-54324,65535,54327");
  assert.equal(mergeReservedPorts("8080-8100,54320-54330\n"), "8080-8100,54320-54330");
  assert.throws(() => mergeReservedPorts("65537"));
  assert.throws(() => mergeReservedPorts("54327-54321"));
  const result = spawnSync(process.execPath, [script, "reserve-ci-ports"], {
    env: { ...process.env, RUNNER_ENVIRONMENT: "self-hosted" },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /reservation requires a GitHub-hosted Linux runner/);
});
