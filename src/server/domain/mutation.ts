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
