import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { isAuthApiError, isAuthSessionMissingError } from "@supabase/supabase-js";
import { LOBBY } from "@/lib/game/phases";
import { authClient, currentUserId } from "@/lib/host/auth";
import { validPartyId, verifiedEmailHost, verifier } from "@/lib/host/core";
import { readHostRoster } from "@/lib/host/read-core";
import { serviceRoleClient } from "@/lib/supabase/service-client";
import { publishedVersionRefSchema } from "@/lib/mystery-content/schema";
import { loadPublishedPublicMystery } from "@/lib/mystery-content/trusted-loader";
import { coherentGuestRevision, committedGuestResult, committedRecoveryResult, generateRecoveryToken, recoveryTokenVerifier, validRecoveryToken } from "./core";
import {
  BLACKWOOD_PUBLIC_CHARACTERS,
  isBlackwoodPackage,
  type PublicCharacter,
  type PublicCharacterId,
} from "./public-characters";

type Row = Record<string, unknown>;
export type PublicCharacterCard = Pick<PublicCharacter, "id" | "publicName" | "archetype" | "description">;
export type GuestMembership = {
  partyId: string;
  participantId: string;
  displayName: string;
  status: string;
  participantCount: number;
  version: number;
  dossierAvailable: boolean;
  assignedCharacterId: PublicCharacterId | null;
  assignedCharacter: PublicCharacterCard | null;
};
export type HostParticipant = {
  participantId: string;
  displayName: string;
  isHost: boolean;
  assignedCharacterId: PublicCharacterId | null;
  assignedCharacter: PublicCharacterCard | null;
};

function membership(row: unknown, characters: readonly PublicCharacter[], dossierAvailable: boolean, version: number): GuestMembership | null {
  if (!row || typeof row !== "object") return null;
  const value = row as Row;
  if (!validPartyId(value.party_id) || !validPartyId(value.participant_id) ||
      typeof value.display_name !== "string" || value.status !== LOBBY ||
      typeof value.participant_count !== "number") return null;
  const assignedCharacterId = value.assigned_character_id;
  const assignedCharacter = assignedCharacterId === null
    ? null
    : characters.find((character) => character.id === assignedCharacterId);
  if (assignedCharacterId !== null && !assignedCharacter) return null;
  return {
    partyId: value.party_id,
    participantId: value.participant_id,
    displayName: value.display_name,
    status: value.status,
    participantCount: value.participant_count,
    version,
    dossierAvailable,
    assignedCharacterId: assignedCharacter?.id ?? null,
    assignedCharacter: assignedCharacter ?? null,
  };
}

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
  async function publicCatalog(principal: string, partyId: string, expected?: Row) {
    const data = await call("get_lobby_party_pin", { p_party_id: partyId, p_principal: principal });
    if (!Array.isArray(data) || data.length !== 1 || !data[0] || typeof data[0] !== "object") {
      throw new Error("Lobby command unavailable");
    }
    const pin = data[0] as Row;
    if (expected && (expected.mystery_id !== pin.mystery_id || expected.mystery_version !== pin.mystery_version)) {
      throw new Error("Lobby command unavailable");
    }
    if (isBlackwoodPackage(pin.mystery_id, pin.mystery_version) &&
        pin.schema_version === null && pin.digest_sha256 === null) {
      return { title: "Blackwood Affair", characters: BLACKWOOD_PUBLIC_CHARACTERS, dossierAvailable: false,
        pin: { schemaVersion: null, digestSha256: null } };
    }
    const ref = publishedVersionRefSchema.safeParse({
      mysteryId: pin.mystery_id, version: pin.mystery_version,
      schemaVersion: pin.schema_version, digestSha256: pin.digest_sha256,
    });
    if (!ref.success) throw new Error("Lobby command unavailable");
    const loaded = await loadPublishedPublicMystery(ref.data);
    if (!loaded.ok) throw new Error("Lobby command unavailable");
    return { ...loaded.projection, dossierAvailable: true,
      pin: { schemaVersion: ref.data.schemaVersion, digestSha256: ref.data.digestSha256 } };
  }
  async function projectMembership(row: unknown, principal: string) {
    if (!row || typeof row !== "object" || !validPartyId((row as Row).party_id)) {
      throw new Error("Lobby command unavailable");
    }
    const value = row as Row;
    const args = { p_party_id: value.party_id, p_principal_id: principal };
    const before = await call("get_dossier_authorization_snapshot", args);
    const fresh = await call("get_guest_membership", { p_principal: principal });
    if (!Array.isArray(fresh)) throw new Error("Lobby command unavailable");
    const matches = fresh.filter((item: unknown) => item && typeof item === "object" &&
      (item as Row).party_id === value.party_id && (item as Row).participant_id === value.participant_id);
    if (matches.length !== 1) throw new Error("Lobby command unavailable");
    const current = matches[0] as Row;
    const catalog = await publicCatalog(principal, value.party_id as string, current);
    const after = await call("get_dossier_authorization_snapshot", args);
    const version = coherentGuestRevision(before, after, current, principal, catalog.pin);
    if (version === null) throw new Error("Lobby command unavailable");
    const result = membership(current, catalog.characters, catalog.dossierAvailable, version);
    if (!result) throw new Error("Lobby command unavailable");
    return result;
  }
  async function guestMemberships(principal: string): Promise<GuestMembership[]> {
    const data = await call("get_guest_membership", { p_principal: principal });
    if (!Array.isArray(data)) throw new Error("Lobby command unavailable");
    return Promise.all(data.map((row) => projectMembership(row, principal)));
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
      return row.outcome === "joined" ? committedGuestResult("joined", () => projectMembership({
        party_id: row.party_id,
        participant_id: row.participant_id,
        display_name: row.display_name,
        status: row.status,
        participant_count: row.participant_count,
        assigned_character_id: null,
        mystery_id: row.mystery_id,
        mystery_version: row.mystery_version,
      }, principal)) : { outcome: row.outcome === "full" ? "full" : "unavailable" } as const;
    },
    async myMemberships(principal: string): Promise<GuestMembership[]> {
      if ((await signedInUser())?.id !== principal) throw new Error("Lobby command unavailable");
      return guestMemberships(principal);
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
      if (!validPartyId(row.party_id) || !validPartyId(row.participant_id)) {
        return { outcome: "recovered" as const, membership: null, active: false, recoveryTarget: undefined };
      }
      const partyId = row.party_id;
      const participantId = row.participant_id;
      const result = await committedRecoveryResult(principal, partyId, participantId,
        () => projectMembership({ party_id: partyId, participant_id: participantId }, principal),
        () => call("get_dossier_authorization_snapshot", { p_party_id: partyId, p_principal_id: principal }));
      return { ...result, recoveryTarget: { partyId, participantId } };
    },
  };
}
