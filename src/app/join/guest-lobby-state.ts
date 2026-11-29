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

export function pendingLobbyStatus(kind: PendingLobbyKind, unauthorized: boolean) {
  const confirmation = kind === "recovered" ? "Recovery completed. " :
    kind === "joined" ? "You joined the party. " : "";
  if (kind === "recovered" && !unauthorized) {
    return { message: `${confirmation}Your party could not be loaded yet. The credential has been used; do not submit it again. If the game has started or this continues, ask the host for help.`, canRetry: true };
  }
  return unauthorized
    ? { message: `${confirmation}This browser no longer has authorized access to the lobby. Reload the page or ask the host for help.`, canRetry: false }
    : { message: `${confirmation}Your lobby is not available yet. We’ll keep trying; if it remains unavailable, ask the host for help.`, canRetry: true };
}
