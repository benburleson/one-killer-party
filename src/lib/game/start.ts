import "server-only";
import { loadPublishedMysteryDefinition } from "@/lib/mystery-content/trusted-loader";
import { serviceRoleClient } from "@/lib/supabase/service-client";
import { startGame } from "./start-core";
import { gameStartSnapshot, verifiedStartIdentity } from "./readiness-adapters";

export async function startPartyActOne(partyId: unknown, expectedVersion: unknown, confirmed: unknown) {
  return startGame(partyId, expectedVersion, confirmed, {
    identity: verifiedStartIdentity,
    snapshot: gameStartSnapshot,
    load: loadPublishedMysteryDefinition,
    async start(args) {
      const { data, error } = await serviceRoleClient().rpc("start_party_act_1", args);
      if (error) throw new Error("unknown");
      return data;
    },
  });
}
