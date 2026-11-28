# Development environments

## Dev container and Codespaces

The preferred interactive workspace is [`.devcontainer/devcontainer.json`](../.devcontainer/devcontainer.json): Node 22, Docker-in-Docker, `npm ci`, and Playwright Chromium dependencies. In VS Code choose **Dev Containers: Reopen in Container**, or open the repository in GitHub Codespaces. Keep forwarded database/API/Studio/email ports **Private**.

```sh
npm ci
npx supabase start
npx supabase db reset --no-seed
npx supabase test db
npm run test:integration:mystery
npm run dev
```

The application uses forwarded port 3000. Supabase local API is 54321, database 54322, Studio 54323, and captured mail UI 54324. Obtain local development credentials from `npx supabase status`, but **do not share or commit the output**. Set `APP_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` in an uncommitted local `.env.local`, pointing only at the disposable local Supabase stack. See the exact Codespaces callback/origin constraints in [lobby persistence](architecture/lobby-persistence.md).

Stop the disposable stack with `npx supabase stop --no-backup`. **Do not execute a remote reset**, apply production migrations while running tests, or expose the privileged service-role key to client code. Host/email delivery on production is configured separately in [production operations](production-operations.md).

The local mystery integration test reads credentials from `supabase status`
without printing them. The operator publisher is local-only and uses the
disposable project's anon key plus JWT secret to create a five-minute
`mystery_operator` token; it does not use the runtime service-role key. Keep
any authored JSON input outside the repository. For a manually approved
synthetic package, note that `--approved-by` and `--approval-reference` are
local provenance labels, not independent publication approval. Set
`SUPABASE_URL`, `SUPABASE_ANON_KEY` and
`SUPABASE_JWT_SECRET` in a private local shell environment and run the
documented `publish:mystery:local` command in the
[package contract](architecture/mystery-content-package.md). Never use linked
or production credentials or real private packages in this workflow.

## Validation

```sh
npm run test:unit
npm run lint
npx tsc --noEmit
npm run build
npm run test:e2e -- --project=desktop-chromium --project=mobile-chromium
```

Run Playwright against the intended local/ephemeral environment. CI publishes
only the browser evidence allowlisted by the workflow; do not upload arbitrary
DOM, traces, test-result context, or logs that may contain sensitive data. The
GitHub Actions [CI workflow](../.github/workflows/ci.yml) runs isolated
Supabase database-security and private package integration checks, plus
separate browser smoke/integration coverage.
It must not receive production database credentials.

### Repeating local browser integration

Use an exclusively owned disposable stack with Docker, Node 22, `npm ci` and
Playwright Chromium installed (`npx playwright install --with-deps chromium`).
The following resets its database and removes its volumes on exit; do not use
it on a shared stack or alongside another test process. Turn off shell tracing
and never print or share local status output, credentials or email messages.
The [CI workflow](../.github/workflows/ci.yml) and [package scripts](../package.json)
are authoritative for the individual checks.

```bash
(
  set -e
  set +x
  npx supabase start >/dev/null 2>&1
  trap 'npx supabase stop --project-id one-killer-party --no-backup >/dev/null 2>&1' EXIT
  npx supabase db reset --no-seed
  mapfile -t keys < <(node <<'NODE'
const { execFileSync } = require("node:child_process");
try {
  const s = JSON.parse(execFileSync("npx", ["supabase", "status", "-o", "json"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }));
  if (s.API_URL !== "http://127.0.0.1:54321" ||
      !/^postgres(?:ql)?:\/\/[^@]+@127\.0\.0\.1:54322\/postgres$/.test(s.DB_URL) ||
      ![s.ANON_KEY, s.SERVICE_ROLE_KEY].every(v => typeof v === "string" && /^[A-Za-z0-9._-]+$/.test(v))) {
    throw new Error();
  }
  console.log(s.ANON_KEY);
  console.log(s.SERVICE_ROLE_KEY);
} catch {
  console.error("Disposable local Supabase status unavailable or unexpected");
  process.exitCode = 1;
}
NODE
  )
  test "${#keys[@]}" -eq 2
  export APP_URL=http://127.0.0.1:3000 NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
  export NEXT_PUBLIC_SUPABASE_ANON_KEY="${keys[0]}" SUPABASE_SERVICE_ROLE_KEY="${keys[1]}"
  export PLAYWRIGHT_LOCAL_SUPABASE=1 NEXT_PUBLIC_TURNSTILE_SITEKEY=1x00000000000000000000AA
  npm run build
  for run in 1 2 3; do
    echo "Full browser integration run $run"
    npm run test:e2e -- --project=integration-desktop --project=integration-mobile
  done
)
```

The first run follows a clean reset; subsequent runs reuse the same stack.
Each test clears local lobby rate buckets and restarts local Auth before its
scenario, not during concurrent admissions. No test retry is enabled. To
investigate a specific scenario, replace the loop command with, for example,
`npm run test:e2e -- --project=integration-desktop --project=integration-mobile -g "My Character"`;
that focused run is not evidence of a full-suite pass. Record each full run,
its commit and any failures; three successes on a prior commit do not validate
a changed candidate.

If startup fails, check Docker reachability, image-pull availability, port
conflicts and local container health first, without sharing raw status output.
If setup succeeds but a scenario fails, classify the failing operation and
inspect safe status categories, request counts and reconciliation transitions
before deciding whether the application or test is at fault. CI's **Supabase
migration and RLS tests** job covers database/security and package/active
integration; **Local Supabase host integration (desktop and mobile)** covers
browser integration. Their existing check names are intentionally unchanged.
Do not upload Playwright error contexts or other unallowlisted artifacts.

## Copilot and previews

Copilot's hosted agent is **not** the Codespace dev container. [`copilot-setup-steps.yml`](../.github/workflows/copilot-setup-steps.yml) prepares its separate runtime; CI independently verifies the resulting PR. Vercel PR previews are likewise separate deployments and must not silently inherit production database/service-role credentials. Human review remains mandatory for production-sensitive changes.
