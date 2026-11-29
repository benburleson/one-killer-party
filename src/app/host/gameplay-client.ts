import type { GameplayOwnCharacterProjection, GameplayPublicProjection } from "../../lib/mystery-content/gameplay-projection.ts";

export type HostGameplayContext = Readonly<{
  partyId: string; version: number; participantId: string | null; characterId: string | null;
  phaseStartedAt: string | null; context: string | null;
}>;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function matchesContext(value: unknown, expected: HostGameplayContext): boolean {
  return record(value) && expected.context !== null && value.partyId === expected.partyId &&
    value.partyVersion === expected.version && value.phase === "ACT_1" &&
    value.phaseStartedAt === expected.phaseStartedAt && value.participantId === expected.participantId &&
    value.characterId === expected.characterId && value.isHost === true && value.context === expected.context;
}

function items(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => record(item) &&
    typeof item.id === "string" && item.releasePhase === "ACT_1" &&
    (item.kind === "EVIDENCE" || item.kind === "PERSONAL_KNOWLEDGE" || item.kind === "RUMOR") &&
    typeof item.text === "string");
}

export function parseHostPublic(value: unknown, expected: HostGameplayContext): GameplayPublicProjection | null {
  if (!record(value) || !matchesContext(value.context, expected) || !record(value.content)) return null;
  const content = value.content;
  if (!Array.isArray(content.events) || !content.events.every((event) => record(event) &&
      typeof event.id === "string" && event.releasePhase === "ACT_1" &&
      Number.isSafeInteger(event.order) && typeof event.script === "string") || !items(content.items)) return null;
  return content as GameplayPublicProjection;
}

export function parseHostOwn(value: unknown, expected: HostGameplayContext): GameplayOwnCharacterProjection | null {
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

export class HostOwnRequest {
  private generation = 0;
  private controller: AbortController | null = null;

  invalidate() {
    this.generation++;
    this.controller?.abort();
    this.controller = null;
  }

  async open(expected: HostGameplayContext, fetcher: typeof fetch = fetch): Promise<GameplayOwnCharacterProjection | null> {
    this.invalidate();
    const generation = this.generation;
    const controller = new AbortController();
    this.controller = controller;
    try {
      const response = await fetcher(`/api/lobby/${encodeURIComponent(expected.partyId)}/own-content`, {
        method: "POST", cache: "no-store", signal: controller.signal,
      });
      if (!response.ok) return null;
      const content = parseHostOwn(await response.json(), expected);
      return !controller.signal.aborted && generation === this.generation ? content : null;
    } catch {
      return null;
    } finally {
      if (generation === this.generation) this.controller = null;
    }
  }
}
