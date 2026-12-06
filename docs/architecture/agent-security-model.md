# Agent security model

**Target design only.** Current [operational restrictions](../workflow-setup.md) remain in force until owner-approved transition gates. See [architecture](autonomous-development.md) for lifecycle.

## Authority

Owner approves milestone objective, scope and budget. Routine code, architecture, compatible migrations, reviewed merges, releases and synthetic smoke tests may be automatic only after capability activation. Owner retains approval for permission/security policy changes (including indirect weakening), destructive or uncertain migrations, privileged grants and production Auth changes, real mystery publication, activation/start gates, unresolved product decisions, spending increases and all production recovery mutations. No rollback or forward fix after failed verification without approval.

## Separation and enforcement

- Implementation identity: scoped branches, issues and PR writes; no protected branch bypass, review check authority, production credentials or policy administration.
- Review identity: repository reads and trusted review check publishing through an adapter; model itself read-only, no release or code-write credentials. Required check must be bound to its expected GitHub App and exact candidate; verify actual ruleset capability in AW3.
- Release identity: only trusted workflow/controller, narrowly scoped merge and environment-specific migration/deploy credentials, no bypass. Verify authorization, required checks, candidate provenance and release lock before dispatch and at execution.
- Owner identity: independent approval for restricted actions and changes to authority. Verify authenticated actor and exact scope; approvals cannot be inferred from text or model outputs. Revocation prevents further dispatch.

Use protected main, no force push/delete, minimal workflow permissions, protected environments and trusted workflow revisions. Never execute arbitrary candidate scripts in privileged jobs; separate unprivileged build/test from credential-bearing migration/promotion. Treat SQL as executable privileged input: inspect exact reviewed migration digest, reject restricted operations including indirect privilege escalation, require compatibility and target verification; if deterministic policy cannot establish eligibility, halt. Confirm actual platform permission model; if identities cannot be separated, do not activate automatic release.

## Local isolation

Dedicated macOS account; isolated worktrees/containers, bounded network and filesystem permissions; no access to personal files, owner Keychain, production browser profile or publisher credentials. Do not mount host Docker socket or unrestricted host directories into untrusted execution. Separate reviewer workspace from mutable implementation workspace; review exact immutable revision. Browser sessions limited to staging/test identities; treat pages, repository text and tool output as untrusted data, not instructions. Production smoke test credentials separate from admin and publisher. Never store secrets or private logs in public repository.

Credential classes on the agent host:

| Class | Rule |
| --- | --- |
| A. GitHub authority | Only the machine user, with no upstream write; it works from a fork and opens PRs. No owner GitHub credential usable by agent workloads |
| B. Model-service authentication (subscription CLIs) | Permitted; no repository, release or Production authority. Spend bounded before first use |
| C. Production, publisher and platform-admin authority | Prohibited in the agent account |

Two-account model (AW2): a Standard (non-admin) agent account, home directory private to it, runs all agent workloads (Claude Code, Codex, `gh`, `git`, its own container VM). The owner admin account keeps the owner's GitHub credentials and performs every owner-only step (approvals, merges, rulesets, repository settings). Account separation, not cleanup of a shared account, keeps owner authority out of agent workloads: the machine user is the only permitted Class A identity, owner GitHub credentials are unavailable to agent workloads, and all Class C authority is prohibited in the agent account. The dedicated-account and personal-file/owner-Keychain boundaries above are met by this separation. Residual exceptions, owner-approved and limited to supervised, owner-started sessions:

| Boundary | Residual exception | Scope | Expiry |
| --- | --- | --- | --- |
| Container isolation | Privileged Docker-in-Docker | Candidate execution only, in the dev container | Resolved as part of the runtime decision, before AW5 unattended operation |
| Bounded egress | Not enforced | Supervised sessions only | AW5, or 90 days after approval, whichever is first |

Not excepted: Class A/C rules, the container boundary and review snapshot integrity. Trusted-operator preparation, verified by the owner and recorded in sanitized form in the engineering record; credential verification and the runtime boundary map must pass before any agent workload is admitted:

- **Billing admission**, before the first model workload: full monthly cost below $1,000; supervised-use terms; for the actual CLI accounts and configuration, usage-based/overage purchasing and auto-reload disabled, any existing paid balances or credits identified and whether either CLI can draw on them verified, and any paid fallback path (API-key login, alternative provider) identified; no metered credential names in the agent environment. If spend cannot be bounded, pause work; recheck after any account, plan or CLI-configuration change.
- **Credential verification:** the agent account shows only the machine user for `gh`, with its credential stored in the system keyring (no plaintext token storage), no owner git credential helper, SSH identity (files or agent-loaded) or browser GitHub session, and no publisher, Production, platform CLI or GitHub-admin session.
- **Runtime boundary map:** candidate code (`npm ci`, tests, build, app, Playwright, Supabase) runs only in the dev container launched from the repository's `devcontainer.json` by the Dev Container CLI, with exactly one workspace bind mount, no Docker socket, no SSH-agent or credential forwarding and no visibility of the agent home directory. Agent CLIs, `gh` and `git` run on the host in the agent account under the Class A/C checks; advisory review snapshots live outside every worktree. The owner verifies first; the agent re-verifies (read-only) after real-token installation and after any container rebuild or `devcontainer.json`/feature change; any deviation stops work.
- **Feasibility gate:** in a disposable public repository with the proposed ruleset and a temporary token revoked afterwards, prove the machine user can fork, open a PR from the fork and create/comment on issues, but cannot push upstream or merge, even after checks pass and the owner approves; the owner's approval satisfies the rule, force-push/delete are blocked, auto-merge is off, and token type and minimal scopes are recorded. Failure stops work; an alternative goes to the owner.
- **Ruleset provisioning:** immediately before the operation, verify the owner's authorization record in the engineering record: owner authorship, unchanged approved body digest, no owner revocation, and the authorization current and unexpired; any mismatch stops work. The authorization expires at AW2 exit, when this governance amendment takes effect on `main`, or on owner revocation, whichever is first; this bootstrap authorization lifetime is separate from the residual exception expiries above. This check precedes every privileged bootstrap step, not only provisioning. Record a pre-change readback, apply the exact reviewed ruleset after verifying its digest, then compare the post-change readback field by field with the pre-change baseline and these expected effective protections, which are authoritative: deletion and non-fast-forward active; PR rule with approvals = 1, dismiss stale = true, last-push approval = true, unattributed-change approval = true and merge methods unchanged; required checks exactly those specified by the owner-approved ruleset in the engineering record (the five CI checks, each bound to the GitHub Actions app), with strict policy; no bypass actors; auto-merge off; default workflow permission read and workflows unable to approve PRs; machine user with none or read permission. Any mismatch reverts to the pre-change readback and stops.

## Trusted runtime and updates

Orchestrator source lives in this repository, but active installed runtime and effective policies are outside agent-writable workspaces. Routine non-security changes may merge and upgrade automatically after independent review, CI, provenance checks and safe checkpoint/restart. Security-sensitive changes, including changes to enforcement code, trusted adapters, workflow credentials, policy classification or upgrade mechanism, require owner approval even if not in a designated file. Protected enforcement must not trust self-classification by implementation agent; use independent diff checks and default to restricted for ambiguous changes. Pin trusted runtime/workflow revisions, verify provenance before installation. Separate owner-controlled launcher/policy from ordinary orchestration logic; cannot self-authorize. Test bypass attempts and fail closed.

## Incident and evidence

Emergency stop prevents new privileged dispatch; reconcile operations already in flight. Production failure freezes further mutations, notifies owner and permits safe read-only diagnostics. Recovery authorization binds exact action, target and revision. Record approvals, verdicts, evidence and outcomes without secrets. Never weaken RLS, CAPTCHA, MFA, private-content authorization or test assertions to pass gates. Existing [Production runbook](../production-operations.md) governs private publisher and activation boundaries; automation is not publication authority.
