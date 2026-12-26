"use client";

import { useActionState, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { joinParty, redeemRecovery, type GuestFormState } from "./actions";
import { ClearFragment } from "./clear-fragment";
import { TurnstileWidget } from "../turnstile-widget";
import { useLobbySync } from "../lobby-sync";
import { invalidatePrivateUI, MyCharacter } from "../my-character";
import { ActGameplay } from "../act-gameplay";
import {
  guestContextKey, parseGuestSync, pendingLobbyResolved, pendingLobbyStatus, selectionAfterAdmission,
  type GuestMembership, type GuestPartySummary, type PendingLobbyKind,
} from "./guest-lobby-state";

const button = "min-h-11 rounded bg-amber-300 px-4 py-2 font-semibold text-gray-950 disabled:opacity-50";
const field = "w-full rounded border border-gray-500 bg-gray-900 p-2 text-white";
const phaseLabel = { LOBBY: "Lobby", ACT_1: "Act I" } as const;

function WaitingLobby({ membership, refresh, validated, reconciliation }: { membership: GuestMembership; refresh: () => void; validated: boolean; reconciliation: number }) {
  return (
    <section className="mt-8 space-y-3 rounded border border-gray-600 p-4" aria-label="Your guest lobby">
      <h2 className="text-xl font-semibold">You’re in the lobby</h2>
      <p>Party: {membership.partyId}</p>
      <p>Status: {membership.status}</p>
      <p>Your display name: {membership.displayName}</p>
      {membership.assignedCharacter ? (
        <article className="rounded border border-amber-300 p-3" aria-label="Your assigned public character">
          <h3 className="text-xl font-semibold">{membership.assignedCharacter.publicName}</h3>
          <p className="text-amber-200">{membership.assignedCharacter.archetype}</p>
          <p>{membership.assignedCharacter.description}</p>
        </article>
      ) : <p>Waiting for the host to assign your character.</p>}
      <MyCharacter partyId={membership.partyId} participantId={membership.participantId}
        characterId={membership.assignedCharacterId} available={membership.dossierAvailable} validated={validated} reconciliation={reconciliation}
        contextVersion={membership.version} />
      <button
        type="button"
        className="text-sm text-amber-300 underline"
        onClick={refresh}
      >
        Refresh assignment
      </button>
    </section>
  );
}

function JoinForm({
  code,
  setCode,
  onJoined,
  onPending,
}: {
  code: string;
  setCode: (value: string) => void;
  onJoined: (membership: NonNullable<GuestFormState["membership"]>) => void;
  onPending: (kind: "joined" | "recovered", target?: GuestFormState["recoveryTarget"]) => void;
}) {
  const [state, action, pending] = useActionState(joinParty, {});
  const [verified, setVerified] = useState(false);
  useEffect(() => {
    if (state.membership) {
      setCode("");
      onJoined(state.membership);
    } else if (state.projectionPending) {
      setCode("");
      onPending(state.projectionPending);
    }
  }, [state.membership, state.projectionPending, setCode, onJoined, onPending]);
  return (
    <>
      {!state.membership && !state.projectionPending && (
        <form action={action} className="mt-6 space-y-4">
          <label className="block">Eight-character invitation code
            <input
              className={field}
              name="code"
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={8}
              required
            />
          </label>
          <label className="block">Your display name
            <input className={field} name="displayName" autoComplete="nickname" maxLength={50} required />
          </label>
          <TurnstileWidget action="guest_join" pending={pending} onVerifiedChange={setVerified} />
          <button className={button} disabled={pending || !verified}>Join party</button>
          {state.message && <p role="status">{state.message}</p>}
        </form>
      )}
    </>
  );
}

function RecoveryForm({
  onRecovered,
  onPending,
}: {
  onRecovered: (membership: NonNullable<GuestFormState["membership"]>) => void;
  onPending: (kind: "joined" | "recovered", target?: GuestFormState["recoveryTarget"]) => void;
}) {
  const [state, action, pending] = useActionState(redeemRecovery, {});
  const [verified, setVerified] = useState(false);
  const [token, setToken] = useState("");
  useEffect(() => {
    if (state.membership) onRecovered(state.membership);
    else if (state.projectionPending) onPending(state.projectionPending, state.recoveryTarget);
  }, [state.membership, state.projectionPending, state.recoveryTarget, onRecovered, onPending]);
  if (state.membership || state.projectionPending) return null;
  return (
    <form action={action} className="mt-8 space-y-4 border-t border-gray-600 pt-6">
      <h2 className="text-xl font-semibold">Recover a guest session</h2>
      <p>Use the one-time credential given to you by the host after they verified your identity.</p>
      <label className="block">Recovery credential
        <input
          className={field}
          name="recoveryToken"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          required
        />
      </label>
      <TurnstileWidget action="guest_recovery" pending={pending} onVerifiedChange={setVerified} />
      <button className={button} disabled={pending || !verified}>Recover membership</button>
      {state.message && <p role="status">{state.message}</p>}
    </form>
  );
}

function ActiveParty({ membership, context, reconciliation }: {
  membership: GuestMembership; context: string | null; reconciliation: number;
}) {
  return <>
    <section className="mt-6 space-y-2 rounded border border-gray-600 p-4" aria-label="Your party">
      <p>Playing as {membership.displayName}</p>
      {membership.assignedCharacter && <p>
        <strong>{membership.assignedCharacter.publicName}</strong>
        <span className="text-amber-200"> · {membership.assignedCharacter.archetype}</span>
      </p>}
    </section>
    <ActGameplay key={membership.partyId} audience="player" isHost={membership.isHost}
      partyId={membership.partyId} version={membership.version} participantId={membership.participantId}
      characterId={membership.assignedCharacterId} phaseStartedAt={membership.phaseStartedAt}
      context={context} reconciliation={reconciliation} />
  </>;
}

function summaryOf({ partyId, participantId, displayName, status, phaseStartedAt, version }: GuestPartySummary): GuestPartySummary {
  return { partyId, participantId, displayName, status, phaseStartedAt, version };
}

export function GuestEntry({ initialParties, initialSelected, requestedPartyId = null, hostSession = false, membershipUnavailable = false }: {
  initialParties: GuestPartySummary[];
  initialSelected: GuestMembership | null;
  requestedPartyId?: string | null;
  hostSession?: boolean;
  membershipUnavailable?: boolean;
}) {
  const [inviteCode, setInviteCode] = useState("");
  const [parties, setParties] = useState(initialParties);
  const [selected, setSelected] = useState(initialSelected);
  // An explicit selection only chooses among this session's own memberships.
  const [selectedId, setSelectedId] = useState(requestedPartyId);
  const [lostMembership, setLostMembership] = useState(false);
  const previousMembers = useRef(initialParties.map((party) => party.participantId));
  const previousContexts = useRef(guestContextKey(initialParties, initialSelected));
  const [recovering, setRecovering] = useState(false);
  const [validated, setValidated] = useState(false);
  const [context, setContext] = useState<string | null>(null);
  const [reconciliation, setReconciliation] = useState(0);
  const [awaitingLobby, setAwaitingLobby] = useState<PendingLobbyKind | null>(
    membershipUnavailable ? "existing" : null,
  );
  const pendingTarget = useRef<GuestFormState["recoveryTarget"]>(undefined);
  const [syncUnauthorized, setSyncUnauthorized] = useState(false);
  const select = useCallback((partyId: string | null) => {
    setSelectedId(partyId);
    // Reload and direct revisit resume this party; the identifier is not a secret or a grant.
    window.history.replaceState(window.history.state, "",
      partyId ? `/join?party=${encodeURIComponent(partyId)}` : "/join");
  }, []);
  const joined = useCallback((membership: GuestMembership) => {
    invalidatePrivateUI(true);
    setValidated(false);
    previousContexts.current = "";
    previousMembers.current = [...new Set([...previousMembers.current, membership.participantId])];
    setLostMembership(false);
    setRecovering(false);
    setAwaitingLobby(null);
    setSyncUnauthorized(false);
    setSelected(membership);
    setParties((current) => [...current.filter((item) => item.partyId !== membership.partyId), summaryOf(membership)]);
    // The admitted party replaces any earlier requested party, or the next sync would ask for the old one.
    select(selectionAfterAdmission({ membership }));
  }, [select]);
  const pendingProjection = useCallback((kind: "joined" | "recovered", target?: GuestFormState["recoveryTarget"]) => {
    invalidatePrivateUI(true);
    setValidated(false);
    setLostMembership(false);
    setInviteCode("");
    setSyncUnauthorized(false);
    pendingTarget.current = target;
    // A committed join whose projection is unavailable has no known party: drop the stale request.
    select(selectionAfterAdmission({ recoveryTarget: target }));
    setAwaitingLobby(kind);
  }, [select]);
  const { reconnecting, refresh } = useLobbySync(
    parties.length || awaitingLobby ? `/join/sync${selectedId ? `?party=${encodeURIComponent(selectedId)}` : ""}` : null,
    (data) => {
      const snapshot = parseGuestSync(data);
      if (!snapshot) throw new Error("Invalid lobby snapshot");
      const currentIds = snapshot.memberships.map((membership) => membership.participantId);
      const contexts = guestContextKey(snapshot.memberships, snapshot.selected);
      // A committed phase, revision, role or membership change clears every private view.
      if (previousContexts.current !== contexts) invalidatePrivateUI(true);
      previousContexts.current = contexts;
      if (previousMembers.current.some((id) => !currentIds.includes(id))) setLostMembership(true);
      previousMembers.current = currentIds;
      setParties(snapshot.memberships);
      setSelected(snapshot.selected);
      setContext(snapshot.context);
      setSyncUnauthorized(false);
      if (pendingLobbyResolved(awaitingLobby, pendingTarget.current ?? null, snapshot.memberships)) {
        pendingTarget.current = undefined;
        setAwaitingLobby(null);
        setRecovering(false);
      }
      setValidated(true);
      setReconciliation((value) => value + 1);
    },
    () => {
      setParties([]);
      setSelected(null);
      setContext(null);
      setLostMembership(true);
      setSyncUnauthorized(true);
      previousMembers.current = [];
    },
    () => setValidated(false),
  );
  const current = selected && parties.some((party) => party.partyId === selected.partyId) ? selected : null;
  const others = parties.filter((party) => party.partyId !== current?.partyId);
  return (
    <>
      <ClearFragment onCode={setInviteCode} />
      {reconnecting && !syncUnauthorized && (parties.length > 0 || awaitingLobby) && <p role="status" className="mt-4 text-sm">Reconnecting to the lobby…</p>}
      {lostMembership && <p role="status" className="mt-4">This browser no longer has access to that lobby. Ask the host for help.</p>}
      {awaitingLobby && (
        <section className="mt-8 space-y-3 rounded border border-amber-300 p-4" role="status">
          <p>{pendingLobbyStatus(awaitingLobby, syncUnauthorized).message}</p>
          {pendingLobbyStatus(awaitingLobby, syncUnauthorized).canRetry && <>
            <button type="button" className="underline" onClick={refresh}>Retry lobby</button>{" · "}
          </>}
          <a href="/join" className="underline">Reload lobby</a>
        </section>
      )}
      {current?.status === "LOBBY" && <div className="mt-8 space-y-4">
        <WaitingLobby key={current.participantId} membership={current} refresh={refresh} validated={validated} reconciliation={reconciliation} />
      </div>}
      {current?.status === "ACT_1" &&
        <ActiveParty membership={current} context={validated ? context : null} reconciliation={reconciliation} />}
      {others.length > 0 && !awaitingLobby && (
        <nav className="mt-8 space-y-2 rounded border border-gray-600 p-4" aria-label={current ? "Your other parties" : "Your parties"}>
          <h2 className="text-xl font-semibold">{current ? "Your other parties" : "Choose a party"}</h2>
          <ul className="space-y-2">{others.map((party) => (
            <li key={party.partyId}>
              <a className="inline-block min-h-11 break-all py-2 underline" href={`/join?party=${encodeURIComponent(party.partyId)}`}>
                {party.displayName} · {phaseLabel[party.status]} · {party.partyId}
              </a>
            </li>
          ))}</ul>
        </nav>
      )}
      {!parties.length && !awaitingLobby && hostSession && (
        <section className="mt-8 space-y-4 rounded border border-amber-300 p-4" role="status">
          <h2 className="text-xl font-semibold">Open this invitation in a private window</h2>
          <p>You’re signed in as a host in this browser. To join as a guest without replacing your host session, open the invitation in a private/incognito window or a different browser.</p>
          <p>Your host session here will stay signed in.</p>
          <Link href="/host" className="inline-block underline">Return to host dashboard</Link>
        </section>
      )}
      {!awaitingLobby && !hostSession && (
        <section className="mt-6 space-y-4">
          {recovering ? (
            <RecoveryForm onRecovered={joined} onPending={pendingProjection} />
          ) : !parties.length ? (
            <JoinForm code={inviteCode} setCode={setInviteCode} onJoined={joined} onPending={pendingProjection} />
          ) : null}
          <button
            type="button"
            className="min-h-11 text-sm text-amber-300 underline"
            onClick={() => setRecovering((value) => !value)}
          >
            {recovering ? (parties.length ? "Cancel recovery" : "Join with an invitation code instead") : "Lost access to your guest session? Recover it"}
          </button>
        </section>
      )}
    </>
  );
}
