import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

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

export function setupFailureCategory(output) {
  const text = String(output ?? "");
  if (/toomanyrequests|rate limit/i.test(text)) return "image-pull-rate-limited";
  if (/address already in use|port is already allocated/i.test(text)) return "port-conflict";
  if (/unhealthy|health check|timed out|timeout/i.test(text)) return "service-health-timeout";
  if (/cannot connect to the docker daemon|docker daemon/i.test(text)) return "docker-unavailable";
  if (/pull access denied|manifest unknown|failed to pull|error pulling/i.test(text)) return "image-pull-failed";
  return "unclassified";
}

function run(command, args, env = process.env, quiet = false) {
  const result = spawnSync(command, args, {
    cwd: root, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error || result.status !== 0) {
    const category = quiet ? setupFailureCategory(`${result.stdout ?? ""}\n${result.stderr ?? ""}`) : "see output above";
    throw new Error(`Operation failed: ${command} ${args.join(" ")} (category: ${category}; raw setup output suppressed when applicable)`);
  }
}

function prepare(acquire) {
  if (process.env.APP_URL && process.env.APP_URL !== "http://127.0.0.1:3000" ||
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_URL !== "http://127.0.0.1:54321") {
    throw new Error("Setup: remote application configuration refused");
  }
  run("docker", ["info"], process.env, true);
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
  if (!["prepare", "environment", "database", "browser", "stop"].includes(mode)) {
    throw new Error("Expected prepare, environment, database, browser or stop");
  }
  const separator = flags.indexOf("--");
  const own = separator < 0 ? flags : flags.slice(0, separator);
  const browserArgs = separator < 0 ? [] : flags.slice(separator + 1);
  if (own.some(flag => !["--reuse", "--runs=1", "--runs=3"].includes(flag)) ||
      !["database", "browser"].includes(mode) && own.length ||
      mode !== "browser" && (browserArgs.length || own.some(flag => flag.startsWith("--runs="))) ||
      browserArgs.length && (browserArgs.length !== 2 || !["-g", "--grep"].includes(browserArgs[0]))) {
    throw new Error("Unsupported local validation options");
  }
  return { mode, reuse: own.includes("--reuse"), runs: own.includes("--runs=3") ? 3 : 1, browserArgs };
}

export function main(argv) {
  const { mode, reuse, runs, browserArgs } = options(argv);
  if (mode === "stop") return stop();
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
  let prepared = false;
  try {
    const env = { ...process.env, ...(reuse ? environment() : prepare(() => { ownsStack = true; })) };
    if (mode === "prepare") {
      prepared = true;
      return;
    }
    if (mode === "database") {
      run("npx", ["supabase", "test", "db", "--local"], env);
      run("npm", ["run", "test:integration:mystery"], env);
      run("npm", ["run", "test:integration:active"], env);
    } else {
      run("npm", ["run", "build"], env);
      for (let index = 1; index <= runs; index++) {
        console.log(`Browser validation: run ${index}/${runs}; ${index === 1 && ownsStack ? "clean setup" : "stack reuse"}; no retries`);
        run("npm", ["run", "test:e2e", "--", "--project=integration-desktop", "--project=integration-mobile", "--retries=0", ...browserArgs], env);
      }
    }
  } finally {
    if (ownsStack && !prepared) stop();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
