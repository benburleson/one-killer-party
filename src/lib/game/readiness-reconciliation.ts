import { validPartyId } from "../host/core.ts";
import { ACT_1 } from "./phases.ts";
import { parseStartSnapshot, type StartResult } from "./start-core.ts";

export type StartReconciliation = Readonly<{
  kind: "active" | "conflict" | "not_ready" | "unavailable" | "unknown" | "disabled";
}>;

/**
 * The supplied read must verify the owning host and the same session around
 * the canonical snapshot. This function never invokes or authorizes a retry.
 */
export async function reconcileStartResult(
  partyId: unknown,
  expectedVersion: unknown,
  result: StartResult,
  readCanonical: () => Promise<unknown>,
): Promise<StartReconciliation> {
  if (!validPartyId(partyId) || typeof expectedVersion !== "number" ||
      !Number.isInteger(expectedVersion) || expectedVersion < 0 || expectedVersion > 2147483647) {
    return { kind: "unavailable" };
  }
  // A closed release gate executed nothing; report it rather than a party state.
  if (result.kind === "disabled") return { kind: "disabled" };
  try {
    const snapshot = parseStartSnapshot(await readCanonical(), partyId.toLowerCase());
    if (!snapshot) return { kind: "unknown" };
    if (snapshot.status === ACT_1) return { kind: "active" };
    if (snapshot.version !== expectedVersion) return { kind: "conflict" };
    if (result.kind === "conflict") return { kind: "conflict" };
    if (result.kind === "not_ready") return { kind: "not_ready" };
    if (result.kind === "unavailable") return { kind: "unavailable" };
    // A response can be lost or inconsistent with a later read; do not infer
    // that a delayed command cannot still commit, or automatically replay it.
    return { kind: "unknown" };
  } catch {
    return { kind: "unknown" };
  }
}

type Identity = Readonly<{ principalId: string; sessionId: string }>;

/**
 * Runs one start command and reports only what a canonical owner read
 * confirms. The command is never repeated here: an uncertain outcome stays
 * `unknown` until the host deliberately checks the party again.
 */
export async function startAndReconcile(
  partyId: unknown,
  expectedVersion: unknown,
  confirmed: unknown,
  dependencies: Readonly<{
    gate(): boolean;
    start(partyId: unknown, expectedVersion: unknown, confirmed: unknown): Promise<StartResult>;
    identity(): Promise<Identity | null>;
    snapshot(partyId: string, hostId: string): Promise<unknown>;
  }>,
): Promise<StartReconciliation> {
  let open = false;
  try { open = dependencies.gate() === true; } catch { open = false; }
  if (!open) return { kind: "disabled" };
  if (confirmed !== true) return { kind: "unavailable" };
  let result: StartResult;
  try {
    result = await dependencies.start(partyId, expectedVersion, confirmed);
  } catch {
    result = { kind: "unknown" };
  }
  return reconcileStartResult(partyId, expectedVersion, result, async () => {
    const before = await dependencies.identity();
    if (!before || !validPartyId(before.principalId) || !validPartyId(partyId)) throw new Error("unavailable");
    const snapshot = await dependencies.snapshot(partyId.toLowerCase(), before.principalId);
    const after = await dependencies.identity();
    if (!after || after.principalId !== before.principalId || after.sessionId !== before.sessionId) {
      throw new Error("unavailable");
    }
    return snapshot;
  });
}
