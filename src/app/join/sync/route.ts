import { lobbyService, syncUser } from "@/lib/lobby/service";

/** The optional party only selects among the verified caller's own memberships. */
export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store, max-age=0" };
  try {
    const user = await syncUser();
    if (!user) return new Response(null, { status: 401, headers });
    const parties = await lobbyService().guestParties(user.id, new URL(request.url).searchParams.get("party"));
    const confirmed = await syncUser();
    if (!confirmed || confirmed.id !== user.id || confirmed.context !== user.context) {
      return new Response(null, { status: 503, headers });
    }
    return Response.json({ ...parties, context: user.context }, { headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
