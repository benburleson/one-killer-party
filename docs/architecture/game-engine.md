# Game engine and Act I architecture

Status: M3.1 design contract; M3.2 implements a service-only start foundation and M3.3 implements phase-aware content reads in the repository. No deployment is implied. Product decisions D-036–D-046 are confirmed. Implement only LOBBY → ACT_1 in M3. See [gameplay](../product/gameplay-specification.md), [decisions](../product/decisions-and-open-questions.md), [content architecture](mystery-content-architecture.md), [notification architecture](web-push.md).

## Review of existing boundaries

- The active-lobby migration 20261126000000 pins the exact registry identity and digest, registers eight character references and serializes admission and assignment on the party row. The pin is immutable; active pointer is only for creation. Keep legacy lobbies functional, but never start them.
- The migration 20261127000000 provides a coherent service-only participant snapshot. The current dossier service verifies identity/session before and after loading private content. Extend its authorization, not the browser's authority.
- The current get_lobby_party_pin RPC, lobby service membership and hostRoster projections explicitly accept LOBBY only. Audit all phase checks, including SQL list/read/recovery functions, host core/service, join/recovery actions, guest and host pages and sync handlers; simply enabling a new status will strand members. Separate mutation restrictions from read eligibility.
- The strict v1 schema already carries publicEvents (phase/order/script), items (phase/audience/kind/text/essential/provenance), objectives (phase/character/description/optional target), startingDossiers, murdererBriefing and solution. No schema extension is required to deliver Act I; editorial completeness and spoiler-safe prose remain separate approval gates.
- The trusted loader verifies registry, canonical bytes, hash and schema. Use it for start preflight and releases, never active pointer or a client-supplied reference. No persistent private package cache.
- Existing useLobbySync polls and reconciles on lifecycle changes, with generation/abort protection; My Character is an intentional private read. Extend rather than add a competing realtime system. See maintenance #74 for executable validation.

## Alternatives and selection

| Choice | Tradeoff | Selection |
|---|---|---|
| Separate game instance from party | Clean conceptual split but duplicate identities, migration and synchronization | Extend parties; one party is one game |
| Per-item release ledger | Enables arbitrary per-player releases but duplicates authored phase and introduces partial-release risk | Not for M3 |
| Phase-derived visibility alone | Minimal state, weak history for troubleshooting and delivery | Combine with append-only phase events |
| Event sourcing as sole state | Replay and audit, more complexity and projection consistency risk | Materialized party state with transactional events |
| Realtime channels | Faster change notices, extra authorization and subscription infrastructure | Reuse polling; push is advisory |
| Client timers/automatic release | Disconnected clients diverge, violates host control | Server clock for advisory pacing only |

Party phase is the authority for content release; event history is for audit, idempotency and notification production. Do not derive authorization from outbox, client time, events alone, or receipt of a notification. No authored content in runtime DB.

## State and transitions

Retain parties.status and optimistic version. Add a nullable server-generated phase_started_at (NULL for existing LOBBY), optional host-defined party name in its own later slice, and a private/service-only phase-event table with event ID, party ID, from/to phase, resulting version, actor reference, committed timestamp. Unique (party, to_phase) and (party, resulting_version) protect one logical phase entry. Store no content, credentials or caller-supplied timestamp. Use one timestamp in state and event. Enforce exact forward edges in DB commands and guard direct updates; M3 allows only LOBBY and ACT_1, other phase values/commands not enabled yet. Preserve existing pin invariants, version monotonicity, RLS and explicit grants; new migrations only. Future phases ACT_2, ACT_3, ACCUSATIONS, REVEAL, COMPLETE extend this model after their decisions; accusation lock model, pause semantics and scoring remain open.

| Command | Preconditions | Result |
|---|---|---|
| Start | Verified owning host, explicit confirmation, LOBBY, expected version, verified published pin, eight distinct eligible participants exactly covering eight references | ACT_1, timestamp, one version increment and one event |
| Repeat same logical start | Owning host, already ACT_1, matching start identity (party + target phase; return canonical state, no new transition) | Already started, no mutation |
| Stale or invalid start | Wrong version, incomplete roster, invalid pin, nonhost, unsupported phase | Safe conflict/not-ready/unavailable; no partial change |
| Join, rotate invitation, enroll host, assign, remove | LOBBY only; existing guards | Denied after start, no new membership |
| Recovery issue/redeem | Authorized host/eligible existing guest; allowed in LOBBY and ACT_1; existing verifier/tombstone rules | Same participant/role, new principal, version bump; no phase/event reset |

Start is a dedicated same-origin server action; no generic setPhase endpoint. Client supplies party ID, expected version and explicit confirmation only; server resolves verified host and exact pin. Preflight load and verify complete pinned package, supported eight-player count and matching roster refs; require structural Act I availability (public opening event, valid dossiers and murderer briefing, per-role objectives as approved content readiness; empty optional items are valid). Do not invent missing prose. Verify host again after asynchronous load. RPC receives trusted verified pin and expected roster reference IDs if needed, locks party FOR UPDATE, checks owner, phase, version, registry FK/exact pin and set equality across refs and participants; use count, nonnull, uniqueness and membership constraints, not browser readiness. All mutations share party-first lock ordering; recovery locks party before participant/token or explicitly refactor competing ordering. Serialize join/start, assign/start, remove/start, recovery/start. Start closes admission by phase guard; revoke active invitation verifier and prevent rotation in same transaction (proposal; historical verifiers stay nonsecret). Previously issued recovery tokens remain valid only under existing identity/expiry/consumption rules. Atomic event and state commit; when push slice added, queue phase notice in same transaction. A retry after a lost response may report already started to owner; never re-execute or move to next phase. No server request waits for push network.

Storage and Postgres cannot participate in one transaction: trusted preflight checks package availability, DB verifies immutable registered ref under lock; later Storage outage is possible. Fail closed on reads, show retry/reconnect, never fall back to another version or undo a committed start. Distinguish rejection from unknown outcome; reconcile before any repeat. Do not expose detailed package errors publicly.

### M3.2 implementation and deployment gate

The additive `20261129000000_game_start.sql` migration and `src/lib/game/`
implement only the trusted start foundation. A phase event applies the matching
state update in the same transaction; direct phase changes, timestamp changes
and event updates/deletes are guarded. Event insertion and state share one
database timestamp. The service-only command checks the immutable registry pin
and roster under the party lock, and closes the active invitation. Recovery
locks the party before its rate bucket and participant/token rows, preserving
the role and phase. Existing recovery credentials remain subject to their
normal expiry and consumption rules. Database owners and administrators who
can bypass grants or disable triggers remain trusted; these protections are
not a boundary against a hostile database administrator.

The owner-only start snapshot supports reconciliation: a transport failure can
mean the transaction committed, so check canonical state before repeating;
an owning host's repeat reports the existing start without a second event.
Storage verification is a preflight, not part of the database transaction.
Never repin, fall back to the active pointer, or reverse a committed phase to
handle an outage.

The applied `get_guest_membership` and `get_lobby_party_pin` reads remain
LOBBY-only for older apps. M3.5 guest reads use the service-only
`list_guest_party_states` (`20261129040000`) through
[`readGuestParties`](../../src/lib/lobby/guest-core.ts), so a guest resumes a
LOBBY or ACT_1 party on reload and after recovery. Phase-aware host reads use
[`readHostRoster`](../../src/lib/host/read-core.ts); readiness uses
[`checkGameReadiness`](../../src/lib/game/readiness-core.ts) and does not
execute a command. The host start action is gated by the server-only
`GAME_START_ENABLED` setting, off by default. Previously delivered content
cannot be globally revoked by recovery.

Review migrations and their tests and back up the database and private
Storage before any separately authorized owner-operated deployment. Apply
approved additive migrations in dependency order: active mystery lobbies
(`20261126000000`), dossier snapshot (`20261127000000`), then game start
(`20261129000000`), followed by the M3.3 gameplay snapshot migration
(`20261129010000`), then host phase reads (`20261129030000`) and player phase
reads (`20261129040000`) before an app that depends on them. The full M3.5
sequence, start gate and rollback limits are in
[Production operations](../production-operations.md#game-start-release-gate-m35). Check the target's actual
migration history first; do not rewrite applied migrations or infer deployment. Keep
Production start disabled; neither these migrations nor a passing test authorizes
activation, publication, or a Production start. Retain the schema and pinned
objects during app rollback, and do not roll back to an incompatible app after
any start. No agent-operated Production migration or deployment is permitted.

## Read authorization and projection

**M3.3 repository implementation:** server authorization and projection use
[`gameplay-core.ts`](../../src/lib/mystery-content/gameplay-core.ts) and
[`gameplay-projection.ts`](../../src/lib/mystery-content/gameplay-projection.ts),
with [`/api/lobby/[partyId]/public-content`](../../src/app/api/lobby/%5BpartyId%5D/public-content/route.ts)
and [`/api/lobby/[partyId]/own-content`](../../src/app/api/lobby/%5BpartyId%5D/own-content/route.ts)
routes. The
[`dossier-core.ts`](../../src/lib/mystery-content/dossier-core.ts) and
[`dossier` route](../../src/app/api/lobby/%5BpartyId%5D/dossier/route.ts)
use the same authorization for `LOBBY` and `ACT_1`. These repository changes
do not establish deployment. Public reads require an owning host or member;
own reads require an assigned participant. The new gameplay routes return 404
for unauthorized reads and 503 for unavailable reads. The existing dossier
route deliberately returns a generic 404 for both. All three return 403 for
origin failures and private/no-store responses.

Use a coherent service-only read snapshot of party, phase, revision, exact pin, host authority and optional caller's participant/assignment, with explicit host vs player permissions. Can extend existing RPC contract or introduce versioned successor for compatibility; no browser table access. Verify session/principal before load and again after load, and compare fresh snapshot including phase/version, pin, participant/assignment and authority before returning; fail closed on changed context. Host role requires verified host identity and actual ownership. A playing host has both scopes independently; guest cannot enumerate other memberships except own party list. Unknown or unsupported phase fails closed; use explicit phase ranking table (never lexical string comparison).

| Projection | LOBBY | ACT_1 | Later design |
|---|---|---|---|
| Host operational roster | Owner only | Owner only, immutable role roster/recovery | No private content ever |
| Safe current party metadata | Host/member | Host/member | Phase, advisory clock, safe name/title, own assignment where applicable |
| Public narration/items | No released act material | Owner or member, ACT_1 PUBLIC items and ordered events | Cumulative released public events/items |
| Starting dossier | Assigned member only | Same assigned member | Retained through game while authorized |
| Objectives | None | Assigned member, ACT_1 own only | Current act only; finale empty unless approved |
| Private items | None | Assigned member, ACT_1 matching CHARACTER audience | Cumulative authorized items |
| Murderer briefing | None | Assigned murderer only | Retained for same role; public reveal is separate |
| Solution | None | None | Separate explicit reveal gate, not implemented |

Construct distinct allowlisted DTOs; never serialize package or spread item fields. Public event: id, releasePhase, order, script. Item: id, releasePhase, kind, text; omit essential/provenance (editorial metadata may reveal truth), audience IDs unless needed and reviewed. Objective: id, description, optional target public label; only own current act. Starting dossier uses existing public identity/biography/relationships/prompts shape. Briefing: guiltNotice, motive, method, timeline, coverStory only in owner's own eligible private character projection; no culprit ID or marker elsewhere. No motive/method answer lists or supporting solution IDs in M3. Public narration and public evidence preserve authored literal text and distinguish evidence vs rumor/knowledge. Render plain text; no authored HTML. No mandatory completion/read receipts. No host aggregate private counts, no special notifications.

The dossier endpoint supports LOBBY and ACT_1 continuity; separate same-origin authenticated on-demand public and own-content routes return released gameplay projections. No caller-selected character/principal/phase; only party identifier. Public content can be shown automatically after verified phase, private content only on deliberate open or revalidation of an already-open section. Every response including errors is private/no-store, dynamic, no prefetch or RSC serialization of private text. The gameplay routes distinguish unauthorized from temporary unavailable without leaking other party existence; the dossier route keeps its generic denial. No URL secrets, browser persistence or logs. Already viewed secrets cannot be recalled; fresh checks narrow but cannot eliminate concurrent revocation race after final read.

## UI and synchronization

Host readiness is derived from current roster and published eligibility; no presence, push permission or dossier-read requirement. UI must wait for hydration and valid command inputs; explicit confirmation warns irreversible start and closed admission. Successful command reconciles canonical state, not just action feedback. Both host and guest views support LOBBY and ACT_1; keep same-party navigation and stable participant identity; separate phase label and current-act guide from host-only recovery and operations. Public opening script released at committed start (no pre-start script leak); host reads aloud; all members can reference it. Advisory elapsed time from phase_started_at; no countdown trigger, pause or extension controls in M3. Use 30-minute pacing targets per act and finale.

Private views use generation guard scoped to session, party, participant, character, phase and version. Clear on close, context change, failed sync, offline, hidden, pagehide/popstate; resume only after fresh verified snapshot, discard old responses. When phase changes, clear prior private view and show identical generic new-act notice for all; private content available by deliberate open. Keep public last-known state marked stale, no private offline access or queued writes. Push or foreground event triggers reconciliation, never unlocks content. One in-flight sync per selected party; list sync minimal safe metadata, no eager full-package load for every membership; preserve multiple-party isolation. Coalesce triggers, retain bounded backoff, no automatic mutation replay. Old principal loses future reads after recovery, old browser clears on detection; no promise to revoke already delivered content/JWT globally.

## Delivery gates and implementation slices

| Slice | Deliverable / acceptance |
|---|---|
| M3.2 | Additive phase/event migration and service-only start command, atomic races, RLS, pin and legacy tests. No user-accessible start action yet. Active read compatibility and recovery contracts must land before enabling start. |
| M3.3 | Repository implementation: phase-aware public/own projections, dossier read and coherent snapshot; synthetic-sentinel service tests. No premature release or deployment implied. |
| M3.4 | Host readiness, confirmation and canonical reconciliation; phase-aware host views and recovery operations. Keep start action disabled/unreachable in deployed app until M3.5 complete. |
| M3.5 | Player Act I UI, recovery and lifecycle synchronization, public narration, generic notice; synthetic end-to-end start. Enable start surface only when entire slice is safe; owner-controlled deployment gate, Production active pointer stays unset. |
| M3.6 | Optional party name (nullable, bounded plain text, owner set/edit; exact limit proposed 80 chars), multiple party selection and scoped deep links. Do not require names or single active game. |
| M3.7 | PWA manifest/service worker and optional private subscription lifecycle, device permission UX, no private cache. |
| M3.8 | Transactional notification outbox and delivery worker per [Web Push design](web-push.md); no provider dependency or phase blocking. |
| M3.9 | Comprehensive security, concurrency, reliability, physical-device acceptance and operational runbook. |

No real Blackwood content, ACT_2+, scoring, reveal, forced start, replacement, or automatic progression. No production migration/deploy/activation by coding agent. Every new migration owner-applied only after separate review; preserve old runtime compatibility during additive migration or document coordinated rollout and rollback. Rollback app after active start must not strand ACT_1 parties; retain compatible read path or block start until deployment validated; never reverse phase in DB. Existing legacy parties preserved. Actual content activation and editorial approval separate.

## Test matrix

- pgTAP: RLS/privilege and pinned search paths for new tables/RPCs; phase/status/time invariants, event uniqueness, rollback on failed event insert, exact roster and pin, nonhost/anonymous/operator denied, no new admissions or role changes after start, recovery allowed and old identity denied.
- Real concurrent DB tests: join/assign/remove/recovery vs start with both legal orderings, stale host command, duplicate simultaneous starts, idempotent lost-response retry, no skipped phase or duplicate event, unrelated parties independent.
- Unit/projection: every phase × audience, public event order, objectives current only, cumulative items, murderer before/after, playing/nonplaying host, no solution or metadata leak, invalid package/unknown phase/failed or changed auth snapshot, invalid direct requests and no-store headers.
- Production-build desktop/mobile local integration: all eight participants, host playing and not, incomplete/legacy start rejection, one real start with two host tabs, public announcement/own objectives/dossier/briefing, other sentinels absent from HTML/RSC/JS/poll/admin/storage, recover after start and deny old session, reload, foreground/back-forward/bfcache where supported, offline/reconnect, delayed responses, failed sync and multiple-party scope. No private endpoint retry to make denial pass. Safe diagnostics only.
- Push: separate tests in [notification design](web-push.md). Full independent current-head CI and shared local:supabase commands; focused repeated tests for races, three full runs for final milestone evidence. Physical iOS/Android device checks separate from Chromium emulation. Report limits and do not label local measurements Production performance.

## Open technical and product items

Changes to this contract require owner review. Implementation details such as exact RPC/DTO names and SQL migration split may be chosen within invariants. Editorial timeline continuity, objective completeness, clue provenance, accusation lock/absent votes and scoring remain open; do not fabricate content. Production backup/recovery, public spoiler history and preview isolation remain separate. No assumption of instantaneous synchronization or guaranteed push delivery.
