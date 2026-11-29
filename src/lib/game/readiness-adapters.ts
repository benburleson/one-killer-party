import "server-only";
import { authClient } from "@/lib/host/auth";
import { verifiedEmailHost } from "@/lib/host/core";
import { serviceRoleClient } from "@/lib/supabase/service-client";

export async function verifiedStartIdentity() {
  const client = await authClient(true);
  const session = await client.auth.getSession();
  const token = session.data.session?.access_token;
  if (session.error || !token) return null;
  const user = await client.auth.getUser(token);
  const host = user.error ? null : verifiedEmailHost(user.data.user);
  if (!host) return null;
  const claims = await client.auth.getClaims(token);
  if (claims.error || !claims.data || claims.data.claims.sub !== host ||
      typeof claims.data.claims.session_id !== "string") return null;
  return { principalId: host, sessionId: claims.data.claims.session_id };
}

export async function gameStartSnapshot(id: string, host: string) {
  const { data, error } = await serviceRoleClient().rpc("get_game_start_snapshot", {
    p_host: host, p_party_id: id,
  });
  if (error) throw new Error("unavailable");
  return data;
}
