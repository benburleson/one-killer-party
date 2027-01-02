# GitHub agent and CI operations

This repository uses a **human-supervised issue → agent → PR → CI → human merge** workflow. The agent is either Claude Code, working from the `okp-agent` fork with independent Codex review (below), or GitHub Copilot coding agent. This is the current operating procedure, not an account-setup diary. Repo and agent rules are in [`.github/copilot-instructions.md`](../.github/copilot-instructions.md). Production changes and publications are separately governed by [Production operations](production-operations.md).

## Everyday workflow

1. Write a well-scoped issue with requirements, acceptance criteria, relevant product decisions, security boundaries and expected tests. Unresolved design choices must be called out.
2. Assign the issue to GitHub Copilot coding agent. It works on an isolated branch; [`copilot-setup-steps.yml`](../.github/workflows/copilot-setup-steps.yml) prepares its environment. Dev containers are for interactive development, not necessarily the agent runner.
3. Inspect the PR's actual diff and test evidence. The agent must report unit/lint/type/build results and relevant local Supabase pgTAP/Playwright evidence for DB/Auth/UI work, plus remaining limitations.
4. Require current-head-SHA checks; review risky changes manually. A Vercel preview is not Production, and a merge is not evidence of a Production migration or smoke test. Never fix failures by disabling tests or weakening authorization.
5. Mark a draft ready only after review handoff; a human performs any required review/merge. **Never auto-merge to `main`.** Keep branch protection, required checks, no force-push/delete and limited GitHub Actions permissions intact.
6. Owner handles Production migrations, Auth hooks, deployment, publisher provisioning and each content publication as separate approvals and verifications. Keep agents and CI away from Production credentials.

## Claude implementation with Codex review

Operational since AW3 ([engineering record](https://github.com/benburleson/one-killer-party/issues/111)):

1. Claude works in the Standard agent macOS account as `okp-agent`, on a branch of the fork, and opens a PR upstream. Candidate code runs only in the dev container.
2. Once CI on the PR head has finished, run [`tools/dev-agent/review/review-pr.sh <pr>`](../tools/dev-agent/review/README.md) from an up-to-date `main` checkout. Codex reviews the exact head read-only and posts a comment and an informational `codex-review` status.
3. Fix blocking findings with new commits, or with fix PRs into the PR branch, and review again. At most 3 rounds; after that, open findings go to the owner, and only the owner authorizes another round.
4. The owner merges. A merge without a Codex `approve` is recorded as owner-accepted, not reviewer-approved. The agent never pushes upstream, approves or merges.

## CI and previews

- CI validates clean Linux checkout with Node/npm and application tests; use `npm ci` and scripts in `package.json` locally. Check the *current commit* Actions results and investigate failure logs before editing.
- Chromium Playwright evidence should contain only allowed, non-sensitive screenshots; do not publish arbitrary DOM dumps, traces, Auth headers, player data, email addresses, invite codes or private content in artifacts.
- Preview deployments must use isolated or mock services. **Do not connect a preview to Production Supabase or expose Production service-role credentials.** Check preview URLs explicitly before citing them.
- Playwright integrations and `npx supabase db reset --no-seed` use a disposable local Supabase stack; never run against a linked Production database.

## Maintenance checks

For changes to GitHub Actions permissions, Copilot agent permissions, branch rulesets or auto-merge, request owner review first. If a workflow changes, verify it on a fresh PR and observe permissions before relying on it. For protected branches, ensure the agent cannot bypass review or merge by itself. Document evidence instead of preserving a chronological troubleshooting diary.

**Where to look:** [development environments](development-environments.md) for local setup, [agent lifecycle](agent-development-lifecycle.md) for scope and evidence expectations, [production operations](production-operations.md) for live changes and backups, [agent evaluation](agent-evaluation.md) for historical trial evidence.

## Planned transition

See [AW transition](autonomous-workflow-transition.md) for the approved target design and activation gates. This runbook remains authoritative for current operations; the target does not grant automatic merge or production authority yet.
