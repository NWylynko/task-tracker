import "server-only";
import { io } from "next/cache";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import type { OwnerActor } from "@/server/domain/actor";
import { env } from "@/server/env";
import { ACCESS_COOKIE, ACCESS_HEADER, identifyOwner } from "./access";

/**
 * The data access layer's view of who is asking: verifies the Cloudflare
 * Access token again (the proxy is not the only gate) and returns the owner.
 * Memoized per request.
 */
export const getOwner = cache(async (): Promise<OwnerActor> => {
  const token =
    (await headers()).get(ACCESS_HEADER) ??
    (await cookies()).get(ACCESS_COOKIE)?.value;
  // Verifying reads the clock (expiry). Headers can resolve during a runtime
  // prefetch, so keep the check out of every prerender.
  await io();
  const identity = await identifyOwner(token);
  return { kind: "owner", name: env().OWNER_NAME, email: identity.email };
});
