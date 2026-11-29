import "server-only";
import { loadPublishedMysteryDefinition } from "@/lib/mystery-content/trusted-loader";
import { serviceRoleClient } from "@/lib/supabase/service-client";
import { gameStartSnapshot, verifiedStartIdentity } from "./readiness-adapters";
import { checkGameReadiness } from "./readiness-core";

export async function getPartyReadiness(partyId: unknown, expectedVersion: unknown) {
  return checkGameReadiness(partyId, expectedVersion, {
    identity: verifiedStartIdentity,
    startSnapshot: gameStartSnapshot,
    async readinessSnapshot(id, host) {
      const { data, error } = await serviceRoleClient().rpc("get_game_readiness_snapshot", {
        p_host: host, p_party_id: id,
      });
      if (error) throw new Error("unavailable");
      return data;
    },
    load: loadPublishedMysteryDefinition,
  });
}
