import "server-only";
import { getOwnDossier } from "./dossier-core";
import { gameplayDependencies } from "./gameplay";

export function getMyStartingDossier(partyId: unknown) {
  return getOwnDossier(partyId, gameplayDependencies());
}
