import { validPartyId } from "../host/core.ts";
import { ACT_1, LOBBY } from "./phases.ts";
import { isCanonicalId } from "../mystery-content/ids.ts";
import { publishedVersionRefSchema, type PublishedVersionRef } from "../mystery-content/schema.ts";
import type { TrustedPackageLoadResult } from "../mystery-content/trusted-loader-core.ts";
import { EIGHT_ROLE_PROTOTYPE_RULES, validateMysteryDefinition } from "../mystery-content/validate.ts";

type Identity = Readonly<{ principalId: string; sessionId: string }>;
type StartArgs = Readonly<{
  p_host: string; p_party_id: string; p_expected_version: number;
  p_mystery_id: string | null; p_mystery_version: string | null;
  p_schema_version: number | null; p_digest_sha256: string | null;
  p_character_ids: readonly string[] | null;
}>;
type Dependencies = Readonly<{
  /** Owner-controlled release gate; anything other than `true` fails closed. */
  gate(): boolean;
  identity(): Promise<Identity | null>;
  snapshot(partyId: string, hostId: string): Promise<unknown>;
  load(pin: PublishedVersionRef): Promise<TrustedPackageLoadResult>;
  start(args: StartArgs): Promise<unknown>;
}>;

export type StartResult =
  | Readonly<{ kind: "started" | "already_started"; version: number; phaseStartedAt: string }>
  | Readonly<{ kind: "conflict" | "not_ready" | "unavailable" | "unknown" | "disabled" }>;

/**
 * The start release gate is a server-only deployment setting. It is enabled
 * only by the exact value `true`; unset, empty, differently cased, padded or
 * any other value leaves start disabled.
 */
export const START_GATE_VARIABLE = "GAME_START_ENABLED";
export function startGateEnabled(value: unknown): boolean {
  return value === "true";
}

function gateOpen(dependencies: Dependencies): boolean {
  try {
    return typeof dependencies.gate === "function" && dependencies.gate() === true;
  } catch {
    return false;
  }
}

const disabled: StartResult = { kind: "disabled" };
const unavailable: StartResult = { kind: "unavailable" };
const unknown: StartResult = { kind: "unknown" };
const validVersion = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2147483647;
const validTimestamp = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && Number.isFinite(Date.parse(value));

function validIdentity(identity: Identity | null): identity is Identity {
  return !!identity && validPartyId(identity.principalId) && validPartyId(identity.sessionId);
}

export function parseStartSnapshot(raw: unknown, partyId: string) {
  if (!Array.isArray(raw) || raw.length !== 1 || !raw[0] || typeof raw[0] !== "object") return null;
  const row = raw[0] as Record<string, unknown>;
  if (row.party_id !== partyId || !validVersion(row.party_version)) return null;
  if (row.status === ACT_1 && validTimestamp(row.phase_started_at)) {
    return { status: ACT_1, version: row.party_version, phaseStartedAt: row.phase_started_at } as const;
  }
  if (row.status !== LOBBY || row.phase_started_at !== null) return null;
  const pin = publishedVersionRefSchema.safeParse({
    mysteryId: row.mystery_id, version: row.mystery_version,
    schemaVersion: row.schema_version, digestSha256: row.digest_sha256,
  });
  if (!pin.success || !Array.isArray(row.character_ids) || row.character_ids.length !== 8 ||
      !row.character_ids.every(isCanonicalId) || new Set(row.character_ids).size !== 8) return null;
  return { status: LOBBY, version: row.party_version, pin: pin.data, characterIds: row.character_ids as string[] } as const;
}

export function readyStartPackage(raw: unknown, pin: PublishedVersionRef, registered: readonly string[]): boolean {
  const checked = validateMysteryDefinition(raw, EIGHT_ROLE_PROTOTYPE_RULES);
  if (!checked.ok) return false;
  const definition = checked.definition;
  if (definition.mysteryId !== pin.mysteryId || definition.version !== pin.version ||
      definition.schemaVersion !== pin.schemaVersion) return false;
  const roles = new Set(definition.characters.map(({ id }) => id));
  return registered.every((id) => roles.has(id)) &&
    definition.publicEvents.some(({ releasePhase }) => releasePhase === ACT_1) &&
    registered.every((id) => definition.objectives.some(
      ({ characterId, releasePhase }) => characterId === id && releasePhase === ACT_1,
    ));
}

function parseResult(raw: unknown, expectedVersion: number): StartResult {
  if (!Array.isArray(raw) || raw.length !== 1 || !raw[0] || typeof raw[0] !== "object") return unknown;
  const row = raw[0] as Record<string, unknown>;
  if ((row.outcome === "started" || row.outcome === "already_started") &&
      validVersion(row.party_version) && validTimestamp(row.phase_started_at) &&
      (row.outcome !== "started" || row.party_version === expectedVersion + 1)) {
    return { kind: row.outcome, version: row.party_version, phaseStartedAt: row.phase_started_at };
  }
  if ((row.outcome === "conflict" || row.outcome === "not_ready") &&
      validVersion(row.party_version) && row.phase_started_at === null) return { kind: row.outcome };
  if (row.outcome === "unavailable" && row.party_version === null && row.phase_started_at === null) return unavailable;
  return unknown;
}

/** Server adapters own authentication and privileged RPC access; no caller supplies a principal or pin. */
export async function startGame(
  partyId: unknown, expectedVersion: unknown, confirmed: unknown, dependencies: Dependencies,
): Promise<StartResult> {
  // Checked before any read, and again immediately before the only mutation.
  if (!gateOpen(dependencies)) return disabled;
  if (!validPartyId(partyId) || !validVersion(expectedVersion) || confirmed !== true) return unavailable;
  const id = partyId.toLowerCase();
  let args: StartArgs;
  try {
    const identity = await dependencies.identity();
    if (!validIdentity(identity)) return unavailable;
    const snapshot = parseStartSnapshot(await dependencies.snapshot(id, identity.principalId), id);
    if (!snapshot) return unavailable;
    let pin: PublishedVersionRef | null = null;
    let characterIds: readonly string[] | null = null;
    if (snapshot.status === LOBBY) {
      pin = snapshot.pin;
      characterIds = snapshot.characterIds;
      const loaded = await dependencies.load(pin);
      const after = await dependencies.identity();
      if (!validIdentity(after) || after.principalId !== identity.principalId || after.sessionId !== identity.sessionId) return unavailable;
      if (!loaded.ok || !readyStartPackage(loaded.definition, pin, characterIds)) return unavailable;
    } else {
      const after = await dependencies.identity();
      if (!validIdentity(after) || after.principalId !== identity.principalId || after.sessionId !== identity.sessionId) return unavailable;
    }
    args = {
      p_host: identity.principalId, p_party_id: id, p_expected_version: expectedVersion,
      p_mystery_id: pin?.mysteryId ?? null, p_mystery_version: pin?.version ?? null,
      p_schema_version: pin?.schemaVersion ?? null, p_digest_sha256: pin?.digestSha256 ?? null,
      p_character_ids: characterIds,
    };
  } catch {
    return unavailable;
  }
  if (!gateOpen(dependencies)) return disabled;
  // A transport failure or malformed response may follow a committed transaction.
  try {
    return parseResult(await dependencies.start(args), expectedVersion);
  } catch {
    return unknown;
  }
}
