import "server-only";
import { z } from "zod";
import { agentNameSchema } from "@/server/domain/inputs";
import { env } from "@/server/env";
import { logger } from "@/server/logger";

/**
 * Calls to the starter, the service behind AGENT_STARTER_URL (README, "7.
 * Starting agents"). It gets a ticket's key and a start ID, and picks the
 * repository and the prompt itself.
 *
 * **Never log what it answers.** A 503 to a start can hold a sign-in code.
 */

/** It looks for an agent that has the ticket before it answers. */
const START_LIMIT_MS = 20_000;
/** Nobody waits for these two: a page never calls them while it renders. */
const STATE_LIMIT_MS = 10_000;
const PROJECTS_LIMIT_MS = 5_000;

const sentence = z.string().trim().min(1).max(1_000);
const refusalSchema = z.object({ error: sentence });
const acceptedSchema = z.object({ agent: agentNameSchema });
const stateSchema = z.object({
  agent: agentNameSchema,
  state: z.enum(["starting", "queued", "running", "failed"]),
  error: sentence.optional(),
});
const projectsSchema = z.object({ projects: z.array(z.string()) });

export type StartAnswer =
  | { kind: "accepted"; agent: string }
  /** `reason` may be saved and shown to anyone who sees the ticket. */
  | { kind: "refused"; reason: string }
  /** `message` is only for the owner who clicked: it can hold a code. */
  | { kind: "not_connected"; message: string }
  /** It may or may not have started the agent. */
  | { kind: "unanswered" };

/** Null when it can't be reached, is too slow or doesn't answer in JSON. */
async function call(path: string, limitMs: number, body?: unknown) {
  const { AGENT_STARTER_URL } = env();
  if (!AGENT_STARTER_URL) throw new Error("AGENT_STARTER_URL is not set");
  try {
    const response = await fetch(`${AGENT_STARTER_URL}${path}`, {
      ...(body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(limitMs),
    });
    return {
      status: response.status,
      body: (await response.json()) as unknown,
    };
  } catch (error) {
    // Only the name: a JSON error's message quotes the answer.
    const reason = error instanceof Error ? error.name : "unknown";
    logger.warn({ path, reason }, "the starter didn't answer");
    return null;
  }
}

function unexpected(path: string, status: number) {
  logger.warn({ path, status }, "the starter gave an unexpected answer");
}

export async function sendStart(
  ticket: string,
  startId: string,
): Promise<StartAnswer> {
  const path = "/start";
  const answer = await call(path, START_LIMIT_MS, { ticket, startId });
  if (!answer) return { kind: "unanswered" };
  const { status, body } = answer;
  if (status === 202) {
    const accepted = acceptedSchema.safeParse(body);
    if (accepted.success) return { kind: "accepted", ...accepted.data };
  }
  const refusal = refusalSchema.safeParse(body);
  if (refusal.success) {
    logger.warn({ ticket, status }, "the starter refused a start");
    if (status === 503)
      return { kind: "not_connected", message: refusal.data.error };
    if ([400, 403, 409].includes(status))
      return { kind: "refused", reason: refusal.data.error };
  }
  unexpected(path, status);
  return { kind: "unanswered" };
}

/** Null when it can't say. */
export async function askState(ticket: string, startId: string) {
  const answer = await call(
    `/starts/${startId}?ticket=${ticket}`,
    STATE_LIMIT_MS,
  );
  if (!answer) return null;
  const state = stateSchema.safeParse(answer.body);
  if (answer.status === 200 && state.success) return state.data;
  unexpected("/starts", answer.status);
  return null;
}

/** The keys of the projects it starts agents for. Null when it can't say. */
export async function askProjects(): Promise<string[] | null> {
  const answer = await call("/projects", PROJECTS_LIMIT_MS);
  if (!answer) return null;
  const listed = projectsSchema.safeParse(answer.body);
  if (answer.status === 200 && listed.success) return listed.data.projects;
  unexpected("/projects", answer.status);
  return null;
}

/** A click may still be waiting for its answer. */
export function mayBeWaiting(sentAt: Date): boolean {
  return Date.now() - sentAt.getTime() < START_LIMIT_MS;
}
