import { validPartyId } from "../host/core.ts";
import { ACT_1 } from "./phases.ts";
import { parseStartSnapshot, type StartResult } from "./start-core.ts";

export type StartReconciliation = Readonly<{
  kind: "active" | "conflict" | "not_ready" | "unavailable" | "unknown";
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
