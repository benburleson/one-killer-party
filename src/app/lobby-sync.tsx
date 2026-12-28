"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { invalidatePrivateUI, MyCharacter } from "./my-character";
import { hostVersionMatches } from "./dossier-client";
import { StartReadiness } from "./host/start-readiness";
import { ActGameplay } from "./act-gameplay";
import { LobbySyncLoop } from "./lobby-sync-core";

export function useLobbySync(
  url: string | null,
  onSnapshot: (snapshot: unknown) => void,
  onUnauthorized: () => void,
  onUnavailable: () => void,
) {
  const handlers = useRef({ onSnapshot, onUnauthorized, onUnavailable });
  useEffect(() => { handlers.current = { onSnapshot, onUnauthorized, onUnavailable }; }, [onSnapshot, onUnauthorized, onUnavailable]);
  const loop = useRef<LobbySyncLoop | null>(null);
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    if (!url) return;
    const sync = new LobbySyncLoop(url, {
      fetch: (input, init) => fetch(input, init),
      visible: () => document.visibilityState === "visible",
      online: () => navigator.onLine,
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    }, () => ({
      ...handlers.current,
      invalidate: (reset?: boolean) => invalidatePrivateUI(reset),
      reconnecting: setReconnecting,
    }));
    loop.current = sync;
    const reconcile = () => sync.reconcile();
    const restore = () => sync.restore();
    const hide = () => sync.hide();
    document.addEventListener("visibilitychange", reconcile);
    window.addEventListener("online", reconcile);
    window.addEventListener("offline", reconcile);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restore);
    window.addEventListener("popstate", restore);
    sync.reconcile();
    return () => {
      sync.stop();
      if (loop.current === sync) loop.current = null;
      document.removeEventListener("visibilitychange", reconcile);
      window.removeEventListener("online", reconcile);
      window.removeEventListener("offline", reconcile);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("popstate", restore);
    };
  }, [url]);

  const refresh = useCallback(() => loop.current?.reconcile(), []);
  const resync = useCallback(() => loop.current?.resync(), []);
  return { reconnecting, refresh, resync };
}

export function HostLobbySync({ partyId, version, participantId, characterId, dossierAvailable, phase, phaseStartedAt, readiness, startEnabled }: {
  partyId: string; version: number; participantId: string | null; characterId: string | null; dossierAvailable: boolean;
  phase: "LOBBY" | "ACT_1"; phaseStartedAt: string | null; startEnabled: boolean;
  readiness: "ready" | "incomplete" | "unavailable" | "already_started" | "stale" | null;
}) {
  const router = useRouter();
  const [validatedVersion, setValidatedVersion] = useState<number | null>(null);
  const [reconciliation, setReconciliation] = useState(0);
  // Synchronous count of confirmed syncs; state updates may still be queued when an action settles.
  const reconciled = useRef(0);
  const [context, setContext] = useState<string | null>(null);
  const { reconnecting, refresh, resync } = useLobbySync(
    `/host/${partyId}/sync`,
    (data) => {
      if (!data || typeof data !== "object" || !("version" in data) ||
          !Number.isSafeInteger(data.version) || (data.version as number) < 0 ||
          !("status" in data) || !("phaseStartedAt" in data) ||
          !("context" in data) || typeof data.context !== "string") {
        throw new Error("Invalid lobby snapshot");
      }
      if (!hostVersionMatches(version, data.version as number) ||
          data.status !== phase || data.phaseStartedAt !== phaseStartedAt) {
        invalidatePrivateUI(true);
        setValidatedVersion(null);
        setContext(null);
        router.refresh();
      } else {
        setContext(data.context);
        setValidatedVersion(version);
        reconciled.current += 1;
        setReconciliation(reconciled.current);
      }
    },
    () => router.refresh(),
    () => { setValidatedVersion(null); setContext(null); },
  );
  // A new server version arrives unvalidated; check it now instead of waiting for the next poll.
  const shownVersion = useRef(version);
  useEffect(() => {
    if (shownVersion.current === version) return;
    shownVersion.current = version;
    refresh();
  }, [version, refresh]);
  return <>
    {reconnecting && <p role="status" className="mt-2 text-sm">Reconnecting to the lobby…</p>}
    {readiness && <StartReadiness partyId={partyId} version={version} readiness={readiness}
      validated={validatedVersion === version} startEnabled={startEnabled} reconciliation={reconciliation}
      reconciled={() => reconciled.current} resync={resync} />}
    {phase === "LOBBY" && participantId && <MyCharacter partyId={partyId} participantId={participantId} characterId={characterId}
      available={dossierAvailable} validated={validatedVersion === version} contextVersion={version}
      reconciliation={reconciliation} />}
    {phase === "ACT_1" && <ActGameplay key={partyId} audience="host" isHost partyId={partyId} version={version}
      participantId={participantId} characterId={characterId} phaseStartedAt={phaseStartedAt}
      context={validatedVersion === version ? context : null} reconciliation={reconciliation} />}
  </>;
}
