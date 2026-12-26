"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { startParty, type StartActionState } from "./actions";
import { startAwaitingCanonical } from "./start-retry";

type Readiness = "ready" | "incomplete" | "unavailable" | "already_started" | "stale";

const messages: Partial<Record<NonNullable<StartActionState["outcome"]>, string>> = {
  active: "The party has started. Loading Act I…",
  conflict: "The party changed before it could start. Review the current roster and try again.",
  not_ready: "The party is not ready to start. All eight players need distinct character assignments.",
  unavailable: "The party could not be started. Refresh the party and try again.",
  disabled: "Starting is turned off for this deployment. Nothing was changed.",
  unknown: "The start could not be confirmed. Do not start again yet: check the party status first.",
};

export function StartReadiness({ partyId, version, readiness, validated, startEnabled, reconciliation, reconciled, resync }: {
  partyId: string; version: number; readiness: Readiness; validated: boolean;
  /** Display only; the server checks its own release gate on every start. */
  startEnabled: boolean;
  /** Increments after each sync that confirmed this exact party revision. */
  reconciliation: number;
  /** The current confirmed-sync count, including updates not yet rendered. */
  reconciled: () => number;
  /** Discards any in-flight sync and reads the party again. */
  resync: () => void;
}) {
  // A review belongs to one party revision; a changed roster must be reviewed again.
  const [review, setReview] = useState<{ version: number; confirmed: boolean } | null>(null);
  const confirming = review?.version === version;
  const confirmed = confirming && review.confirmed;
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const router = useRouter();
  const [state, action, pending] = useActionState(async (previous: StartActionState, form: FormData) => {
    // A lost response is an unknown outcome, never a failure that invites a blind retry.
    let result: StartActionState;
    try { result = await startParty(previous, form); } catch { result = { outcome: "unknown" }; }
    if (result.outcome === "unknown") {
      // Count only syncs read after this outcome: a poll that was in flight may predate the commit.
      setCheckedAt(reconciled());
      resync();
    }
    setReview((current) => current && { ...current, confirmed: false });
    return result;
  }, {});
  useEffect(() => {
    if (state.outcome === "active" || state.outcome === "conflict") router.refresh();
  }, [state, router]);
  // After an uncertain outcome, wait for a later canonical sync before another deliberate attempt.
  const awaitingCanonical = startAwaitingCanonical(state.outcome, checkedAt, reconciliation);
  const ready = readiness === "ready";
  return <section className="mt-8 space-y-3" aria-label="Start readiness">
    <h2 className="text-xl font-semibold">Start readiness</h2>
    {!validated ? <p role="status">Checking party status…</p> : <>
      {ready && <p>All eight assigned players and the mystery are ready.</p>}
      {readiness === "incomplete" && <p>The party is not ready. All eight players need distinct character assignments.</p>}
      {readiness === "unavailable" && <p>Readiness is unavailable. Try again when the party reconnects.</p>}
      {(readiness === "stale" || readiness === "already_started") &&
        <p>Party status changed. Refresh to see the current state.</p>}
      {!ready && <button type="button" className="min-h-11 underline" onClick={() => router.refresh()}>Refresh readiness</button>}
      {ready && !startEnabled && <p role="status">Starting is turned off for this deployment. It must be enabled by the owner before a party can start.</p>}
      {ready && !confirming &&
        <button type="button" className="min-h-11 rounded border border-amber-300 px-4 py-2" onClick={() => setReview({ version, confirmed: false })}>Review start</button>}
      {ready && confirming && <form action={action} className="space-y-3 rounded border border-amber-300 p-4">
        <input type="hidden" name="partyId" value={partyId} />
        <input type="hidden" name="version" value={version} />
        <p>Starting is irreversible and closes admission. No one can join, be removed or change character afterwards. Existing players can still be recovered.</p>
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" name="confirm" value="yes" required checked={confirmed}
            disabled={!startEnabled || pending} onChange={(event) => setReview({ version, confirmed: event.target.checked })} />
          I understand that starting Act I cannot be undone.
        </label>
        <button className="min-h-11 rounded bg-amber-300 px-4 py-2 font-semibold text-gray-950 disabled:opacity-50"
          disabled={!startEnabled || pending || !confirmed || awaitingCanonical}>Start party</button>{" "}
        <button type="button" className="min-h-11 underline" disabled={pending} onClick={() => setReview(null)}>Cancel</button>
      </form>}
      {pending && <p role="status">Starting the party…</p>}
      {!pending && state.outcome && <p role="status">{messages[state.outcome]}</p>}
      {!pending && (state.outcome === "unknown" || state.outcome === "unavailable" || state.outcome === "not_ready") &&
        <button type="button" className="min-h-11 underline" onClick={() => router.refresh()}>Check party status</button>}
    </>}
  </section>;
}
