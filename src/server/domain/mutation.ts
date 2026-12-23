import { sql } from "drizzle-orm";
import { ZodError } from "zod";
import { db, type Transaction } from "@/server/db/client";
import { DomainError } from "./errors";
import { EVENTS_CHANNEL, eventKey, type TrackerEvent } from "./events";

export type MutationContext = {
  tx: Transaction;
  emit: (event: TrackerEvent) => void;
};

/**
 * Runs a write in one transaction and notifies listeners on commit.
 * Every domain write goes through here.
 */
export async function mutation<T>(
  fn: (ctx: MutationContext) => Promise<T>,
): Promise<T> {
  return db().transaction(async (tx) => {
    const events = new Map<string, TrackerEvent>();
    const result = await fn({
      tx,
      emit: (event) => events.set(eventKey(event), event),
    });
    for (const event of events.values()) {
      await tx.execute(
        sql`select pg_notify(${EVENTS_CHANNEL}, ${JSON.stringify(event)})`,
      );
    }
    return result;
  });
}

/** Any fixed number that no other advisory lock uses (see scripts/migrate.ts). */
const LINKS_LOCK_ID = 727_431_002;

/**
 * Lets one transaction at a time add links between tickets or branches
 * (relations, parents, stacks), until it ends. Checks such as "no circular
 * stack" read rows that another call may be about to change, so the next call
 * has to wait and check after this one commits.
 *
 * Take it before any row lock: a call that already held a row could deadlock
 * with the one it waits for. It relies on READ COMMITTED, the default, where
 * each query sees what was committed before it.
 */
export async function lockLinks(tx: Transaction) {
  await tx.execute(sql`select pg_advisory_xact_lock(${LINKS_LOCK_ID})`);
}

/** Parses input with a zod schema, turning failures into DomainErrors. */
export function parseInput<T>(
  schema: { parse: (value: unknown) => T },
  input: unknown,
): T {
  try {
    return schema.parse(input);
  } catch (error) {
    if (error instanceof ZodError) {
      const problems = error.issues
        .map((issue) =>
          issue.path.length > 0
            ? `${issue.path.join(".")}: ${issue.message}`
            : issue.message,
        )
        .join("; ");
      throw new DomainError("invalid", `Invalid input: ${problems}.`);
    }
    throw error;
  }
}
