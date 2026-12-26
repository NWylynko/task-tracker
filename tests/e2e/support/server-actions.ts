import { readFileSync } from "node:fs";
import path from "node:path";
import type { APIRequestContext } from "@playwright/test";
import { BASE_URL } from "./settings";

/**
 * Calls Server Actions the way the browser does, without the page: what the
 * server answers when someone skips the UI.
 */

type Manifest = { node: Record<string, { exportedName: string }> };

/** Every Server Action in the build under test: name → id. */
export function serverActions(): Map<string, string> {
  const manifest = JSON.parse(
    readFileSync(
      path.resolve(
        import.meta.dirname,
        "../../../.next/standalone/.next/server/server-reference-manifest.json",
      ),
      "utf8",
    ),
  ) as Manifest;
  return new Map(
    Object.entries(manifest.node).map(([id, { exportedName }]) => [
      exportedName,
      id,
    ]),
  );
}

/** Sends one action call; returns the raw response, which holds its result. */
export async function callAction(
  request: APIRequestContext,
  token: string,
  name: string,
  ...args: unknown[]
): Promise<string> {
  return callActionAt(request, `${BASE_URL}/settings`, token, name, ...args);
}

/** The same, at any address. Without a token it has no Access sign-in. */
export async function callActionAt(
  request: APIRequestContext,
  url: string,
  token: string | null,
  name: string,
  ...args: unknown[]
): Promise<string> {
  const id = serverActions().get(name);
  if (!id) throw new Error(`no Server Action named ${name} in the build`);
  const response = await request.post(url, {
    headers: {
      ...(token === null ? {} : { "cf-access-jwt-assertion": token }),
      "next-action": id,
      accept: "text/x-component",
      "content-type": "text/plain;charset=UTF-8",
      origin: new URL(url).origin,
    },
    data: JSON.stringify(args),
  });
  return `${String(response.status())} ${await response.text()}`;
}
