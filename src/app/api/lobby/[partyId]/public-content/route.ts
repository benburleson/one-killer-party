import { getPublicGameplay } from "@/lib/mystery-content/gameplay";
import { gameplayMethodResponse, gameplayRequest } from "@/lib/mystery-content/gameplay-request";
import { sameOrigin } from "@/lib/request";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ partyId: string }> }) {
  return gameplayRequest(params, { sameOrigin, read: getPublicGameplay });
}

export function OPTIONS() { return gameplayMethodResponse(true); }
export function GET() { return gameplayMethodResponse(); }
export function HEAD() { return gameplayMethodResponse(); }
export function PUT() { return gameplayMethodResponse(); }
export function PATCH() { return gameplayMethodResponse(); }
export function DELETE() { return gameplayMethodResponse(); }
