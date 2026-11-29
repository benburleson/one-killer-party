import { validPartyId } from "../host/core.ts";
import type { PublishedVersionRef } from "../mystery-content/schema.ts";
import type { TrustedPackageLoadResult } from "../mystery-content/trusted-loader-core.ts";
import { ACT_1, LOBBY } from "./phases.ts";
import { parseStartSnapshot, readyStartPackage } from "./start-core.ts";

type Identity = Readonly<{ principalId: string; sessionId: string }>;
type Dependencies = Readonly<{
  identity(): Promise<Identity | null>;
  startSnapshot(partyId: string, hostId: string): Promise<unknown>;
  readinessSnapshot(partyId: string, hostId: string): Promise<unknown>;
  load(pin: PublishedVersionRef): Promise<TrustedPackageLoadResult>;
}>;
export type ReadinessResult = Readonly<{
  kind: "ready" | "incomplete" | "unavailable" | "already_started" | "stale";
}>;

function validIdentity(value: Identity | null): value is Identity {
  return !!value && validPartyId(value.principalId) && validPartyId(value.sessionId);
}

function parseReadiness(raw: unknown, partyId: string) {
  const snapshot = parseStartSnapshot(raw, partyId);
  if (!snapshot || !Array.isArray(raw)) return null;
  const row = raw[0] as Record<string, unknown>;
  if (typeof row.roster_ready !== "boolean" || typeof row.pin_published !== "boolean") return null;
  return { snapshot, rosterReady: row.roster_ready, pinPublished: row.pin_published };
}

function sameSnapshot(a: NonNullable<ReturnType<typeof parseStartSnapshot>>,
  b: NonNullable<ReturnType<typeof parseStartSnapshot>>) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Advisory only: this dependency contract contains no mutation capability. */
export async function checkGameReadiness(
  partyId: unknown, expectedVersion: unknown, dependencies: Dependencies,
): Promise<ReadinessResult> {
  if (!validPartyId(partyId) || typeof expectedVersion !== "number" ||
      !Number.isInteger(expectedVersion) || expectedVersion < 0 || expectedVersion > 2147483647) {
    return { kind: "unavailable" };
  }
  const id = partyId.toLowerCase();
  try {
    const identity = await dependencies.identity();
    if (!validIdentity(identity)) return { kind: "unavailable" };
    const read = async () => {
      const start = parseStartSnapshot(await dependencies.startSnapshot(id, identity.principalId), id);
      const readiness = parseReadiness(await dependencies.readinessSnapshot(id, identity.principalId), id);
      if (!start || !readiness) return null;
      if (!sameSnapshot(start, readiness.snapshot)) return "stale" as const;
      return readiness;
    };
    const before = await read();
    if (!before) return { kind: "unavailable" };
    if (before === "stale") return { kind: "stale" };
    if (before.snapshot.version !== expectedVersion) return { kind: "stale" };

    let packageReady = false;
    if (before.snapshot.status === LOBBY && before.pinPublished) {
      const loaded = await dependencies.load(before.snapshot.pin);
      packageReady = loaded.ok && readyStartPackage(loaded.definition, before.snapshot.pin, before.snapshot.characterIds);
    }

    const after = await read();
    const currentIdentity = await dependencies.identity();
    if (!validIdentity(currentIdentity) || currentIdentity.principalId !== identity.principalId ||
        currentIdentity.sessionId !== identity.sessionId) return { kind: "unavailable" };
    if (!after) return { kind: "unavailable" };
    if (after === "stale" || !sameSnapshot(before.snapshot, after.snapshot) ||
        before.rosterReady !== after.rosterReady || before.pinPublished !== after.pinPublished) return { kind: "stale" };
    if (after.snapshot.status === ACT_1) return { kind: "already_started" };
    if (!after.pinPublished || !packageReady) return { kind: "unavailable" };
    if (!after.rosterReady) return { kind: "incomplete" };
    return { kind: "ready" };
  } catch {
    return { kind: "unavailable" };
  }
}
