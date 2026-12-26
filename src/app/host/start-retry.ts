/**
 * After an uncertain start outcome, another deliberate attempt waits for a
 * confirmed sync that was read after the outcome. `checkedAt` is the
 * confirmed-sync count when the outcome arrived (with any in-flight sync
 * discarded), so only a later count qualifies.
 */
export function startAwaitingCanonical(
  outcome: string | undefined, checkedAt: number | null, reconciliation: number,
): boolean {
  return outcome === "unknown" && (checkedAt === null || reconciliation <= checkedAt);
}
