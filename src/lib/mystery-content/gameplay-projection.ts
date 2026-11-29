import { ACT_1, ACT_2, ACT_3, LOBBY, isGameplayPhase } from "../game/phases.ts";
import type {
  ItemKind, MysteryDefinition, ReleasePhase,
} from "./schema.ts";

export type GameplayItem = Readonly<{
  id: string;
  releasePhase: ReleasePhase;
  kind: ItemKind;
  text: string;
}>;

export type GameplayPublicProjection = Readonly<{
  events: readonly Readonly<{ id: string; releasePhase: ReleasePhase; order: number; script: string }>[];
  items: readonly GameplayItem[];
}>;

export type GameplayOwnCharacterProjection = Readonly<{
  dossier: Readonly<{
    character: Readonly<{ id: string; publicName: string; archetype: string; description: string }>;
    biography: string;
    relationships: readonly Readonly<{ characterId: string; publicName: string; perspective: string }>[];
    interpersonalPrompts: readonly string[];
  }>;
  items: readonly GameplayItem[];
  objectives: readonly Readonly<{ id: string; description: string; targetPublicName?: string }>[];
  briefing?: Readonly<{ guiltNotice: string; motive: string; method: string; timeline: string; coverStory: string }>;
}>;

// Future authored phases have ranks, but are not accepted as current game phases.
function phaseRank(phase: unknown): number | null {
  switch (phase) {
    case LOBBY: return 0;
    case ACT_1: return 1;
    case ACT_2: return 2;
    case ACT_3: return 3;
    default: return null;
  }
}

function currentRank(phase: unknown): number | null {
  return isGameplayPhase(phase) ? phaseRank(phase) : null;
}

function isReleased(releasePhase: ReleasePhase, rank: number): boolean {
  const releaseRank = phaseRank(releasePhase);
  return releaseRank !== null && releaseRank > 0 && releaseRank <= rank;
}

function projectItem(item: MysteryDefinition["items"][number]): GameplayItem {
  return { id: item.id, releasePhase: item.releasePhase, kind: item.kind, text: item.text };
}

/**
 * Pure projections over a verified, validated package and a trusted snapshot.
 * These functions do not authenticate or authorize their caller. In particular,
 * the phase and character ID must never be accepted from a browser as authority.
 */
export function projectGameplayPublic(
  definition: MysteryDefinition, phase: unknown,
): GameplayPublicProjection | null {
  const rank = currentRank(phase);
  if (rank === null) return null;
  return {
    events: definition.publicEvents
      .filter((event) => isReleased(event.releasePhase, rank))
      .map((event) => ({ id: event.id, releasePhase: event.releasePhase, order: event.order, script: event.script }))
      .sort((a, b) => phaseRank(a.releasePhase)! - phaseRank(b.releasePhase)! || a.order - b.order),
    items: definition.items
      .filter((item) => item.audience.kind === "PUBLIC" && isReleased(item.releasePhase, rank))
      .map(projectItem),
  };
}

export function projectGameplayOwnCharacter(
  definition: MysteryDefinition, phase: unknown, characterId: string,
): GameplayOwnCharacterProjection | null {
  const rank = currentRank(phase);
  if (rank === null) return null;
  const character = definition.characters.find((entry) => entry.id === characterId);
  const dossier = definition.startingDossiers.find((entry) => entry.characterId === characterId);
  if (!character || !dossier) return null;
  const relationships: { characterId: string; publicName: string; perspective: string }[] = [];
  for (const relationship of dossier.relationships) {
    const target = definition.characters.find((entry) => entry.id === relationship.characterId);
    if (!target) return null;
    relationships.push({ characterId: target.id, publicName: target.publicName, perspective: relationship.perspective });
  }
  const objectives: { id: string; description: string; targetPublicName?: string }[] = [];
  for (const objective of definition.objectives) {
    if (objective.characterId !== characterId || objective.releasePhase !== phase) continue;
    if (objective.targetCharacterId !== undefined) {
      const target = definition.characters.find((entry) => entry.id === objective.targetCharacterId);
      if (!target) return null;
      objectives.push({ id: objective.id, description: objective.description, targetPublicName: target.publicName });
    } else {
      objectives.push({ id: objective.id, description: objective.description });
    }
  }
  const briefing = definition.murdererBriefing;
  return {
    dossier: {
      character: { id: character.id, publicName: character.publicName, archetype: character.archetype, description: character.description },
      biography: dossier.biography,
      relationships,
      interpersonalPrompts: [...dossier.interpersonalPrompts],
    },
    items: definition.items
      .filter((item) => item.audience.kind === "CHARACTER" &&
        item.audience.characterId === characterId && isReleased(item.releasePhase, rank))
      .map(projectItem),
    objectives,
    ...(briefing.characterId === characterId && isReleased(briefing.releasePhase, rank)
      ? { briefing: {
        guiltNotice: briefing.guiltNotice, motive: briefing.motive, method: briefing.method,
        timeline: briefing.timeline, coverStory: briefing.coverStory,
      } }
      : {}),
  };
}
