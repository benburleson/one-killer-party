import type { GameplayItem, GameplayOwnCharacterProjection, GameplayPublicProjection } from "../lib/mystery-content/gameplay-projection.ts";
import { PrivateLifecycle } from "./dossier-client.ts";

/** The reconciled sync snapshot a gameplay response must match exactly. */
export type GameplayViewContext = Readonly<{
  partyId: string; version: number; participantId: string | null; characterId: string | null;
  phaseStartedAt: string | null; context: string | null; isHost: boolean;
}>;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function matchesContext(value: unknown, expected: GameplayViewContext): boolean {
  return record(value) && expected.context !== null && value.partyId === expected.partyId &&
    value.partyVersion === expected.version && value.phase === "ACT_1" &&
    value.phaseStartedAt === expected.phaseStartedAt && value.participantId === expected.participantId &&
    value.characterId === expected.characterId && value.isHost === expected.isHost && value.context === expected.context;
}

function items(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => record(item) &&
    typeof item.id === "string" && item.releasePhase === "ACT_1" &&
    (item.kind === "EVIDENCE" || item.kind === "PERSONAL_KNOWLEDGE" || item.kind === "RUMOR") &&
    typeof item.text === "string") &&
    new Set(value.map((item) => item.id)).size === value.length;
}

export const ITEM_KIND_LABELS = {
  EVIDENCE: "Evidence", PERSONAL_KNOWLEDGE: "Personal knowledge", RUMOR: "Rumor",
} as const;

/** The same wording for every participant and host; it carries no role, count or content. */
export const ACT_ONE_NOTICE = "Act I has begun. New information may be available to review.";

/**
 * Cumulative authorized clues: released public items, then the caller's own
 * released items when their private section is open. Each item appears once.
 */
export function cumulativeClues(
  publicItems: readonly GameplayItem[], ownItems: readonly GameplayItem[] | null,
): { item: GameplayItem; scope: "public" | "own" }[] {
  const seen = new Set<string>();
  const clues: { item: GameplayItem; scope: "public" | "own" }[] = [];
  for (const [scope, list] of [["public", publicItems], ["own", ownItems ?? []]] as const) {
    for (const item of list) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      clues.push({ item, scope });
    }
  }
  return clues;
}

export function parseGameplayPublic(value: unknown, expected: GameplayViewContext): GameplayPublicProjection | null {
  if (!record(value) || !matchesContext(value.context, expected) || !record(value.content)) return null;
  const content = value.content;
  if (!Array.isArray(content.events) || !content.events.every((event) => record(event) &&
      typeof event.id === "string" && event.releasePhase === "ACT_1" &&
      Number.isSafeInteger(event.order) && typeof event.script === "string") || !items(content.items)) return null;
  return content as GameplayPublicProjection;
}

export function parseGameplayOwn(value: unknown, expected: GameplayViewContext): GameplayOwnCharacterProjection | null {
  if (!expected.participantId || !expected.characterId || !record(value) ||
      !matchesContext(value.context, expected) || !record(value.content)) return null;
  const content = value.content;
  if (!record(content.dossier) || !record(content.dossier.character)) return null;
  const dossier = content.dossier;
  const character = dossier.character as Record<string, unknown>;
  if (character.id !== expected.characterId || typeof character.publicName !== "string" ||
      typeof character.archetype !== "string" || typeof character.description !== "string" ||
      typeof dossier.biography !== "string" || !Array.isArray(dossier.relationships) ||
      !dossier.relationships.every((relationship) => record(relationship) &&
        typeof relationship.characterId === "string" && typeof relationship.publicName === "string" &&
        typeof relationship.perspective === "string") ||
      !Array.isArray(dossier.interpersonalPrompts) ||
      !dossier.interpersonalPrompts.every((prompt) => typeof prompt === "string") ||
      !items(content.items) || !Array.isArray(content.objectives) ||
      !content.objectives.every((objective) => record(objective) &&
        typeof objective.id === "string" && typeof objective.description === "string" &&
        (objective.targetPublicName === undefined || typeof objective.targetPublicName === "string"))) return null;
  if (content.briefing !== undefined && (!record(content.briefing) ||
      !["guiltNotice", "motive", "method", "timeline", "coverStory"].every((field) =>
        typeof (content.briefing as Record<string, unknown>)[field] === "string"))) return null;
  return content as GameplayOwnCharacterProjection;
}

export class OwnContentRequest {
  private generation = 0;
  private controller: AbortController | null = null;

  invalidate() {
    this.generation++;
    this.controller?.abort();
    this.controller = null;
  }

  async open(expected: GameplayViewContext, fetcher: typeof fetch = fetch): Promise<GameplayOwnCharacterProjection | null> {
    const read = await this.read(expected, fetcher);
    return read.kind === "ok" ? read.content : null;
  }

  /**
   * Deliberate private read. A denial (not authorized, foreign origin, or a
   * response for a different view context) is distinguished from a transient
   * failure so the view can clear everything it has shown.
   */
  async read(expected: GameplayViewContext, fetcher: typeof fetch = fetch): Promise<GameplayOwnRead> {
    this.invalidate();
    const generation = this.generation;
    const controller = new AbortController();
    this.controller = controller;
    const current = () => !controller.signal.aborted && generation === this.generation;
    try {
      const response = await fetcher(`/api/lobby/${encodeURIComponent(expected.partyId)}/own-content`, {
        method: "POST", cache: "no-store", signal: controller.signal,
      });
      if (!current()) return { kind: "superseded" };
      if (response.status === 401 || response.status === 403 || response.status === 404) return { kind: "denied" };
      if (!response.ok) return { kind: "unavailable" };
      const content = parseGameplayOwn(await response.json(), expected);
      if (!current()) return { kind: "superseded" };
      return content ? { kind: "ok", content } : { kind: "denied" };
    } catch {
      return current() ? { kind: "unavailable" } : { kind: "superseded" };
    } finally {
      if (generation === this.generation) this.controller = null;
    }
  }
}

export type GameplayOwnRead =
  | Readonly<{ kind: "ok"; content: GameplayOwnCharacterProjection }>
  | Readonly<{ kind: "denied" | "unavailable" | "superseded" }>;

export class OwnContentLifecycle extends PrivateLifecycle<OwnContentRequest> {
  constructor() { super(new OwnContentRequest()); }
}

export type GameplayPublicRead =
  | Readonly<{ kind: "ok"; content: GameplayPublicProjection }>
  | Readonly<{ kind: "denied" | "unavailable" }>;

/**
 * Automatic public read. A denial (not authorized, foreign origin, or a
 * response for a different view context) is never treated as a transient
 * failure: last-known public content must not survive it.
 */
export async function readGameplayPublic(
  expected: GameplayViewContext, signal: AbortSignal, fetcher: typeof fetch = fetch,
): Promise<GameplayPublicRead> {
  let response: Response;
  try {
    response = await fetcher(`/api/lobby/${encodeURIComponent(expected.partyId)}/public-content`, {
      method: "POST", cache: "no-store", signal,
    });
  } catch {
    return { kind: "unavailable" };
  }
  if (response.status === 401 || response.status === 403 || response.status === 404) return { kind: "denied" };
  if (!response.ok) return { kind: "unavailable" };
  let body: unknown;
  try { body = await response.json(); } catch { return { kind: "unavailable" }; }
  const content = parseGameplayPublic(body, expected);
  return content ? { kind: "ok", content } : { kind: "denied" };
}

/**
 * The page's single automatic public read. invalidate() aborts the read in
 * flight and rejects any read begun before it, so a delayed response cannot
 * restore content after an authorization denial or a full reset.
 */
export class PublicContentRequest {
  private generation = 0;
  private controller: AbortController | null = null;

  invalidate() {
    this.generation++;
    this.controller?.abort();
    this.controller = null;
  }

  async read(
    expected: GameplayViewContext, fetcher: typeof fetch = fetch,
  ): Promise<GameplayPublicRead | Readonly<{ kind: "superseded" }>> {
    this.invalidate();
    const generation = this.generation;
    const controller = new AbortController();
    this.controller = controller;
    const read = await readGameplayPublic(expected, controller.signal, fetcher);
    if (generation !== this.generation) return { kind: "superseded" };
    this.controller = null;
    return read;
  }
}

export type GameplayPublicState = Readonly<{
  stable: string; key: string; content: GameplayPublicProjection | null;
  status: "loading" | "ready" | "error" | "denied";
}>;

/** Last-known public content survives only a transient failure for the same party view. */
export function publicStateAfter(
  previous: GameplayPublicState | null, read: GameplayPublicRead, stable: string, key: string,
): GameplayPublicState {
  if (read.kind === "ok") return { stable, key, content: read.content, status: "ready" };
  if (read.kind === "denied") return { stable, key, content: null, status: "denied" };
  return { stable, key, status: "error", content: previous?.stable === stable ? previous.content : null };
}
