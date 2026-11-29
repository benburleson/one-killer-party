export const LOBBY = "LOBBY";
export const ACT_1 = "ACT_1";
export const ACT_2 = "ACT_2";
export const ACT_3 = "ACT_3";

export type GameplayPhase = typeof LOBBY | typeof ACT_1;

export function isGameplayPhase(phase: unknown): phase is GameplayPhase {
  return phase === LOBBY || phase === ACT_1;
}
