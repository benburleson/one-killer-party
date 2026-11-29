const headers = { "Cache-Control": "private, no-store, max-age=0" };
const unavailable = (status: number) => Response.json({ error: "Content unavailable" }, { status, headers });

type ReadResult =
  | Readonly<{ kind: "ok"; context: unknown; content: unknown }>
  | Readonly<{ kind: "unauthorized" | "unavailable" }>;

export async function gameplayRequest(
  partyId: Promise<{ partyId: string }>,
  dependencies: Readonly<{
    sameOrigin(): Promise<boolean>;
    read(partyId: string): Promise<ReadResult>;
  }>,
): Promise<Response> {
  try {
    if (!await dependencies.sameOrigin()) return unavailable(403);
    const result = await dependencies.read((await partyId).partyId);
    if (result.kind === "unauthorized") return unavailable(404);
    if (result.kind === "unavailable") return unavailable(503);
    return Response.json({ context: result.context, content: result.content }, { headers });
  } catch {
    return unavailable(503);
  }
}

export function gameplayMethodResponse(options = false): Response {
  return new Response(null, {
    status: options ? 204 : 405,
    headers: { ...headers, Allow: "POST, OPTIONS" },
  });
}
