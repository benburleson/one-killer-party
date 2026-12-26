import "server-only";
import { loadPublishedMysteryDefinition } from "@/lib/mystery-content/trusted-loader";
import { serviceRoleClient } from "@/lib/supabase/service-client";
import { START_GATE_VARIABLE, startGame, startGateEnabled } from "./start-core";
import { gameStartSnapshot, verifiedStartIdentity } from "./readiness-adapters";
import { startAndReconcile } from "./readiness-reconciliation";

/**
 * Owner-controlled release gate, read from the server environment on every
 * call. It has no client flag, request override or default-on value.
 */
export function gameStartEnabled(): boolean {
  return startGateEnabled(process.env[START_GATE_VARIABLE]);
}

async function startPartyActOne(partyId: unknown, expectedVersion: unknown, confirmed: unknown) {
  return startGame(partyId, expectedVersion, confirmed, {
    gate: gameStartEnabled,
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

/** The only application entry to start: gated, then reconciled against canonical state. */
export async function startPartyAndReconcile(partyId: unknown, expectedVersion: unknown, confirmed: unknown) {
  return startAndReconcile(partyId, expectedVersion, confirmed, {
    gate: gameStartEnabled,
    start: startPartyActOne,
    identity: verifiedStartIdentity,
    snapshot: gameStartSnapshot,
  });
}
