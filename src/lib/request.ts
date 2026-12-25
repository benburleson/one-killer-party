import "server-only";
import { headers } from "next/headers";
import { authConfig } from "@/lib/host/auth";

/** Server actions accept requests whose Origin matches APP_URL. Some privacy extensions and older
 * embedded browsers omit Origin entirely; those requests are accepted so the host flow keeps working. */
export async function sameOrigin(): Promise<boolean> {
  const origin = (await headers()).get("origin");
  return origin === null || origin === authConfig().origin;
}
