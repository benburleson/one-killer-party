export type PendingLobbyKind = "joined" | "recovered" | "existing";

export function pendingLobbyResolved(
  kind: PendingLobbyKind | null,
  target: { partyId: string; participantId: string } | null,
  memberships: { partyId: string; participantId: string }[],
) {
  if (kind === "existing") return true;
  if (kind === "recovered") {
    return !!target && memberships.some((member) =>
      member.partyId === target.partyId && member.participantId === target.participantId);
  }
  return kind === "joined" && memberships.length > 0;
}

/**
 * The party to select after a successful join or recovery: the admitted party,
 * or the recovery target when only the commit is known. A committed join with
 * no projection has no known party, so any earlier requested party is dropped
 * (null) rather than kept; the next sync then selects among actual memberships.
 */
export function selectionAfterAdmission(result: {
  membership?: { partyId: string } | null;
  recoveryTarget?: { partyId: string } | null;
}): string | null {
  return result.membership?.partyId ?? result.recoveryTarget?.partyId ?? null;
}

export function pendingLobbyStatus(kind: PendingLobbyKind, unauthorized: boolean) {
  const confirmation = kind === "recovered" ? "Recovery completed. " :
    kind === "joined" ? "You joined the party. " : "";
  if (kind === "recovered" && !unauthorized) {
    return { message: `${confirmation}Your party could not be loaded yet. The credential has been used; do not submit it again. We’ll keep checking; if this continues, ask the host for help.`, canRetry: true };
  }
  return unauthorized
    ? { message: `${confirmation}This browser no longer has authorized access to the lobby. Reload the page or ask the host for help.`, canRetry: false }
    : { message: `${confirmation}Your lobby is not available yet. We’ll keep trying; if it remains unavailable, ask the host for help.`, canRetry: true };
}

export type GuestPartySummary = {
  partyId: string; participantId: string; displayName: string;
  status: "LOBBY" | "ACT_1"; phaseStartedAt: string | null; version: number;
};
export type GuestMembership = GuestPartySummary & {
  title: string; participantCount: number; dossierAvailable: boolean; isHost: boolean;
  assignedCharacterId: string | null;
  assignedCharacter: { id: string; publicName: string; archetype: string; description: string } | null;
};
export type GuestSync = { context: string; memberships: GuestPartySummary[]; selected: GuestMembership | null };

function summary(value: unknown): value is GuestPartySummary {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.partyId === "string" && typeof item.participantId === "string" &&
    typeof item.displayName === "string" && Number.isSafeInteger(item.version) && (item.version as number) >= 0 &&
    (item.status === "LOBBY" ? item.phaseStartedAt === null :
      item.status === "ACT_1" && typeof item.phaseStartedAt === "string" &&
        Number.isFinite(Date.parse(item.phaseStartedAt)));
}

function membership(value: unknown): value is GuestMembership {
  if (!summary(value)) return false;
  const item = value as Record<string, unknown>;
  if (typeof item.title !== "string" || !Number.isSafeInteger(item.participantCount) ||
      typeof item.dossierAvailable !== "boolean" || typeof item.isHost !== "boolean") return false;
  if (item.assignedCharacterId === null) return item.assignedCharacter === null && item.status === "LOBBY";
  if (typeof item.assignedCharacterId !== "string" ||
      !item.assignedCharacter || typeof item.assignedCharacter !== "object") return false;
  const card = item.assignedCharacter as Record<string, unknown>;
  return card.id === item.assignedCharacterId && typeof card.publicName === "string" &&
    typeof card.archetype === "string" && typeof card.description === "string";
}

/**
 * Accepts only a complete, coherent snapshot in a supported phase. The
 * selected party must be one of the listed memberships with the same
 * participant, phase, timestamp and revision; anything else is rejected whole.
 */
export function parseGuestSync(data: unknown): GuestSync | null {
  if (!data || typeof data !== "object") return null;
  const value = data as Record<string, unknown>;
  if (typeof value.context !== "string" || !/^[0-9a-f]{64}$/.test(value.context) ||
      !Array.isArray(value.memberships) || !value.memberships.every(summary) ||
      new Set(value.memberships.map((item) => item.partyId)).size !== value.memberships.length) return null;
  const selected = value.selected ?? null;
  if (selected !== null) {
    if (!membership(selected)) return null;
    const listed = value.memberships.find((item) => item.partyId === selected.partyId);
    if (!listed || listed.participantId !== selected.participantId || listed.status !== selected.status ||
        listed.phaseStartedAt !== selected.phaseStartedAt || listed.version !== selected.version) return null;
  }
  return { context: value.context, memberships: value.memberships, selected };
}

/** Changes whenever any party, participant, phase, revision, role or eligibility changes. */
export function guestContextKey(memberships: readonly GuestPartySummary[], selected: GuestMembership | null) {
  return JSON.stringify([
    memberships.map(({ partyId, participantId, status, phaseStartedAt, version }) =>
      JSON.stringify([partyId, participantId, status, phaseStartedAt, version])).sort(),
    selected && [selected.partyId, selected.assignedCharacterId, selected.dossierAvailable, selected.isHost],
  ]);
}
