import "server-only";
import { io } from "next/cache";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import type { OwnerActor, Viewer } from "@/server/domain/actor";
import { DomainError } from "@/server/domain/errors";
import { logger } from "@/server/logger";
import { changeMarker } from "@/server/realtime/change-marker";
import { ACCESS_COOKIE, ACCESS_HEADER, identifyViewer } from "./access";
import { READ_ONLY_REFUSAL } from "./reader";

/** How far the database was before this request read anything for its page. */
export const pageMarker = cache(changeMarker);

/**
 * The data access layer's view of who is asking: verifies the Cloudflare
 * Access token again (the proxy is not the only gate). Memoized per request.
 *
 * This lets a reader in, so call it only where nothing is written and nothing
 * shown is a secret. Everywhere else, call getOwner.
 *
 * Every part of a page awaits this before it reads anything, so taking the
 * page's marker here puts it before all of them.
 */
export const getViewer = cache(async (): Promise<Viewer> => {
  const token =
    (await headers()).get(ACCESS_HEADER) ??
    (await cookies()).get(ACCESS_COOKIE)?.value;
  // Verifying reads the clock (expiry). Headers can resolve during a runtime
  // prefetch, so keep the check out of every prerender.
  await io();
  const viewer = await identifyViewer(token);
  await pageMarker();
  return viewer;
});

/** The owner. Refuses a reader, so whatever calls this is closed to one. */
export async function getOwner(): Promise<OwnerActor> {
  const viewer = await getViewer();
  if (viewer.kind !== "owner") {
    logger.warn({ reader: viewer.name }, "refused: read-only sign-in");
    throw new DomainError("forbidden", READ_ONLY_REFUSAL);
  }
  return viewer;
}
