import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { expect } from "@playwright/test";

function localDatabase(sql: string) {
  if (process.env.PLAYWRIGHT_LOCAL_SUPABASE !== "1" ||
      process.env.APP_URL !== "http://127.0.0.1:3000" ||
      process.env.NEXT_PUBLIC_SUPABASE_URL !== "http://127.0.0.1:54321") {
    throw new Error("Disposable local integration environment required");
  }
  const status = JSON.parse(execFileSync("npx", ["supabase", "status", "-o", "json"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }));
  if (status.API_URL !== "http://127.0.0.1:54321" ||
      !/^postgres(?:ql)?:\/\/[^@]+@127\.0\.0\.1:54322\/postgres$/.test(status.DB_URL)) {
    throw new Error("Disposable local integration environment required");
  }
  return execFileSync("docker", [
    "exec", "supabase_db_one-killer-party", "psql", "-X", "-At",
    "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres", "-c", sql,
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

const AUTH_CONTAINER = "supabase_auth_one-killer-party";

// Restarting a container replaces its host-side veth. The kernel assigns that interface's IPv6
// link-local address about a second later, after the service is already healthy, and Chromium
// treats the address change as a network change: in-flight requests fail with
// net::ERR_NETWORK_CHANGED (seen as pages that never hydrate, #90). Wait for that observable
// interface state to settle instead of waiting for elapsed time.
// The race exists only where this process (and Chromium) shares the network namespace that
// holds the container's host-side interface: the dev container and CI. Elsewhere (for example
// macOS, where Docker's interfaces live inside a Linux VM) Chromium cannot observe the change.
function hostInterfaceSettled() {
  if (!existsSync("/sys/class/net")) return true;
  const peer = execFileSync("docker", ["exec", AUTH_CONTAINER, "cat", "/sys/class/net/eth0/iflink"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  const name = readdirSync("/sys/class/net").find((entry) => {
    try { return readFileSync(`/sys/class/net/${entry}/ifindex`, "utf8").trim() === peer; } catch { return false; }
  });
  // Auth is already healthy, so its interface exists; absent here means another namespace.
  if (!name) return true;
  let ipv6Disabled = true;
  try { ipv6Disabled = readFileSync(`/proc/sys/net/ipv6/conf/${name}/disable_ipv6`, "utf8").trim() === "1"; } catch { /* no IPv6 */ }
  if (ipv6Disabled) return true;
  const TENTATIVE = 0x40;
  return readFileSync("/proc/net/if_inet6", "utf8").split("\n").some((line) => {
    const [, index, , scope, flags, device] = line.trim().split(/\s+/);
    return device === name && parseInt(index, 16) === Number(peer) && scope === "20" &&
      (parseInt(flags, 16) & TENTATIVE) === 0;
  });
}

// Both projects run serially. Reset shared loopback buckets only between tests,
// never between the concurrent admissions; Production limits remain unchanged.
export async function isolateLocalRateLimits() {
  localDatabase("DELETE FROM public.lobby_rate_limits");
  // GoTrue's anonymous sign-in buckets are in memory, not lobby_rate_limits.
  execFileSync("docker", ["restart", AUTH_CONTAINER], {
    stdio: ["ignore", "ignore", "ignore"],
  });
  await expect.poll(async () => {
    try {
      return (await fetch("http://127.0.0.1:54321/auth/v1/health", {
        headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY! },
        signal: AbortSignal.timeout(2000),
      })).ok;
    } catch {
      return false;
    }
  }, { timeout: 30_000 }).toBe(true);
  await expect.poll(() => {
    try { return hostInterfaceSettled(); } catch { return false; }
  }, { message: "Auth container network did not settle after restart", timeout: 30_000 }).toBe(true);
}

export function localJoinRateLimited() {
  // Return only a category, never bucket hashes, principals or credentials.
  return localDatabase(
    "SELECT EXISTS (SELECT 1 FROM public.lobby_rate_limits WHERE request_count > 20 AND window_started_at > now() - interval '900 seconds')",
  ) === "t";
}
