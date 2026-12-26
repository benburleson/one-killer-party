"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { authClient, authConfig, currentUserId, hasAuthenticatedSession } from "@/lib/host/auth";
import { originMismatchDetails, parsePartyVersion, safeAuthErrorDetails, validEmail, type IssueResult } from "@/lib/host/core";
import { service } from "@/lib/host/service";
import { forwardedClientAddress } from "@/lib/lobby/core";
import { lobbyService, rateBucketHash } from "@/lib/lobby/service";
import { startPartyAndReconcile } from "@/lib/game/start";
import type { StartReconciliation } from "@/lib/game/readiness-reconciliation";
import { sameOrigin } from "@/lib/request";
import { captchaTokenFromForm } from "@/lib/turnstile-token";

export type FormState = { message?: string; result?: IssueResult; link?: string; issuedVersion?: number };
export type LobbyActionState = { message?: string; token?: string; updated?: boolean; conflict?: boolean };
export type StartActionState = { outcome?: StartReconciliation["kind"] };

export async function signIn(_state: FormState, form: FormData): Promise<FormState> {
  const neutralResponse = { message: "If sign-in is available, check your email for a link." };
  // Keep the response identical for all outcomes; diagnostic fields are fixed and non-identifying.
  try {
    const requestOrigin = (await headers()).get("origin");
    const configuredOrigin = authConfig().origin;
    if (requestOrigin !== configuredOrigin) {
      console.warn("host_magic_link", {
        stage: "origin_rejected",
        ...originMismatchDetails(requestOrigin, configuredOrigin),
      });
      return neutralResponse;
    }
    if (await hasAuthenticatedSession()) return neutralResponse;
    const email = form.get("email");
    if (!validEmail(email)) {
      console.warn("host_magic_link", { stage: "invalid_email_format" });
      return neutralResponse;
    }
    const captchaToken = captchaTokenFromForm(form);
    if (!captchaToken) return neutralResponse;
    const client = await authClient();
    const { error } = await client.auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: `${authConfig().origin}/auth/callback`, captchaToken },
    });
    if (error) {
      console.warn("host_magic_link", {
        stage: "provider_rejected",
        ...safeAuthErrorDetails(error),
      });
    } else {
      // A successful API response does not guarantee delivery to the inbox.
      console.info("host_magic_link", { stage: "provider_accepted" });
    }
  } catch {
    // Intentionally omit exception details: SDK errors can contain identifiers or request data.
    console.error("host_magic_link", { stage: "unexpected_server_error" });
  }
  return neutralResponse;
}

export async function signOut() {
  try {
    if (!(await sameOrigin())) return;
    const client = await authClient();
    await client.auth.signOut({ scope: "local" });
  } catch {
    return;
  }
  redirect("/host");
}

export async function createParty(_state: FormState, form: FormData): Promise<FormState> {
  try {
    if (!(await sameOrigin())) return { message: "Request unavailable." };
    const result = await service().create(form.get("partyId"));
    if (result.kind === "issued") {
      revalidatePath("/host");
      return { result, link: `${authConfig().origin}/join#code=${result.code}` };
    }
    if (result.kind === "existing") return { result };
  } catch {
    // Never return database or provider errors.
  }
  return { message: "Could not create party. Please try again." };
}

export async function rotateInvite(_state: FormState, form: FormData): Promise<FormState> {
  try {
    if (!(await sameOrigin()) || form.get("confirm") !== "yes") {
      return { message: "Confirm that the previous code will stop working." };
    }
    const version = parsePartyVersion(form.get("version"));
    const result = await service().rotate(form.get("partyId"), version);
    if (result.kind === "issued" && version !== null) {
      return { result, link: `${authConfig().origin}/join#code=${result.code}`, issuedVersion: version + 1 };
    }
  } catch {
    // Never return database or provider errors.
  }
  return { message: "Could not rotate invite. The party may have changed; reload it before trying again." };
}

export async function enrollAsPlayer(_state: LobbyActionState, form: FormData): Promise<LobbyActionState> {
  try {
    if (!(await sameOrigin())) return { message: "Request unavailable." };
    const partyId = form.get("partyId");
    const displayName = form.get("displayName");
    const host = await currentUserId();
    if (!host || typeof partyId !== "string" || typeof displayName !== "string" ||
        !await lobbyService().enrollHost(host, partyId, displayName)) {
      return { message: "Could not join this party as a player. It may be full or unavailable." };
    }
    revalidatePath(`/host/${partyId}`);
    return { message: "You joined as a player." };
  } catch {
    return { message: "Could not join this party as a player." };
  }
}

export async function removeParticipant(_state: LobbyActionState, form: FormData): Promise<LobbyActionState> {
  try {
    if (!(await sameOrigin()) || form.get("confirm") !== "yes") {
      return { message: "Confirm the participant removal before continuing." };
    }
    const partyId = form.get("partyId");
    const participantId = form.get("participantId");
    const host = await currentUserId();
    if (!host || typeof partyId !== "string" || typeof participantId !== "string" ||
        !await lobbyService().remove(host, partyId, participantId)) {
      return { message: "Could not remove this participant. The party may have changed." };
    }
    revalidatePath(`/host/${partyId}`);
    return { message: "Participant removed. They must use a new identity to join again." };
  } catch {
    return { message: "Could not remove this participant." };
  }
}

export async function assignCharacter(_state: LobbyActionState, form: FormData): Promise<LobbyActionState> {
  try {
    if (!(await sameOrigin())) return { message: "Request unavailable." };
    const partyId = form.get("partyId");
    const participantId = form.get("participantId");
    const characterValue = form.get("characterId");
    const version = parsePartyVersion(form.get("version"));
    const host = await currentUserId();
    if (!host || typeof partyId !== "string" || typeof participantId !== "string" ||
        typeof characterValue !== "string" || version === null) {
      return { message: "Could not update this assignment. Refresh the party and try again." };
    }
    const outcome = await lobbyService().assignCharacter(
      host,
      partyId,
      participantId,
      characterValue === "" ? null : characterValue,
      version,
      form.get("confirmChange") === "yes",
    );
    if (outcome === "changed" || outcome === "unchanged") {
      // Refresh canonical roster only after successful assignment.
      // A stale-version rejection must keep its local error message visible.
      revalidatePath(`/host/${partyId}`);
      return { message: "Character assignment updated.", updated: true };
    }
    if (outcome === "conflict") {
      return { message: "The party changed since this roster loaded. Refresh and retry.", conflict: true };
    }
    if (outcome === "occupied") {
      return { message: "That character is already assigned. Refresh and choose an available role." };
    }
    if (outcome === "confirmation_required") {
      return { message: "Confirm the reassignment or clearing before continuing." };
    }
  } catch {
    // Never return database or provider errors.
  }
  return { message: "Could not update this assignment. Refresh the party and try again." };
}

export async function initiateRecovery(_state: LobbyActionState, form: FormData): Promise<LobbyActionState> {
  try {
    if (!(await sameOrigin()) || form.get("confirmIdentity") !== "yes") {
      return { message: "Confirm that you verified this participant in person or out of band." };
    }
    const partyId = form.get("partyId");
    const participantId = form.get("participantId");
    const host = await currentUserId();
    if (!host || typeof partyId !== "string" || typeof participantId !== "string") {
      return { message: "Could not start recovery." };
    }
    const token = await lobbyService().initiateRecovery(
      host,
      partyId,
      participantId,
      rateBucketHash("recovery-issue", host, forwardedClientAddress(await headers())),
    );
    if (!token) return { message: "Could not start recovery. The party may have changed." };
    return { token };
  } catch {
    return { message: "Could not start recovery." };
  }
}

/**
 * Starts Act I for the verified owning host. The browser supplies only the
 * party, its expected revision and an explicit confirmation; the principal,
 * pin, roster, phase and timestamp are resolved on the server. The reported
 * outcome is the canonical state read after the command, never its response
 * alone, and an uncertain outcome is never replayed here.
 */
export async function startParty(_state: StartActionState, form: FormData): Promise<StartActionState> {
  try {
    if (!(await sameOrigin())) return { outcome: "unavailable" };
    const partyId = form.get("partyId");
    const version = parsePartyVersion(form.get("version"));
    if (typeof partyId !== "string" || version === null) return { outcome: "unavailable" };
    const { kind } = await startPartyAndReconcile(partyId, version, form.get("confirm") === "yes");
    if (kind === "active") revalidatePath(`/host/${partyId}`);
    return { outcome: kind };
  } catch {
    // The command may have run; only a canonical read can say.
    return { outcome: "unknown" };
  }
}
