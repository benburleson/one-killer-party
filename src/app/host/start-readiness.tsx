"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Readiness = "ready" | "incomplete" | "unavailable" | "already_started" | "stale";

export function StartReadiness({ readiness, validated }: { readiness: Readiness; validated: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const router = useRouter();
  return <section className="mt-8 space-y-3" aria-label="Start readiness">
    <h2 className="text-xl font-semibold">Start readiness</h2>
    {!validated ? <p role="status">Checking party status…</p> : <>
      {readiness === "ready" && <p>All eight assigned players and the mystery are ready.</p>}
      {readiness === "incomplete" && <p>The party is not ready. All eight players need distinct character assignments.</p>}
      {readiness === "unavailable" && <p>Readiness is unavailable. Try again when the party reconnects.</p>}
      {(readiness === "stale" || readiness === "already_started") &&
        <p>Party status changed. Refresh to see the current state.</p>}
      {readiness !== "ready" && <button type="button" className="underline" onClick={() => router.refresh()}>Refresh readiness</button>}
      {readiness === "ready" && !confirming &&
        <button type="button" className="rounded border border-amber-300 px-4 py-2" onClick={() => setConfirming(true)}>Review start</button>}
      {readiness === "ready" && confirming && <div className="space-y-2 rounded border border-amber-300 p-4">
        <p>Starting is irreversible and closes admission. Existing players can still be recovered.</p>
        <p>Starting is not available yet. Player views must be ready before it can be enabled.</p>
        <button type="button" disabled className="rounded bg-amber-300 px-4 py-2 text-gray-950 opacity-50">Start party</button>{" "}
        <button type="button" className="underline" onClick={() => setConfirming(false)}>Cancel</button>
      </div>}
    </>}
  </section>;
}
