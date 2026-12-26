import { Suspense } from "react";
import { connection } from "next/server";
import { validPartyId } from "@/lib/host/core";
import { lobbyService, signedInUser, type GuestParties } from "@/lib/lobby/service";
import { GuestEntry } from "./forms";

type Search = Promise<{ [key: string]: string | string[] | undefined }>;

async function JoinContent({ searchParams }: { searchParams: Search }) {
  await connection();
  const { party } = await searchParams;
  // The identifier only selects among this session's own memberships.
  const requested = validPartyId(party) ? party.toLowerCase() : null;
  let user = null;
  let parties: GuestParties = { memberships: [], selected: null };
  let membershipUnavailable = false;
  try {
    user = await signedInUser();
    if (user) parties = await lobbyService().guestParties(user.id, requested);
  } catch {
    membershipUnavailable = !!user?.isAnonymous;
  }
  return <main className="min-h-screen bg-[#171923] px-4 py-8 text-white sm:px-6 sm:py-12">
    <div className="mx-auto max-w-2xl">
      <h1 className="text-3xl font-bold">{parties.selected?.status === "ACT_1" ? parties.selected.title : "Join the Blackwood Affair"}</h1>
      {parties.selected?.status !== "ACT_1" &&
        <p className="mt-4">Use the host’s invitation link or enter its eight-character code.</p>}
      <GuestEntry initialParties={parties.memberships} initialSelected={parties.selected}
        requestedPartyId={requested} hostSession={!!user && !user.isAnonymous}
        membershipUnavailable={membershipUnavailable} />
    </div>
  </main>;
}

export default function JoinPage({ searchParams }: { searchParams: Search }) {
  return (
    <Suspense fallback={<main className="min-h-screen bg-[#171923] px-6 py-12 text-white">Loading lobby…</main>}>
      <JoinContent searchParams={searchParams} />
    </Suspense>
  );
}
