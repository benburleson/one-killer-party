import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { isAuthApiError, isAuthSessionMissingError } from "@supabase/supabase-js";
import { authClient, currentUserId } from "@/lib/host/auth";
import { validPartyId, verifiedEmailHost, verifier } from "@/lib/host/core";
import { readHostRoster } from "@/lib/host/read-core";
import { serviceRoleClient } from "@/lib/supabase/service-client";
import { loadPublishedPublicMystery } from "@/lib/mystery-content/trusted-loader";
import { committedGuestResult, generateRecoveryToken, recoveryTokenVerifier, validRecoveryToken } from "./core";
import { readGuestParties, type GuestParties } from "./guest-core";
import {
  BLACKWOOD_PUBLIC_CHARACTERS,
  isBlackwoodPackage,
  type PublicCharacter,
  type PublicCharacterId,
} from "./public-characters";

type Row = Record<string, unknown>;
export type PublicCharacterCard = Pick<PublicCharacter, "id" | "publicName" | "archetype" | "description">;
export type { GuestMembership, GuestParties, GuestPartySummary } from "./guest-core";
export type HostParticipant = {
  participantId: string;
  displayName: string;
  isHost: boolean;
  assignedCharacterId: PublicCharacterId | null;
  assignedCharacter: PublicCharacterCard | null;
};

export async function signedInUser() {
  const client = await authClient(true);
  const { data, error } = await client.auth.getUser();
  if (error || !data.user || !validPartyId(data.user.id)) return null;
  return { id: data.user.id, isAnonymous: data.user.is_anonymous === true };
}

export async function syncUser() {
  const client = await authClient(true);
  const { data, error } = await client.auth.getUser();
  if (error) {
    if (isAuthSessionMissingError(error) ||
        (isAuthApiError(error) && (error.status === 401 || error.status === 403))) return null;
    throw new Error("Authentication unavailable");
  }
  if (!data.user || !validPartyId(data.user.id)) return null;
  const session = await client.auth.getSession();
  const token = session.data.session?.access_token;
  if (session.error || !token) throw new Error("Authentication unavailable");
  const claims = await client.auth.getClaims(token);
  if (claims.error || claims.data?.claims.sub !== data.user.id ||
      !validPartyId(claims.data?.claims.session_id)) throw new Error("Authentication unavailable");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) throw new Error("Authentication unavailable");
  const context = createHmac("sha256", serviceKey)
    .update(`lobby-sync:${data.user.id}:${claims.data.claims.session_id}`).digest("hex");
  return { id: data.user.id, isHost: verifiedEmailHost(data.user) !== null, context };
}

export function rateBucketHash(scope: string, principal: string, forwardedFor: string | null) {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) throw new Error("Lobby service is not configured");
  const address = forwardedFor?.split(",")[0]?.trim() ?? "";
  const source = isIP(address) ? address : `principal:${principal}`;
  return `\\x${createHmac("sha256", serviceKey).update(`${scope}:${source}`).digest("hex")}`;
}

export function lobbyService() {
  const client = serviceRoleClient();
  async function call(name: string, args: Record<string, unknown>) {
    const { data, error } = await client.rpc(name, args);
    if (error) throw new Error("Lobby command unavailable");
    return data;
  }
  /** Phase-aware own memberships; only the selected party's public catalog is loaded. */
  function guestParties(principal: string, partyId: unknown): Promise<GuestParties> {
    return readGuestParties(principal, partyId, {
      identity: syncUser,
      rows: (id) => call("list_guest_party_states", { p_principal: id }),
      catalog: async (pin) => {
        if (!pin) return { title: "Blackwood Affair", characters: BLACKWOOD_PUBLIC_CHARACTERS, dossierAvailable: false };
        const loaded = await loadPublishedPublicMystery(pin);
        if (!loaded.ok) throw new Error("Lobby command unavailable");
        return { ...loaded.projection, dossierAvailable: true };
      },
    });
  }
  async function projectMembership(principal: string, partyId: string) {
    return (await guestParties(principal, partyId)).selected;
  }

  return {
    async join(principal: string, code: string, displayName: string, bucketHash: string) {
      if ((await signedInUser())?.id !== principal) return null;
      const data = await call("join_party", {
        p_principal: principal,
        p_verifier_hash: verifier(code),
        p_display_name: displayName,
        p_rate_bucket_hash: bucketHash,
      });
      if (!Array.isArray(data) || data.length !== 1) return null;
      const row = data[0] as Row;
      return row.outcome === "joined" && validPartyId(row.party_id)
        ? committedGuestResult("joined", () => projectMembership(principal, row.party_id as string))
        : { outcome: row.outcome === "full" ? "full" : "unavailable" } as const;
    },
    /** The caller must already hold a verified session for this principal. */
    async guestParties(principal: string, partyId: unknown): Promise<GuestParties> {
      if ((await signedInUser())?.id !== principal) throw new Error("Lobby command unavailable");
      return guestParties(principal, partyId);
    },
    /** Owner-only operational projection; no private package data is returned. */
    async hostRoster(host: string, partyId: string) {
      return readHostRoster(host, partyId, {
        identity: syncUser,
        snapshot: (owner, id) => call("get_game_start_snapshot", { p_host: owner, p_party_id: id }),
        roster: (owner, id) => call("list_host_participants", { p_host: owner, p_party_id: id }),
        catalog: async (pin, mysteryId, mysteryVersion) => {
          if (!pin && isBlackwoodPackage(mysteryId, mysteryVersion)) {
            return { title: "Blackwood Affair", characters: BLACKWOOD_PUBLIC_CHARACTERS, dossierAvailable: false };
          }
          if (!pin) throw new Error("Lobby command unavailable");
          const loaded = await loadPublishedPublicMystery(pin);
          if (!loaded.ok) throw new Error("Lobby command unavailable");
          return { ...loaded.projection, dossierAvailable: true };
        },
      });
    },
    async assignCharacter(
      host: string,
      partyId: string,
      participantId: string,
      characterId: string | null,
      expectedVersion: number,
      confirmChange: boolean,
    ) {
      if (await currentUserId() !== host) return "unavailable" as const;
      if (!validPartyId(partyId) || !validPartyId(participantId) ||
          !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
        return "unavailable" as const;
      }
      const roster = await this.hostRoster(host, partyId);
      if (characterId !== null && !roster.characters.some((character) => character.id === characterId)) {
        return "unavailable" as const;
      }
      const data = await call("assign_public_character", {
        p_host: host,
        p_party_id: partyId,
        p_participant_id: participantId,
        p_character_id: characterId,
        p_expected_version: expectedVersion,
        p_confirm_change: confirmChange,
      });
      if (!Array.isArray(data) || data.length !== 1) return "unavailable" as const;
      const result = (data[0] as Row).outcome;
      return result === "changed" || result === "unchanged" || result === "conflict" ||
        result === "confirmation_required" || result === "occupied" || result === "unavailable"
        ? result : "unavailable";
    },
    async enrollHost(host: string, partyId: string, displayName: string) {
      if (await currentUserId() !== host) return false;
      const data = await call("enroll_host_participant", {
        p_host: host, p_party_id: partyId, p_display_name: displayName,
      });
      if (!Array.isArray(data) || data.length !== 1) return false;
      const row = data[0] as Row;
      return row.outcome === "joined";
    },
    async remove(host: string, partyId: string, participantId: string) {
      if (await currentUserId() !== host) return false;
      if (!validPartyId(participantId)) return false;
      return await call("remove_host_participant", {
        p_host: host, p_party_id: partyId, p_participant_id: participantId,
      }) === true;
    },
    async initiateRecovery(host: string, partyId: string, participantId: string, bucketHash: string) {
      if (await currentUserId() !== host) return null;
      if (!validPartyId(participantId)) return null;
      const token = generateRecoveryToken();
      const issued = await call("initiate_participant_recovery", {
        p_host: host,
        p_party_id: partyId,
        p_participant_id: participantId,
        p_verifier_hash: recoveryTokenVerifier(token),
        p_rate_bucket_hash: bucketHash,
      });
      return issued === true ? token : null;
    },
    async redeemRecovery(principal: string, token: string, bucketHash: string) {
      if ((await signedInUser())?.id !== principal) return null;
      if (!validRecoveryToken(token)) return null;
      const data = await call("redeem_participant_recovery", {
        p_new_principal: principal,
        p_verifier_hash: recoveryTokenVerifier(token),
        p_rate_bucket_hash: bucketHash,
      });
      if (!Array.isArray(data) || data.length !== 1) return null;
      const row = data[0] as Row;
      if (row.outcome !== "recovered") return null;
      // The one-time credential is consumed. A projection failure is not a
      // recovery failure: the browser reconciles this target by polling.
      if (!validPartyId(row.party_id) || !validPartyId(row.participant_id)) {
        return { outcome: "recovered" as const, membership: null, recoveryTarget: undefined };
      }
      const partyId = row.party_id;
      const result = await committedGuestResult("recovered", () => projectMembership(principal, partyId));
      return { ...result, recoveryTarget: { partyId, participantId: row.participant_id } };
    },
  };
}
