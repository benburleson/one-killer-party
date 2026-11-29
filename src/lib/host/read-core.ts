import { hostPartyState, validPartyId } from "./core.ts";
import { isCanonicalId } from "../mystery-content/ids.ts";
import { publishedVersionRefSchema, type PublishedVersionRef } from "../mystery-content/schema.ts";
import { LOBBY } from "../game/phases.ts";

type Character = { id: string; publicName: string; archetype: string; description: string };
type Catalog = { title: string; characters: readonly Character[]; dossierAvailable: boolean };
type Identity = { id: string; isHost: boolean; context: string };
type Dependencies = {
  identity(): Promise<Identity | null>;
  snapshot(host: string, partyId: string): Promise<unknown>;
  roster(host: string, partyId: string): Promise<unknown>;
  catalog(pin: PublishedVersionRef | null, mysteryId: string, mysteryVersion: string): Promise<Catalog>;
};

function parseSnapshot(raw: unknown, partyId: string) {
  if (!Array.isArray(raw) || raw.length !== 1 || !raw[0] || typeof raw[0] !== "object") return null;
  const row = raw[0] as Record<string, unknown>;
  const state = hostPartyState(row, true, true);
  if (!state || state.partyId !== partyId || typeof row.mystery_version !== "string" ||
      !Array.isArray(row.character_ids) || row.character_ids.length !== 8 ||
      !row.character_ids.every(isCanonicalId) || new Set(row.character_ids).size !== 8) return null;
  const legacy = row.mystery_id === "blackwood-affair" &&
    row.mystery_version === "first-playtest-placeholder-v1" &&
    row.schema_version === null && row.digest_sha256 === null && state.status === LOBBY;
  const parsed = publishedVersionRefSchema.safeParse({
    mysteryId: row.mystery_id, version: row.mystery_version,
    schemaVersion: row.schema_version, digestSha256: row.digest_sha256,
  });
  if (!legacy && !parsed.success) return null;
  return {
    state, mysteryVersion: row.mystery_version,
    pin: legacy ? null : parsed.success ? parsed.data : null,
    characterIds: [...row.character_ids].sort() as string[],
  };
}

/** Recheck the exact owner, session, phase, pin and revision around the roster and public catalog reads. */
export async function readHostRoster(host: string, partyId: string, deps: Dependencies) {
  const unavailable = () => { throw new Error("Lobby command unavailable"); };
  if (!validPartyId(host) || !validPartyId(partyId)) return unavailable();
  const identity = await deps.identity();
  if (!identity?.isHost || identity.id !== host || !identity.context) return unavailable();
  const before = parseSnapshot(await deps.snapshot(host, partyId), partyId);
  if (!before) return unavailable();
  const catalog = await deps.catalog(before.pin, before.state.mysteryId!, before.mysteryVersion);
  if (!catalog || typeof catalog.title !== "string" || !Array.isArray(catalog.characters) ||
      catalog.characters.length !== 8 || typeof catalog.dossierAvailable !== "boolean" ||
      catalog.characters.some((c) => !c || !isCanonicalId(c.id) || typeof c.publicName !== "string" ||
        typeof c.archetype !== "string" || typeof c.description !== "string") ||
      JSON.stringify(catalog.characters.map((c) => c.id).sort()) !== JSON.stringify(before.characterIds)) return unavailable();
  const raw = await deps.roster(host, partyId);
  if (!Array.isArray(raw) || raw.length > 8) return unavailable();
  const ids = new Set<string>();
  const principals = new Set<string>();
  const roles = new Set<string>();
  const participants = raw.map((item: unknown) => {
    if (!item || typeof item !== "object") return unavailable();
    const row = item as Record<string, unknown>;
    const character = row.assigned_character_id === null ? null :
      catalog.characters.find((c) => c.id === row.assigned_character_id);
    if (!validPartyId(row.participant_id) || !validPartyId(row.principal_id) ||
        typeof row.display_name !== "string" || row.party_version !== before.state.version ||
        (row.assigned_character_id !== null && !character) ||
        ids.has(row.participant_id) || principals.has(row.principal_id) ||
        (character && roles.has(character.id))) return unavailable();
    ids.add(row.participant_id);
    principals.add(row.principal_id);
    if (character) roles.add(character.id);
    return {
      participantId: row.participant_id, displayName: row.display_name, isHost: row.principal_id === host,
      assignedCharacterId: character?.id ?? null, assignedCharacter: character ?? null,
    };
  });
  const after = parseSnapshot(await deps.snapshot(host, partyId), partyId);
  const confirmed = await deps.identity();
  if (!after || JSON.stringify(after) !== JSON.stringify(before) ||
      !confirmed?.isHost || confirmed.id !== host || confirmed.context !== identity.context) return unavailable();
  return {
    partyId, status: before.state.status, phaseStartedAt: before.state.phaseStartedAt,
    mysteryId: before.state.mysteryId!, title: catalog.title, characters: catalog.characters,
    dossierAvailable: catalog.dossierAvailable, participants, version: before.state.version,
  };
}
