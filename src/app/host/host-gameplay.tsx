"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { GameplayOwnCharacterProjection, GameplayPublicProjection } from "@/lib/mystery-content/gameplay-projection";
import { INVALIDATE_PRIVATE_UI } from "../my-character";
import { HostOwnRequest, parseHostPublic, type HostGameplayContext } from "./gameplay-client";

type Props = HostGameplayContext;

type ReadState<T> = { key: string; content: T | null; error: boolean; loading: boolean };

export function HostGameplay(props: Props) {
  const { partyId, version, participantId, characterId, phaseStartedAt, context } = props;
  const key = JSON.stringify([partyId, version, participantId, characterId, phaseStartedAt, context]);
  const [publicState, setPublicState] = useState<ReadState<GameplayPublicProjection> | null>(null);
  const [ownState, setOwnState] = useState<ReadState<GameplayOwnCharacterProjection> | null>(null);
  const [clock, setClock] = useState<number | null>(null);
  const [ownRequest] = useState(() => new HostOwnRequest());
  const privateContent = useRef<HTMLElement>(null);
  const generation = useRef(0);

  const close = useCallback(() => {
    if (privateContent.current) privateContent.current.hidden = true;
    generation.current++;
    ownRequest.invalidate();
    setOwnState(null);
  }, [ownRequest]);

  useLayoutEffect(() => {
    const requestGeneration = generation;
    const contentRef = privateContent;
    const hide = () => close();
    const visibility = () => { if (document.visibilityState !== "visible") hide(); };
    window.addEventListener(INVALIDATE_PRIVATE_UI, hide);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", hide);
    window.addEventListener("popstate", hide);
    window.addEventListener("offline", hide);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener(INVALIDATE_PRIVATE_UI, hide);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", hide);
      window.removeEventListener("popstate", hide);
      window.removeEventListener("offline", hide);
      document.removeEventListener("visibilitychange", visibility);
      requestGeneration.current++;
      ownRequest.invalidate();
      if (contentRef.current) contentRef.current.hidden = true;
    };
  }, [close, key, ownRequest]);

  useEffect(() => {
    const update = () => setClock(Date.now());
    update();
    const timer = setInterval(update, 30000);
    return () => clearInterval(timer);
  }, []);

  const [publicAttempt, setPublicAttempt] = useState(0);
  useEffect(() => {
    if (!context) return;
    const controller = new AbortController();
    const currentProps = { partyId, version, participantId, characterId, phaseStartedAt, context };
    const load = async () => {
      setPublicState({ key, content: null, error: false, loading: true });
      try {
        const response = await fetch(`/api/lobby/${encodeURIComponent(partyId)}/public-content`, {
          method: "POST", cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error("unavailable");
        const content = parseHostPublic(await response.json(), currentProps);
        if (!content) throw new Error("unavailable");
        if (!controller.signal.aborted) setPublicState({ key, content, error: false, loading: false });
      } catch {
        if (!controller.signal.aborted) setPublicState({ key, content: null, error: true, loading: false });
      }
    };
    void load();
    return () => controller.abort();
  }, [partyId, version, participantId, characterId, phaseStartedAt, context, key, publicAttempt]);

  const open = async () => {
    if (!context || !participantId || !characterId || document.visibilityState !== "visible" || !navigator.onLine) return;
    close();
    const token = generation.current;
    setOwnState({ key, content: null, error: false, loading: true });
    const content = await ownRequest.open(props);
    if (generation.current === token) {
      setOwnState({ key, content, error: !content, loading: false });
    }
  };
  const publicContent = context && publicState?.key === key ? publicState : null;
  const own = context && ownState?.key === key ? ownState : null;
  const elapsed = clock !== null && phaseStartedAt ? Math.max(0, Math.floor((clock - Date.parse(phaseStartedAt)) / 60000)) : null;
  return <section className="mt-8 space-y-4" aria-label="Act I">
    <h2 className="text-xl font-semibold">Act I</h2>
    <p>Read the opening aloud and guide the players through the act. The suggested pace is 30 minutes.</p>
    {phaseStartedAt && <p>Started: <time dateTime={phaseStartedAt}>{phaseStartedAt}</time></p>}
    {elapsed !== null && Number.isFinite(elapsed) && <p>Elapsed time: {elapsed} min (advisory)</p>}
    {!context || publicContent?.loading || !publicContent ? <p role="status">Checking public content…</p> :
      publicContent.error ? <div role="status"><p>Public content is unavailable.</p>
        <button type="button" className="underline" onClick={() => setPublicAttempt((n) => n + 1)}>Retry</button></div> :
      <div className="space-y-4">
        <h3 className="font-semibold">Public opening</h3>
        {publicContent.content?.events.map((event) => <p key={event.id} className="whitespace-pre-wrap">{event.script}</p>)}
        <h3 className="font-semibold">Public items</h3>
        {publicContent.content?.items.length ? <ul className="space-y-2">{publicContent.content.items.map((item) =>
          <li key={item.id}><strong>{item.kind.replaceAll("_", " ")}</strong><p className="whitespace-pre-wrap">{item.text}</p></li>)}</ul> : <p>No public items released.</p>}
      </div>}
    {participantId && characterId && <section className="space-y-3" aria-label="My Character">
      {!own ? <button type="button" disabled={!context} onClick={open} className="rounded bg-amber-300 px-4 py-2 font-semibold text-gray-950 disabled:opacity-50">My Character</button> : <>
        <button type="button" className="underline" onClick={close}>Close</button>
        {own.loading && <p role="status">Loading your character…</p>}
        {own.error && <div role="status"><p>Your character is unavailable.</p><button type="button" className="underline" onClick={open}>Retry</button></div>}
        {own.content && <article ref={privateContent} className="space-y-3 rounded border border-amber-300 p-4">
          <h3 className="text-xl font-semibold">{own.content.dossier.character.publicName}</h3>
          <p>{own.content.dossier.character.archetype}</p>
          <h4 className="font-semibold">Biography</h4><p className="whitespace-pre-wrap">{own.content.dossier.biography}</p>
          <h4 className="font-semibold">Relationships</h4>
          <ul>{own.content.dossier.relationships.map((relationship) => <li key={relationship.characterId}><strong>{relationship.publicName}</strong><p className="whitespace-pre-wrap">{relationship.perspective}</p></li>)}</ul>
          <h4 className="font-semibold">Prompts</h4>
          <ul className="list-disc pl-5">{own.content.dossier.interpersonalPrompts.map((prompt, index) => <li key={index} className="whitespace-pre-wrap">{prompt}</li>)}</ul>
          <h4 className="font-semibold">Objectives</h4>
          <ul className="list-disc pl-5">{own.content.objectives.map((objective) => <li key={objective.id} className="whitespace-pre-wrap">{objective.description}{objective.targetPublicName ? ` (${objective.targetPublicName})` : ""}</li>)}</ul>
          <h4 className="font-semibold">Your items</h4>
          <ul>{own.content.items.map((item) => <li key={item.id}><strong>{item.kind.replaceAll("_", " ")}</strong><p className="whitespace-pre-wrap">{item.text}</p></li>)}</ul>
          {own.content.briefing && <section className="space-y-2"><h4 className="font-semibold">Your private briefing</h4>
            <p className="whitespace-pre-wrap">{own.content.briefing.guiltNotice}</p>
            {(["motive", "method", "timeline", "coverStory"] as const).map((field) => <p key={field} className="whitespace-pre-wrap"><strong>{field === "coverStory" ? "Cover story" : field}: </strong>{own.content!.briefing![field]}</p>)}
          </section>}
        </article>}
      </>}
    </section>}
  </section>;
}
