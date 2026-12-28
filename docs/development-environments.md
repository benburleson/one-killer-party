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

### Dev Container CLI validation

Without an editor, the Dev Container CLI starts the same container from
[`devcontainer.json`](../.devcontainer/devcontainer.json) and runs commands
inside it:

```sh
devcontainer up --workspace-folder .
devcontainer exec --workspace-folder . npm run test:unit
```

Run each [validation](#validation) and
[repeating browser integration](#repeating-local-browser-integration) command
the same way, prefixed with `devcontainer exec --workspace-folder .`; those
lists remain authoritative.

The dev container runs whatever Node 22.x its resolved image ships, while CI's
`setup-node` with `node-version: '22'` resolves a matching 22.x (possibly a
cached one). Minor versions and their behavior, such as experimental warnings,
can differ between them; CI is authoritative for its own version.

### Repeating local browser integration

Use an exclusively owned disposable stack with Docker, Node 22, `npm ci` and
Playwright Chromium installed (`npx playwright install --with-deps chromium`).
The following resets its database and removes its volumes on exit; do not use
it on a shared stack or alongside another test process. Turn off shell tracing
and never print or share local status output, credentials or email messages.
The [CI workflow](../.github/workflows/ci.yml) and [package scripts](../package.json)
are authoritative for the individual checks.

```sh
npm run local:supabase -- database
npm run local:supabase -- browser --runs=3
npm run local:supabase -- browser --start-enabled
```

The default browser runs keep the start release gate `GAME_START_ENABLED` off,
even if it is set in your shell, and check that start shows as turned off.
`--start-enabled` is the only way to turn it on: it starts the app with the gate
set to `true` against the disposable local stack and runs just the gate-enabled
suite ([`*.gate.spec.ts`](../tests/e2e/start-enabled.gate.spec.ts)), where the
host confirms and starts Act I through the real host action. The Playwright
config refuses the variable in any other run. Until CI runs this suite, run it
locally before relying on the enabled path.

[`scripts/local-supabase.mjs`](../scripts/local-supabase.mjs) owns local-only
target verification, reset, credential configuration, validation and cleanup.
The CI composite action and Copilot setup reuse it. It suppresses raw setup
output, never writes credentials to repository files, and stops its stack
on success or failure. Use `--reuse` only with an exclusively owned stack
already prepared by `npm run local:supabase -- prepare`; that mode leaves
cleanup to the caller (`npm run local:supabase -- stop`). CI's
`environment` mode masks credentials before writing to `GITHUB_ENV`.
Copilot setup caches images and verifies prerequisites, then removes the
setup stack; it does not authorize Production or leave credentials behind.

The first run follows a clean reset; subsequent runs reuse the same stack.
Each test clears local lobby rate buckets and restarts local Auth before its
scenario, not during concurrent admissions. No test retry is enabled. To
investigate a specific scenario, replace the loop command with, for example,
`npm run local:supabase -- browser --runs=3 -- -g "My Character"`;
that focused run is not evidence of a full-suite pass. Record each full run,
its commit and any failures; three successes on a prior commit do not validate
a changed candidate.

Before starting Supabase, the shared runner checks the TCP ports for the API
(54321), database (54322), Studio (54323), captured mail UI (54324), analytics
(54327), and Edge Functions inspector (8083). Browser tests require the captured
mail UI to read test sign-in links. A busy port fails setup before the runner
claims the stack: it does not stop the listener, reset a database, or retry.
Use `--reuse` only for an already prepared, exclusively owned stack. Otherwise,
identify the listener locally and release the port only if you own it, or use
an isolated dev container. CI and Copilot run their separate cleanup step only
after a successful prepare; a failure after acquisition is handled by the
shared runner itself.

On GitHub-hosted Linux CI runners, setup also adds only the Supabase startup
ports to the runner's existing ephemeral-port reservations when supported.
This prevents automatic local socket allocation from borrowing those ports
without changing the app or Supabase endpoints. It does not evict existing
listeners or prevent future explicit binds, so the preflight still runs.
CI run [46215697596](https://github.com/benburleson/one-killer-party/actions/runs/46215697596)
reported a browser-job startup `port-conflict` but did not identify a port or
owner. Ephemeral allocation is one possible explanation, not a confirmed cause.

Startup failure diagnostics include only the category and configured service/port
pairs explicitly found busy or named in a bind error. Do not share raw CLI or
Docker output, status, process listings, or credentials.
If setup succeeds but a scenario fails, classify the failing operation and
inspect safe status categories, request counts and reconciliation transitions
before deciding whether the application or test is at fault. CI's **Supabase
migration and RLS tests** job covers database/security and package/active
integration; **Local Supabase host integration (desktop and mobile)** covers
browser integration. Their existing check names are intentionally unchanged.
Do not upload Playwright error contexts or other unallowlisted artifacts.
For independent current-head repeatability, manually dispatch CI on the
candidate branch with `integration_runs=3`. Ordinary PR runs still use one
full suite; three runs are evidence gathering, not a permanent unrelated-PR
requirement. Do not promote the draft until the current commit passes all
required checks and three consecutive full suites.

## Copilot and previews

Copilot's hosted agent is **not** the Codespace dev container. [`copilot-setup-steps.yml`](../.github/workflows/copilot-setup-steps.yml) prepares its separate runtime; CI independently verifies the resulting PR. Vercel PR previews are likewise separate deployments and must not silently inherit production database/service-role credentials. Human review remains mandatory for production-sensitive changes.
