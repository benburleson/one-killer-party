import { getOwnGameplayCore, type GameplayDependencies } from "./gameplay-core.ts";
import type { GameplayOwnCharacterProjection } from "./gameplay-projection.ts";

export type DossierProjection = GameplayOwnCharacterProjection["dossier"];

/** Dependencies are trusted server adapters; callers never supply an identity or role. */
export async function getOwnDossier(partyId: unknown, dependencies: GameplayDependencies): Promise<DossierProjection | null> {
  const result = await getOwnGameplayCore(partyId, dependencies);
  return result.kind === "ok" ? result.content.dossier : null;
}
