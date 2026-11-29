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

## Trusted runtime and updates

Orchestrator source lives in this repository, but active installed runtime and effective policies are outside agent-writable workspaces. Routine non-security changes may merge and upgrade automatically after independent review, CI, provenance checks and safe checkpoint/restart. Security-sensitive changes, including changes to enforcement code, trusted adapters, workflow credentials, policy classification or upgrade mechanism, require owner approval even if not in a designated file. Protected enforcement must not trust self-classification by implementation agent; use independent diff checks and default to restricted for ambiguous changes. Pin trusted runtime/workflow revisions, verify provenance before installation. Separate owner-controlled launcher/policy from ordinary orchestration logic; cannot self-authorize. Test bypass attempts and fail closed.

## Incident and evidence

Emergency stop prevents new privileged dispatch; reconcile operations already in flight. Production failure freezes further mutations, notifies owner and permits safe read-only diagnostics. Recovery authorization binds exact action, target and revision. Record approvals, verdicts, evidence and outcomes without secrets. Never weaken RLS, CAPTCHA, MFA, private-content authorization or test assertions to pass gates. Existing [Production runbook](../production-operations.md) governs private publisher and activation boundaries; automation is not publication authority.
