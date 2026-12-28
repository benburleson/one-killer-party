import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
// Host TCP endpoints enabled for `start` in supabase/config.toml.
export const startupPorts = Object.freeze({
  8083: "edge-inspector",
  54321: "api",
  54322: "database",
  54323: "studio",
  54324: "mail-ui",
  54327: "analytics",
});
const reservedPortsPath = "/proc/sys/net/ipv4/ip_local_reserved_ports";

export function localEnvironment(status) {
  if (status.API_URL !== "http://127.0.0.1:54321" ||
      !/^postgres(?:ql)?:\/\/[^@]+@127\.0\.0\.1:54322\/postgres$/.test(status.DB_URL) ||
      ![status.ANON_KEY, status.SERVICE_ROLE_KEY].every(value =>
        typeof value === "string" && /^[A-Za-z0-9._-]+$/.test(value))) {
    throw new Error("Unexpected disposable local Supabase status");
  }
  return {
    APP_URL: "http://127.0.0.1:3000",
    NEXT_PUBLIC_SUPABASE_URL: status.API_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: status.ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
    PLAYWRIGHT_LOCAL_SUPABASE: "1",
    NEXT_PUBLIC_TURNSTILE_SITEKEY: "1x00000000000000000000AA",
  };
}

function environment() {
  try {
    return localEnvironment(JSON.parse(execFileSync("npx", ["supabase", "status", "-o", "json"], {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000,
    })));
  } catch {
    throw new Error("Setup: disposable local Supabase status unavailable or unexpected");
  }
}

const bindFailure = /\b(?:EADDRINUSE|address already in use|port (?:is )?already (?:allocated|in use)|port \d+ (?:is )?already in use|listen failed for host tcp port[^\n]*address in use)\b/i;
const failureLines = output => String(output ?? "").split(/[\r\n]/).filter(line => !/^\s*Retrying\b/i.test(line));

export function setupFailureCategory(output) {
  const text = failureLines(output).join("\n");
  if (bindFailure.test(text)) return "port-conflict";
  if (/toomanyrequests|rate limit/i.test(text)) return "image-pull-rate-limited";
  if (/unhealthy|health check|timed out|timeout/i.test(text)) return "service-health-timeout";
  if (/cannot connect to the docker daemon|docker daemon/i.test(text)) return "docker-unavailable";
  if (/pull access denied|manifest unknown|failed to pull|error pulling/i.test(text)) return "image-pull-failed";
  return "unclassified";
}

function portDetails(ports) {
  return Object.entries(startupPorts)
    .filter(([port]) => ports.has(Number(port)))
    .map(([port, service]) => `${service}=${port}`).join(", ");
}

export function startupBindPorts(output) {
  const ports = new Set();
  for (const line of failureLines(output)) {
    if (!bindFailure.test(line)) continue;
    const port = line.match(/\bBind for (?:[0-9a-f:.]+|\[[0-9a-f:]+\]):(\d{1,5}) failed: port is already allocated\b/i)?.[1] ??
      line.match(/\b(?:listen tcp|failed to bind host port) (?:[0-9a-f:.]+|\[[0-9a-f:]+\]):(\d{1,5})(?:\/tcp)?:.*\baddress already in use\b/i)?.[1] ??
      line.match(/\blisten failed for host tcp port (\d{1,5})(?=[:\s]).*\baddress (?:already )?in use\b/i)?.[1] ??
      line.match(/\bport (\d{1,5}) (?:is )?already in use\b/i)?.[1];
    if (Object.hasOwn(startupPorts, port)) ports.add(Number(port));
  }
  return portDetails(ports);
}

export function probeTcpPort(port, host) {
  return new Promise(resolve => {
    const server = createServer(socket => socket.destroy());
    server.once("error", error => resolve(error.code));
    server.listen({ host, port, exclusive: true, ipv6Only: host === "::" }, () => {
      server.close(() => resolve("available"));
    });
  });
}

export async function assertStartupPortsAvailable(probe = probeTcpPort) {
  const busy = new Set();
  const unchecked = new Set();
  for (const port of Object.keys(startupPorts).map(Number)) {
    for (const host of ["0.0.0.0", "::"]) {
      const state = await probe(port, host);
      if (state === "EADDRINUSE") busy.add(port);
      else if (state !== "available" &&
        !(host === "::" && ["EAFNOSUPPORT", "EADDRNOTAVAIL"].includes(state))) unchecked.add(port);
    }
  }
  if (busy.size) throw new Error(`Setup: TCP port preflight failed (category: port-conflict; busy: ${portDetails(busy)})`);
  if (unchecked.size) throw new Error(`Setup: TCP port preflight failed (category: port-probe-unavailable; unchecked: ${portDetails(unchecked)})`);
}

export function mergeReservedPorts(current) {
  const existing = current.trim();
  const ranges = existing ? existing.split(",").map(value => {
    const match = /^([1-9]\d{0,4})(?:-([1-9]\d{0,4}))?$/.exec(value);
    if (!match) throw new Error("Unexpected reserved TCP port format");
    const lower = Number(match[1]);
    const upper = Number(match[2] ?? match[1]);
    if (upper < lower || upper > 65535) throw new Error("Unexpected reserved TCP port range");
    return [lower, upper];
  }) : [];
  const missing = Object.keys(startupPorts).map(Number)
    .filter(port => !ranges.some(([from, to]) => from <= port && port <= to));
  return [existing, ...missing].filter(Boolean).join(",");
}

function reserveCiPorts() {
  if (process.platform !== "linux" || process.env.GITHUB_ACTIONS !== "true" ||
      process.env.RUNNER_ENVIRONMENT !== "github-hosted") {
    throw new Error("Setup: TCP port reservation requires a GitHub-hosted Linux runner");
  }
  try {
    const current = readFileSync(reservedPortsPath, "utf8").trim();
    const next = mergeReservedPorts(current);
    if (next !== current) {
      const result = spawnSync("sudo", ["-n", "sysctl", "-q", "-w", `net.ipv4.ip_local_reserved_ports=${next}`], {
        stdio: "ignore", timeout: 5_000,
      });
      if (result.error || result.status !== 0) throw new Error("TCP port reservation unavailable");
      const applied = readFileSync(reservedPortsPath, "utf8").trim();
      if (mergeReservedPorts(applied) !== applied) throw new Error("TCP port reservation unavailable");
    }
    console.log("Setup: hosted runner startup TCP ports reserved against ephemeral allocation");
  } catch {
    console.log("Setup: hosted runner TCP reservation unavailable; startup will use port preflight");
  }
}

function run(command, args, env = process.env, quiet = false) {
  const result = spawnSync(command, args, {
    cwd: root, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error || result.status !== 0) {
    const output = quiet ? `${result.stdout ?? ""}\n${result.stderr ?? ""}` : "";
    const category = quiet ? setupFailureCategory(output) : "see output above";
    const ports = category === "port-conflict" && command === "npx" &&
      args[0] === "supabase" && args[1] === "start" ? startupBindPorts(output) : "";
    throw new Error(`Operation failed: ${command} ${args.join(" ")} (category: ${category}; raw setup output suppressed when applicable${ports ? `; reported bind: ${ports}` : ""})`);
  }
}

async function prepare(acquire) {
  if (process.env.APP_URL && process.env.APP_URL !== "http://127.0.0.1:3000" ||
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_URL !== "http://127.0.0.1:54321") {
    throw new Error("Setup: remote application configuration refused");
  }
  run("docker", ["info"], process.env, true);
  await assertStartupPortsAvailable();
  acquire();
  console.log("Setup: starting disposable Supabase (local only)");
  run("npx", ["supabase", "start"], process.env, true);
  environment();
  console.log("Setup: resetting disposable local database");
  run("npx", ["supabase", "db", "reset", "--local", "--no-seed"], process.env, true);
  return environment();
}

function stop() {
  run("npx", ["supabase", "stop", "--project-id", "one-killer-party", "--no-backup"], process.env, true);
  console.log("Cleanup: disposable Supabase stopped; volumes removed");
}

export function options(argv) {
  const [mode, ...flags] = argv;
  if (!["prepare", "environment", "database", "browser", "stop", "reserve-ci-ports"].includes(mode)) {
    throw new Error("Expected prepare, environment, database, browser, stop or reserve-ci-ports");
  }
  const separator = flags.indexOf("--");
  const own = separator < 0 ? flags : flags.slice(0, separator);
  const browserArgs = separator < 0 ? [] : flags.slice(separator + 1);
  if (own.some(flag => !["--reuse", "--runs=1", "--runs=3", "--start-enabled"].includes(flag)) ||
      !["database", "browser"].includes(mode) && own.length ||
      mode !== "browser" && (browserArgs.length || own.some(flag => flag.startsWith("--runs=") || flag === "--start-enabled")) ||
      browserArgs.length && (browserArgs.length !== 2 || !["-g", "--grep"].includes(browserArgs[0]))) {
    throw new Error("Unsupported local validation options");
  }
  return {
    mode, reuse: own.includes("--reuse"), runs: own.includes("--runs=3") ? 3 : 1, browserArgs,
    startEnabled: own.includes("--start-enabled"),
  };
}

export async function main(argv) {
  const { mode, reuse, runs, browserArgs, startEnabled } = options(argv);
  if (mode === "stop") return stop();
  if (mode === "reserve-ci-ports") return reserveCiPorts();
  if (mode === "environment") {
    if (!process.env.GITHUB_ENV) throw new Error("Environment export requires GITHUB_ENV");
    const env = environment();
    for (const key of ["NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"]) {
      console.log(`::add-mask::${env[key]}`);
    }
    appendFileSync(process.env.GITHUB_ENV, Object.entries(env).map(([key, value]) => `${key}=${value}\n`).join(""));
    return;
  }
  let ownsStack = false;
  try {
    const local = reuse ? environment() : await prepare(() => { ownsStack = true; });
    const env = { ...process.env, ...local };
    // The start release gate is never inherited: it is off unless this run explicitly enables it.
    delete env.GAME_START_ENABLED;
    if (startEnabled) env.GAME_START_ENABLED = "true";
    if (mode === "prepare") return;
    if (mode === "database") {
      run("npx", ["supabase", "test", "db", "--local"], env);
      run("npm", ["run", "test:integration:mystery"], env);
      run("npm", ["run", "test:integration:active"], env);
    } else {
      run("npm", ["run", "build"], env);
      for (let index = 1; index <= runs; index++) {
        console.log(`Browser validation: run ${index}/${runs}; ${index === 1 && ownsStack ? "clean setup" : "stack reuse"}; no retries`);
        const projects = startEnabled
          ? ["--project=gate-enabled-desktop", "--project=gate-enabled-mobile"]
          : ["--project=integration-desktop", "--project=integration-mobile"];
        console.log(`Browser validation: start release gate ${startEnabled ? "enabled (disposable local stack only)" : "off (default)"}`);
        run("npm", ["run", "test:e2e", "--", ...projects, "--retries=0", ...browserArgs], env);
      }
    }
  } catch (error) {
    if (ownsStack) {
      try { stop(); } catch (cleanupError) { console.error(cleanupError.message); }
    }
    throw error;
  }
  if (ownsStack) stop();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { await main(process.argv.slice(2)); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
