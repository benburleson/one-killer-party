import { ACT_1, LOBBY, type GameplayPhase } from "../game/phases.ts";
import { validPartyId } from "../host/core.ts";
import { isCanonicalId } from "../mystery-content/ids.ts";
import { publishedVersionRefSchema, type PublishedVersionRef } from "../mystery-content/schema.ts";

type Character = Readonly<{ id: string; publicName: string; archetype: string; description: string }>;
type Catalog = Readonly<{ title: string; characters: readonly Character[]; dossierAvailable: boolean }>;
type Identity = Readonly<{ id: string; isHost: boolean; context: string }>;

export type GuestPartySummary = {
  partyId: string;
  participantId: string;
  displayName: string;
  status: GameplayPhase;
  phaseStartedAt: string | null;
  version: number;
};
export type GuestMembership = GuestPartySummary & {
  title: string;
  participantCount: number;
  dossierAvailable: boolean;
  isHost: boolean;
  assignedCharacterId: string | null;
  assignedCharacter: Character | null;
};
export type GuestParties = { memberships: GuestPartySummary[]; selected: GuestMembership | null };
export type GuestDependencies = Readonly<{
  identity(): Promise<Identity | null>;
  rows(principal: string): Promise<unknown>;
  /** A null pin is the legacy public placeholder, which has no private package. */
  catalog(pin: PublishedVersionRef | null): Promise<Catalog>;
}>;

const LEGACY_ID = "blackwood-affair";
const LEGACY_VERSION = "first-playtest-placeholder-v1";

type Row = GuestPartySummary & {
  participantCount: number; assignedCharacterId: string | null; isOwner: boolean;
  pin: PublishedVersionRef | null; mysteryId: string; mysteryVersion: string;
};

function unavailable(): never {
  throw new Error("Lobby command unavailable");
}

function parseRow(raw: unknown): Row {
  if (!raw || typeof raw !== "object") return unavailable();
  const row = raw as Record<string, unknown>;
  const started = row.status === ACT_1;
  if (!validPartyId(row.party_id) || !validPartyId(row.participant_id) ||
      typeof row.display_name !== "string" || (row.status !== LOBBY && !started) ||
      typeof row.party_version !== "number" || !Number.isSafeInteger(row.party_version) ||
      row.party_version < 0 || row.party_version > 2147483647 ||
      (started ? typeof row.phase_started_at !== "string" || !Number.isFinite(Date.parse(row.phase_started_at))
        : row.phase_started_at !== null) ||
      typeof row.participant_count !== "number" || !Number.isSafeInteger(row.participant_count) ||
      row.participant_count < 1 || row.participant_count > 8 ||
      (row.assigned_character_id !== null && !isCanonicalId(row.assigned_character_id)) ||
      typeof row.mystery_id !== "string" || typeof row.mystery_version !== "string" ||
      typeof row.is_owner !== "boolean") return unavailable();
  const legacy = row.mystery_id === LEGACY_ID && row.mystery_version === LEGACY_VERSION &&
    row.schema_version === null && row.digest_sha256 === null;
  const pin = publishedVersionRefSchema.safeParse({
    mysteryId: row.mystery_id, version: row.mystery_version,
    schemaVersion: row.schema_version, digestSha256: row.digest_sha256,
  });
  // A started party always has a published pin and a complete assigned roster.
  if (legacy ? started : !pin.success) return unavailable();
  if (started && (row.assigned_character_id === null || row.participant_count !== 8)) return unavailable();
  return {
    partyId: row.party_id, participantId: row.participant_id, displayName: row.display_name,
    status: row.status as GameplayPhase, phaseStartedAt: row.phase_started_at as string | null,
    version: row.party_version, participantCount: row.participant_count,
    assignedCharacterId: row.assigned_character_id as string | null, isOwner: row.is_owner,
    pin: legacy || !pin.success ? null : pin.data,
    mysteryId: row.mystery_id, mysteryVersion: row.mystery_version,
  };
}

function parseRows(raw: unknown): Row[] {
  if (!Array.isArray(raw)) return unavailable();
  const rows = raw.map(parseRow);
  if (new Set(rows.map((row) => row.partyId)).size !== rows.length ||
      new Set(rows.map((row) => row.participantId)).size !== rows.length) return unavailable();
  return rows;
}

function sameIdentity(a: Identity | null, b: Identity | null): a is Identity {
  return !!a && !!b && validPartyId(a.id) && a.id === b.id && a.isHost === b.isHost &&
    typeof a.context === "string" && a.context.length > 0 && a.context === b.context;
}

/**
 * Lists the verified caller's own memberships and projects at most one party
 * in detail. Only the selected party's public catalog is loaded; the party
 * identifier selects among the caller's memberships and confers no access.
 * The identity, phase, revision, pin, participant and role are rechecked
 * after the catalog read, and any change fails closed.
 */
export async function readGuestParties(
  principal: unknown, selectedPartyId: unknown, deps: GuestDependencies,
): Promise<GuestParties> {
  if (!validPartyId(principal)) return unavailable();
  const identity = await deps.identity();
  if (!sameIdentity(identity, identity) || identity.id !== principal) return unavailable();
  const before = parseRows(await deps.rows(principal));
  const wanted = validPartyId(selectedPartyId) ? selectedPartyId.toLowerCase() : null;
  const chosen = wanted ? before.find((row) => row.partyId === wanted) :
    before.length === 1 ? before[0] : undefined;
  let detail: Omit<GuestMembership, keyof GuestPartySummary> | null = null;
  if (chosen) {
    const catalog = await deps.catalog(chosen.pin);
    if (!catalog || typeof catalog.title !== "string" || !Array.isArray(catalog.characters) ||
        catalog.characters.length !== 8 || catalog.dossierAvailable !== (chosen.pin !== null) ||
        catalog.characters.some((c) => !c || !isCanonicalId(c.id) || typeof c.publicName !== "string" ||
          typeof c.archetype !== "string" || typeof c.description !== "string")) return unavailable();
    const character = chosen.assignedCharacterId === null ? null :
      catalog.characters.find((c) => c.id === chosen.assignedCharacterId);
    if (character === undefined) return unavailable();
    detail = {
      title: catalog.title, participantCount: chosen.participantCount,
      dossierAvailable: catalog.dossierAvailable, isHost: chosen.isOwner && identity.isHost,
      assignedCharacterId: character?.id ?? null,
      assignedCharacter: character ? {
        id: character.id, publicName: character.publicName,
        archetype: character.archetype, description: character.description,
      } : null,
    };
  }
  const after = parseRows(await deps.rows(principal));
  if (!sameIdentity(identity, await deps.identity())) return unavailable();
  const summary = ({ partyId, participantId, displayName, status, phaseStartedAt, version }: Row): GuestPartySummary =>
    ({ partyId, participantId, displayName, status, phaseStartedAt, version });
  if (!chosen || !detail) return { memberships: after.map(summary), selected: null };
  const current = after.find((row) => row.partyId === chosen.partyId);
  if (!current || JSON.stringify(current) !== JSON.stringify(chosen)) return unavailable();
  return { memberships: after.map(summary), selected: { ...summary(current), ...detail } };
}
