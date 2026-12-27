"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { GameplayOwnCharacterProjection } from "@/lib/mystery-content/gameplay-projection";
import { INVALIDATE_PRIVATE_UI } from "./my-character";
import {
  ACT_ONE_NOTICE, ITEM_KIND_LABELS, OwnContentLifecycle, PublicContentRequest, cumulativeClues, publicStateAfter,
  type GameplayPublicState, type GameplayViewContext,
} from "./gameplay-client";

type Section = "character" | "objectives" | "clues";
type Props = GameplayViewContext & { audience: "host" | "player"; reconciliation: number };
type PublicState = GameplayPublicState;
type OwnState = {
  key: string; generation: number; loading: boolean; content: GameplayOwnCharacterProjection | null; error: boolean;
};

const NO_SECTIONS: ReadonlySet<Section> = new Set();
const ALL_SECTIONS: ReadonlySet<Section> = new Set(["character", "objectives", "clues"]);
const primary = "min-h-11 rounded bg-amber-300 px-4 py-2 font-semibold text-gray-950 disabled:opacity-50";
const secondary = "min-h-11 rounded border border-gray-500 px-4 py-2 underline";
const panel = "space-y-3 rounded border border-gray-600 p-4";

// Hide rendered private nodes synchronously; they unmount on the next render.
function hidePrivate(root: HTMLElement | null) {
  root?.querySelectorAll<HTMLElement>("[data-private]").forEach((node) => { node.hidden = true; });
}

/**
 * One Act I view for players and the host. Public content is read
 * automatically after a validated sync; private content is read only when a
 * section is deliberately opened, and never without a fresh validated context.
 */
export function ActGameplay(props: Props) {
  const { partyId, version, participantId, characterId, phaseStartedAt, context, isHost, audience, reconciliation } = props;
  const stable = JSON.stringify([partyId, participantId, characterId, phaseStartedAt]);
  const privateKey = JSON.stringify([stable, version]);
  const key = JSON.stringify([privateKey, context, isHost]);
  const [lifecycle] = useState(() => new OwnContentLifecycle());
  const [publicRequest] = useState(() => new PublicContentRequest());
  const [publicState, setPublicState] = useState<PublicState | null>(null);
  const [publicAttempt, setPublicAttempt] = useState(0);
  const [ownState, setOwnState] = useState<OwnState | null>(null);
  const [openState, setOpenState] = useState<{ key: string; sections: ReadonlySet<Section> } | null>(null);
  const [noticeDismissed, setNoticeDismissed] = useState<string | null>(null);
  const [clock, setClock] = useState<number | null>(null);
  const privateContent = useRef<HTMLDivElement>(null);
  const playing = participantId !== null && characterId !== null;

  const close = useCallback(() => {
    hidePrivate(privateContent.current);
    lifecycle.close();
    setOwnState(null);
    setOpenState(null);
  }, [lifecycle]);

  useLayoutEffect(() => {
    const suspend = () => {
      hidePrivate(privateContent.current);
      if (lifecycle.suspend()) {
        setOwnState({ key: privateKey, generation: lifecycle.token(), loading: true, content: null, error: false });
      }
    };
    const invalidate = (event: Event) => {
      if (event instanceof CustomEvent && event.detail?.reset) {
        // Identity, party, phase or revision changed: nothing last-known may remain.
        // Reject any public read begun before the reset, then read again for the current context:
        // a reset that leaves this party's view unchanged must not strand it without content.
        close();
        publicRequest.invalidate();
        setPublicState(null);
        setPublicAttempt((n) => n + 1);
      } else suspend();
    };
    const visibility = () => { if (document.visibilityState !== "visible") suspend(); };
    window.addEventListener(INVALIDATE_PRIVATE_UI, invalidate);
    window.addEventListener("pagehide", suspend);
    window.addEventListener("pageshow", suspend);
    window.addEventListener("popstate", suspend);
    window.addEventListener("offline", suspend);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener(INVALIDATE_PRIVATE_UI, invalidate);
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("pageshow", suspend);
      window.removeEventListener("popstate", suspend);
      window.removeEventListener("offline", suspend);
      document.removeEventListener("visibilitychange", visibility);
      lifecycle.close();
    };
  }, [lifecycle, close, privateKey, publicRequest]);

  useEffect(() => {
    if (audience !== "host") return;
    const update = () => setClock(Date.now());
    update();
    const timer = setInterval(update, 30000);
    return () => clearInterval(timer);
  }, [audience]);

  useEffect(() => {
    if (!context) return;
    const expected = { partyId, version, participantId, characterId, phaseStartedAt, context, isHost };
    const load = async () => {
      setPublicState((previous) => ({
        stable, key, status: "loading", content: previous?.stable === stable ? previous.content : null,
      }));
      const read = await publicRequest.read(expected);
      if (read.kind === "superseded") return;
      if (read.kind === "denied") {
        // Authorization was refused: nothing last-known, public or private, may remain visible.
        close();
      }
      setPublicState((previous) => publicStateAfter(previous, read, stable, key));
    };
    void load();
    return () => publicRequest.invalidate();
  }, [partyId, version, participantId, characterId, phaseStartedAt, context, isHost, stable, key, publicAttempt, close, publicRequest]);

  const sections = openState?.key === privateKey ? openState.sections : NO_SECTIONS;
  const own = ownState?.key === privateKey && lifecycle.isCurrent(ownState.generation) ? ownState : null;
  const load = useCallback(async () => {
    if (!context || !participantId || !characterId ||
        document.visibilityState !== "visible" || !navigator.onLine) return;
    const generation = lifecycle.begin();
    setOwnState({ key: privateKey, generation, loading: true, content: null, error: false });
    const read = await lifecycle.request.read({ partyId, version, participantId, characterId, phaseStartedAt, context, isHost });
    if (!lifecycle.isCurrent(generation) || read.kind === "superseded") return;
    if (read.kind === "denied") {
      // Authorization was refused: clear everything shown, public included, until a fresh authorized read.
      close();
      publicRequest.invalidate();
      setPublicState((previous) => publicStateAfter(previous, { kind: "denied" }, stable, key));
      return;
    }
    const content = read.kind === "ok" ? read.content : null;
    setOwnState({ key: privateKey, generation, loading: false, content, error: !content });
  }, [characterId, close, context, isHost, key, lifecycle, participantId, partyId, phaseStartedAt, privateKey, publicRequest, stable, version]);
  useEffect(() => {
    if (context && lifecycle.shouldResume()) {
      void Promise.resolve().then(() => {
        if (lifecycle.shouldResume()) void load();
      });
    }
  }, [context, load, reconciliation, lifecycle]);

  const show = (wanted: ReadonlySet<Section>) => {
    if (!context || !playing) return;
    setOpenState({ key: privateKey, sections: new Set([...sections, ...wanted]) });
    if (!own?.content) void load();
  };
  const hide = (section: Section) => {
    const remaining = new Set([...sections].filter((entry) => entry !== section));
    if (remaining.size === 0) close();
    else setOpenState({ key: privateKey, sections: remaining });
  };

  const shown = publicState?.stable === stable ? publicState : null;
  const publicContent = shown?.content ?? null;
  const publicStale = !!publicContent && (!context || shown?.key !== key || shown.status !== "ready");
  const content = context && own?.content ? own.content : null;
  const elapsed = clock !== null && phaseStartedAt
    ? Math.max(0, Math.floor((clock - Date.parse(phaseStartedAt)) / 60000)) : null;
  const clues = cumulativeClues(publicContent?.items ?? [], sections.has("clues") && content ? content.items : null);
  const privateStatus = (section: Section) => !sections.has(section) ? null :
    !context || own?.loading || !own ? <p role="status">{context ? "Loading your information…" : "Waiting to reconnect…"}</p> :
    own.error ? <div role="status" className="space-y-2"><p>Your information is unavailable.</p>
      <button type="button" className={secondary} onClick={() => void load()}>Retry</button></div> : null;
  const toggle = (section: Section, label: string, closeLabel: string) => sections.has(section)
    ? <button type="button" className={secondary} onClick={() => hide(section)}>{closeLabel}</button>
    : <button type="button" className={primary} disabled={!context} onClick={() => show(new Set([section]))}>{label}</button>;

  return <section className="mt-6 space-y-4" aria-label="Act I">
    <h2 className="text-2xl font-semibold">Act I</h2>
    {noticeDismissed !== phaseStartedAt && <div role="status" aria-label="Act notice" className="space-y-3 rounded border border-amber-300 p-4">
      <p>{ACT_ONE_NOTICE}</p>
      <div className="flex flex-wrap gap-3">
        {playing && <button type="button" className={primary} disabled={!context} onClick={() => show(ALL_SECTIONS)}>Review my information</button>}
        <button type="button" className={secondary} onClick={() => setNoticeDismissed(phaseStartedAt)}>Dismiss</button>
      </div>
    </div>}
    {audience === "host" ? <>
      <p>Read the public announcements aloud and guide the players through the act. The suggested pace is 30 minutes; nothing advances automatically.</p>
      {phaseStartedAt && <p>Started: <time dateTime={phaseStartedAt}>{phaseStartedAt}</time></p>}
      {elapsed !== null && Number.isFinite(elapsed) && <p>Elapsed time: {elapsed} min (advisory)</p>}
    </> : <p>Your host reads the public announcements aloud. Play happens in person; use this page as a reference when you need it.</p>}

    <section className={panel} aria-label="Public announcements">
      <h3 className="text-xl font-semibold">Public announcements</h3>
      {publicStale && <p role="status">Showing the last known public information. It may be out of date until this page reconnects.</p>}
      {publicContent ? (publicContent.events.length
        ? publicContent.events.map((event) => <p key={event.id} className="whitespace-pre-wrap">{event.script}</p>)
        : <p>No public announcements have been released.</p>)
        : shown?.status === "denied" ? <div role="status" className="space-y-2">
          <p>This page no longer has access to this party’s content. Reload the page or ask the host for help.</p>
          <button type="button" className={secondary} onClick={() => setPublicAttempt((n) => n + 1)}>Retry</button></div>
        : shown?.status === "error" && context ? null : <p role="status">Checking public content…</p>}
      {shown?.status === "error" && context && <div role="status" className="space-y-2">
        <p>{publicContent ? "Public information could not be refreshed." : "Public content is unavailable."}</p>
        <button type="button" className={secondary} onClick={() => setPublicAttempt((n) => n + 1)}>Retry</button></div>}
    </section>

    <div ref={privateContent} className="space-y-4">
      {playing ? <>
        <section className={panel} aria-label="My Character">
          <h3 className="text-xl font-semibold">My Character</h3>
          {toggle("character", "My Character", "Close My Character")}
          {privateStatus("character")}
          {sections.has("character") && content && <article data-private className="space-y-3">
            {content.briefing && <section className="space-y-2 rounded border-2 border-red-400 p-3" aria-label="Your private briefing">
              <h4 className="text-lg font-semibold">Your private briefing</h4>
              <p className="text-sm">Only you receive this briefing. Keep it to yourself.</p>
              <p className="whitespace-pre-wrap font-semibold">{content.briefing.guiltNotice}</p>
              {([["motive", "Motive"], ["method", "Method"], ["timeline", "Timeline"], ["coverStory", "Cover story"]] as const).map(([field, label]) =>
                <div key={field}><h5 className="font-semibold">{label}</h5><p className="whitespace-pre-wrap">{content.briefing![field]}</p></div>)}
            </section>}
            <h4 className="text-lg font-semibold">{content.dossier.character.publicName}</h4>
            <p className="text-amber-200">{content.dossier.character.archetype}</p>
            <h5 className="font-semibold">Biography</h5>
            <p className="whitespace-pre-wrap">{content.dossier.biography}</p>
            <h5 className="font-semibold">Relationships</h5>
            {content.dossier.relationships.length ? <ul className="space-y-2">{content.dossier.relationships.map((relationship) =>
              <li key={relationship.characterId}><strong>{relationship.publicName}</strong><p className="whitespace-pre-wrap">{relationship.perspective}</p></li>)}</ul>
              : <p>No relationships are listed.</p>}
            <h5 className="font-semibold">Prompts</h5>
            {content.dossier.interpersonalPrompts.length ? <ul className="list-disc space-y-2 pl-5">{content.dossier.interpersonalPrompts.map((prompt, index) =>
              <li key={index} className="whitespace-pre-wrap">{prompt}</li>)}</ul> : <p>No prompts are listed.</p>}
          </article>}
        </section>

        <section className={panel} aria-label="My Objectives">
          <h3 className="text-xl font-semibold">My Objectives</h3>
          <p className="text-sm">Objectives for the current act. They are optional prompts, not tasks to record.</p>
          {toggle("objectives", "My Objectives", "Close My Objectives")}
          {privateStatus("objectives")}
          {sections.has("objectives") && content && (content.objectives.length
            ? <ul data-private className="list-disc space-y-2 pl-5">{content.objectives.map((objective) =>
              <li key={objective.id}><p className="whitespace-pre-wrap">{objective.description}</p>
                {objective.targetPublicName && <p className="text-sm">About: {objective.targetPublicName}</p>}</li>)}</ul>
            : <p>You have no objectives for this act.</p>)}
        </section>
      </> : <p className={panel}>You are not playing a character in this party, so only public information is shown here.</p>}

      <section className={panel} aria-label="Clues & Information">
        <h3 className="text-xl font-semibold">Clues &amp; Information</h3>
        <p className="text-sm">Evidence is official. Personal knowledge and rumors may be mistaken or misleading.</p>
        {playing && toggle("clues", "Show my private clues", "Hide my private clues")}
        {privateStatus("clues")}
        {!publicContent ? (shown?.status === "denied" ? null : <p role="status">Checking public content…</p>) : clues.length
          ? <ul className="space-y-3">{clues.map(({ item, scope }) =>
            <li key={item.id} data-private={scope === "own" ? "" : undefined} className="rounded border border-gray-700 p-3">
              <p className="text-sm font-semibold text-amber-200">{ITEM_KIND_LABELS[item.kind]} · {scope === "public" ? "Public" : "Private to you"}</p>
              <p className="whitespace-pre-wrap">{item.text}</p></li>)}</ul>
          : <p>{sections.has("clues") && content || !playing
            ? "No clues or information have been released yet."
            : "No public clues have been released yet."}</p>}
      </section>
    </div>
  </section>;
}
