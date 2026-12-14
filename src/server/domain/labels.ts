import { eq, sql } from "drizzle-orm";
import { labels } from "@/server/db/schema";
import { DomainError, notFound } from "./errors";
import { createLabelInput, labelNameSchema, updateLabelInput } from "./inputs";
import { mutation, parseInput } from "./mutation";

export type LabelRow = typeof labels.$inferSelect;

const byName = (name: string) =>
  eq(sql`lower(${labels.name})`, name.toLowerCase());

export async function createLabel(raw: unknown): Promise<LabelRow> {
  const input = parseInput(createLabelInput, raw);
  return mutation(async (ctx) => {
    const [created] = await ctx.tx
      .insert(labels)
      .values({ name: input.name, color: input.color ?? "gray" })
      .onConflictDoNothing()
      .returning();
    if (!created) {
      throw new DomainError(
        "conflict",
        `Label "${input.name}" already exists.`,
      );
    }
    ctx.emit({ type: "labels" });
    return created;
  });
}

export async function updateLabel(raw: unknown): Promise<LabelRow> {
  const input = parseInput(updateLabelInput, raw);
  return mutation(async (ctx) => {
    try {
      const [updated] = await ctx.tx
        .update(labels)
        .set({
          ...(input.newName !== undefined ? { name: input.newName } : {}),
          ...(input.color !== undefined ? { color: input.color } : {}),
        })
        .where(byName(input.name))
        .returning();
      if (!updated) throw notFound(`Label "${input.name}"`);
      ctx.emit({ type: "labels" });
      return updated;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DomainError(
          "conflict",
          `Label "${input.newName ?? ""}" already exists.`,
        );
      }
      throw error;
    }
  });
}

export async function deleteLabel(rawName: unknown): Promise<{ name: string }> {
  const name = parseInput(labelNameSchema, rawName);
  return mutation(async (ctx) => {
    const [deleted] = await ctx.tx
      .delete(labels)
      .where(byName(name))
      .returning();
    if (!deleted) throw notFound(`Label "${name}"`);
    ctx.emit({ type: "labels" });
    return { name: deleted.name };
  });
}

function isUniqueViolation(error: unknown): boolean {
  const cause =
    error instanceof Error && "cause" in error ? error.cause : error;
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    cause.code === "23505"
  );
}
