# Autonomous workflow transition (AW)

**Status:** AW1 to AW3 complete; AW4 to AW8 not started. The AW3 review loop is operational with human merges; evidence is in the [AW3 engineering record](https://github.com/benburleson/one-killer-party/issues/111). Target decisions for later phases are agreed; their implementation and activation are pending. Pause gameplay work now, preserve existing branches/issues and record outstanding state before resuming. Do not infer deployed state from source. Current [workflow setup](workflow-setup.md) and [Production operations](production-operations.md) remain authoritative until explicit capability activation. This documentation does not authorize production actions.

<!-- AW2-AMENDMENT-EFFECTIVE -->

The owner has selected Claude-led planning and implementation, independent Codex review, automatic routine merges and compatible migrations, persistent staging, objective-only approval, escalation of material disagreements, hybrid billing under $1,000/month, Mac mini with CLI/GitHub/Remote Desktop, in-repository orchestration, owner approval of security/permission changes only, isolated synthetic production smoke tests, and halt/notify before any recovery mutation. See [architecture](architecture/autonomous-development.md) and [security model](architecture/agent-security-model.md).

| Phase | Scope | Exit evidence |
| --- | --- | --- |
| AW1 Architecture | Document design, governance and gates; keep existing restrictions | Owner reviews and merges documentation PR; no capability activation |
| AW2 Mac bootstrap | Inventory hardware; two-account model (Standard agent account for all agent workloads, owner admin account for owner-only steps), machine user working from a fork, CLI authentication, supervised-use subscription/API terms, Docker/devcontainer, local test tooling; verify independent access | Both agents run bounded tasks and existing tests; credentials isolated per the [credential classes](architecture/agent-security-model.md#local-isolation): agent account holds only machine-user GitHub authority working from a fork (upstream write only under the owner-accepted AW2 exception) and spend-bounded model-service authentication, no owner, Production, publisher or platform-admin credentials; resource/billing limits and supervised-use terms established |
| AW3 Review loop | Fixed plan/code review contracts, immutable candidate, bounded remediation, review result posted on the exact PR head (informational while merges are human) | Pilot PR reviewed with existing human merge; a seeded defect is flagged blocking, malformed review output never posts success, and a head pushed after review has no review success |
| AW4 Staging | Dedicated Vercel/Supabase, protected hostname, synthetic accounts and packages, migration upgrade tests and hosted Playwright | Representative candidate validated without production data; isolation and drift checks proven |
| AW5 Orchestration | Durable state, dependency scheduling, worktree management, CLI, budgets, notification and recovery | Multi-slice dry run resumes after kill/restart, prevents duplicate effects and respects limits; human merge remains until activated |
| AW6 Release | Trusted merge/release identities, disable unconditional promotion, compatible migration policy, staged deployment, synthetic smoke tests, failure halt | Owner authorizes capability activation after dry runs and negative tests; routine controlled production release verified; simulated failure halts without rollback |
| AW7 Gameplay pilot | Reconcile paused gameplay scope and authorize bounded milestone | Complete objective through full loop, independent acceptance and verified releases, no routine owner coordination |
| AW8 Cutover | Retire obsolete Copilot automation, consolidate agent-neutral guidance and operational docs | New default accurately documented; obsolete permissions/workflows removed after validation |

## Gate activation

Each phase records exact revision, evidence, limitations and enabled capabilities in the engineering record. Owner explicitly approves security/permission changes and initial activation of privileged capabilities; routine work thereafter uses milestone authorization. No phase may silently weaken current restrictions. Bootstrap Claude/Codex manually; use their independent review loop to build later phases. Do not assign transition wholesale to Copilot. Keep GitHub CI independent and reuse existing scripts. Update current-state docs when capabilities actually become operational, not in advance.

AW2 establishes supervised-use terms only: owner-started, supervised sessions. Unattended-use terms are explicitly deferred to AW5 by owner-approved transfer; AW2 exit does not authorize unattended operation. AW2 completion is executed under its own owner-authorized plan; AW3 design is a separately reviewed deliverable.

## Merge authority

Every merge to `main` is a Production release while unconditional promotion remains. Merges stay human (owner) actions until the AW3 gate is proven and unconditional promotion is removed (AW6). The machine user never merges, approves or pushes upstream. When automatic merge is enabled, a trusted release controller performs it, never Claude's implementation credential.

## Review standards

Architecture/plan reviews and implementation reviews have distinct completion standards. Architecture reviews default to at most three automated remediation rounds; material unresolved concerns then escalate to the owner. Implementation-level concerns may become explicit acceptance criteria verified against the actual implementation rather than exhaustive hypothetical design. Every actual implementation blocker needs a recorded disposition: fixed, contested and escalated, or owner-accepted. Owner-authorized progression is recorded distinctly from reviewer approval. Prefer concrete validation evidence over increasingly detailed speculative planning; never weaken security controls or required tests.

## End-to-end acceptance

Demonstrate authenticated milestone authorization, independently reviewed plan, dependency-aware slices and isolated delegation; GitHub issue/PR evidence; exact revision review and CI with stale/spoofed results rejected; local and hosted staging validation; controlled merge, migration and deployment; isolated production verification; halt/notification on failure without recovery mutations; restart reconciliation; spending/concurrency limits; inability to expand authority; final integrated acceptance report. Test negative cases, including crash after external side effect, invalid credentials, wrong environment, concurrent release, budget exhaustion, failed migration and failed smoke test. Do not claim completion from documentation alone.

## Deferred implementation decisions

AW2: hardware limits, actual subscriptions and supervised-use terms; AW4: hosting plan, exact staging configuration and authentication; AW5: unattended execution terms (transferred from AW2 with owner approval) and storage/process lifecycle implementation; AW6: GitHub App/ruleset feasibility for the required review check, precise migration credential scope, production smoke-test authentication and promotion controls. If platform constraints prevent enforcement, stop and propose an alternative rather than bypass controls.
