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
    this.invalidate();
    const generation = this.generation;
    const controller = new AbortController();
    this.controller = controller;
    try {
      const response = await fetcher(`/api/lobby/${encodeURIComponent(expected.partyId)}/own-content`, {
        method: "POST", cache: "no-store", signal: controller.signal,
      });
      if (!response.ok) return null;
      const content = parseGameplayOwn(await response.json(), expected);
      return !controller.signal.aborted && generation === this.generation ? content : null;
    } catch {
      return null;
    } finally {
      if (generation === this.generation) this.controller = null;
    }
  }
}

export class OwnContentLifecycle extends PrivateLifecycle<OwnContentRequest> {
  constructor() { super(new OwnContentRequest()); }
}
