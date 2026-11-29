import "server-only";
import { authClient } from "@/lib/host/auth";
import { verifiedEmailHost } from "@/lib/host/core";
import { serviceRoleClient } from "@/lib/supabase/service-client";
import {
  gameplayBrowserContext, getOwnGameplayCore, getPublicGameplayCore,
  type GameplayDependencies, type GameplayResult,
} from "./gameplay-core";
import { loadPublishedMysteryDefinition } from "./trusted-loader";

export function gameplayDependencies(): GameplayDependencies {
  return {
    async identity() {
      const client = await authClient(true);
      const session = await client.auth.getSession();
      const token = session.data.session?.access_token;
      if (session.error || !token) return null;
      const user = await client.auth.getUser(token);
      if (user.error || !user.data.user) return null;
      const claims = await client.auth.getClaims(token);
      if (claims.error || !claims.data || claims.data.claims.sub !== user.data.user.id ||
          typeof claims.data.claims.session_id !== "string") return null;
      return {
        principalId: user.data.user.id, sessionId: claims.data.claims.session_id,
        isHost: verifiedEmailHost(user.data.user) === user.data.user.id,
      };
    },
    async snapshot(id, principalId) {
      const { data, error } = await serviceRoleClient().rpc("get_gameplay_authorization_snapshot", {
        p_party_id: id, p_principal_id: principalId,
      });
      if (error) throw new Error("unavailable");
      return data;
    },
    load: loadPublishedMysteryDefinition,
  };
}

async function browserResult<T>(result: GameplayResult<T>) {
  if (result.kind !== "ok") return result;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) return { kind: "unavailable" } as const;
  return { kind: "ok", context: gameplayBrowserContext(result.context, serviceKey), content: result.content } as const;
}

export async function getPublicGameplay(partyId: unknown) {
  return browserResult(await getPublicGameplayCore(partyId, gameplayDependencies()));
}

export async function getOwnGameplay(partyId: unknown) {
  return browserResult(await getOwnGameplayCore(partyId, gameplayDependencies()));
}
