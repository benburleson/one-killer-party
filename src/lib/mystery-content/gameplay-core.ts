import { createHmac } from "node:crypto";
import { validPartyId } from "../host/core.ts";
import { LOBBY, isGameplayPhase, type GameplayPhase } from "../game/phases.ts";
import { isCanonicalId } from "./ids.ts";
import { publishedVersionRefSchema, type PublishedVersionRef } from "./schema.ts";
import type { TrustedPackageLoadResult } from "./trusted-loader-core.ts";
import {
  projectGameplayOwnCharacter, projectGameplayPublic,
  type GameplayOwnCharacterProjection, type GameplayPublicProjection,
} from "./gameplay-projection.ts";

export type GameplayIdentity = Readonly<{ principalId: string; sessionId: string; isHost: boolean }>;
export type GameplayContext = Readonly<{
  partyId: string; principalId: string; sessionId: string;
  participantId: string | null; characterId: string | null; isHost: boolean;
  phase: GameplayPhase; partyVersion: number; phaseStartedAt: string | null;
}>;
export type GameplayDependencies = Readonly<{
  identity(): Promise<GameplayIdentity | null>;
  snapshot(partyId: string, principalId: string): Promise<unknown>;
  load(pin: PublishedVersionRef): Promise<TrustedPackageLoadResult>;
}>;
export type GameplayResult<T> =
  | Readonly<{ kind: "ok"; context: GameplayContext; content: T }>
  | Readonly<{ kind: "unauthorized" | "unavailable" }>;

/** Match lobby sync's opaque identity generation; never return the session UUID. */
export function gameplayBrowserContext(context: GameplayContext, serviceKey: string) {
  const { sessionId, ...safe } = context;
  return {
    ...safe,
    context: createHmac("sha256", serviceKey)
      .update(`lobby-sync:${context.principalId}:${sessionId}`).digest("hex"),
  };
}

type Snapshot = Readonly<{
  partyId: string; hostPrincipalId: string; participantId: string | null;
  principalId: string | null; characterId: string | null; phase: GameplayPhase;
  partyVersion: number; phaseStartedAt: string | null; pin: PublishedVersionRef;
}>;

function validIdentity(identity: GameplayIdentity | null): identity is GameplayIdentity {
  return !!identity && validPartyId(identity.principalId) && validPartyId(identity.sessionId) &&
    typeof identity.isHost === "boolean";
}

function parseSnapshot(raw: unknown, partyId: string, principalId: string): Snapshot | null {
  if (!Array.isArray(raw) || raw.length !== 1 || !raw[0] || typeof raw[0] !== "object") return null;
  const row = raw[0] as Record<string, unknown>;
  const pin = publishedVersionRefSchema.safeParse({
    mysteryId: row.mystery_id, version: row.mystery_version,
    schemaVersion: row.schema_version, digestSha256: row.digest_sha256,
  });
  if (row.party_id !== partyId || !validPartyId(row.host_principal_id) ||
      typeof row.party_version !== "number" || !Number.isSafeInteger(row.party_version) ||
      row.party_version < 0 || row.party_version > 2147483647 || !pin.success ||
      !isGameplayPhase(row.status) ||
      (row.status === LOBBY ? row.phase_started_at !== null :
        typeof row.phase_started_at !== "string" || !Number.isFinite(Date.parse(row.phase_started_at)))) return null;
  if (row.participant_id === null) {
    if (row.principal_id !== null || row.assigned_character_id !== null) return null;
  } else if (!validPartyId(row.participant_id) || row.principal_id !== principalId ||
      (row.assigned_character_id !== null && !isCanonicalId(row.assigned_character_id))) return null;
  return {
    partyId, hostPrincipalId: row.host_principal_id, participantId: row.participant_id as string | null,
    principalId: row.principal_id as string | null, characterId: row.assigned_character_id as string | null,
    phase: row.status, partyVersion: row.party_version, phaseStartedAt: row.phase_started_at as string | null,
    pin: pin.data,
  };
}

async function getGameplay(
  partyId: unknown, mode: "public" | "own", dependencies: GameplayDependencies,
): Promise<GameplayResult<GameplayPublicProjection | GameplayOwnCharacterProjection>> {
  if (!validPartyId(partyId)) return { kind: "unauthorized" };
  const id = partyId.toLowerCase();
  try {
    const identity = await dependencies.identity();
    if (!validIdentity(identity)) return { kind: "unauthorized" };
    const raw = await dependencies.snapshot(id, identity.principalId);
    if (Array.isArray(raw) && raw.length === 0) return { kind: "unauthorized" };
    if (!Array.isArray(raw) || raw.length !== 1 || !raw[0] || typeof raw[0] !== "object") return { kind: "unavailable" };
    const row = raw[0] as Record<string, unknown>;
    if (row.party_id !== id || !validPartyId(row.host_principal_id)) return { kind: "unavailable" };
    const owner = row.host_principal_id === identity.principalId;
    if (row.participant_id === null) {
      if (row.principal_id !== null || row.assigned_character_id !== null) return { kind: "unavailable" };
      if (!(owner && identity.isHost)) return { kind: "unauthorized" };
    } else if (!validPartyId(row.participant_id) || row.principal_id !== identity.principalId ||
      (row.assigned_character_id !== null && !isCanonicalId(row.assigned_character_id))) return { kind: "unavailable" };
    if (mode === "own" && (row.participant_id === null || row.assigned_character_id === null)) {
      return { kind: "unauthorized" };
    }
    const before = parseSnapshot(raw, id, identity.principalId);
    if (!before) return { kind: "unavailable" };
    const loaded = await dependencies.load(before.pin);
    if (!loaded.ok) return { kind: "unavailable" };
    const afterIdentity = await dependencies.identity();
    if (!validIdentity(afterIdentity) || afterIdentity.principalId !== identity.principalId ||
        afterIdentity.sessionId !== identity.sessionId || afterIdentity.isHost !== identity.isHost) {
      return { kind: "unavailable" };
    }
    const after = parseSnapshot(await dependencies.snapshot(id, identity.principalId), id, identity.principalId);
    if (!after || JSON.stringify(after) !== JSON.stringify(before)) return { kind: "unavailable" };
    const content = mode === "public" ? projectGameplayPublic(loaded.definition, before.phase) :
      projectGameplayOwnCharacter(loaded.definition, before.phase, before.characterId!);
    if (!content) return { kind: "unavailable" };
    return {
      kind: "ok",
      context: {
        partyId: id, principalId: identity.principalId, sessionId: identity.sessionId,
        participantId: before.participantId, characterId: before.characterId,
        isHost: owner && identity.isHost, phase: before.phase, partyVersion: before.partyVersion,
        phaseStartedAt: before.phaseStartedAt,
      },
      content,
    };
  } catch {
    return { kind: "unavailable" };
  }
}

export function getPublicGameplayCore(partyId: unknown, dependencies: GameplayDependencies): Promise<GameplayResult<GameplayPublicProjection>> {
  return getGameplay(partyId, "public", dependencies) as Promise<GameplayResult<GameplayPublicProjection>>;
}

export function getOwnGameplayCore(partyId: unknown, dependencies: GameplayDependencies): Promise<GameplayResult<GameplayOwnCharacterProjection>> {
  return getGameplay(partyId, "own", dependencies) as Promise<GameplayResult<GameplayOwnCharacterProjection>>;
}
