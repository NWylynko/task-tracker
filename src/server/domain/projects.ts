import { asc, eq } from "drizzle-orm";
import { items, projects } from "@/server/db/schema";
import { DomainError, notFound } from "./errors";
import { createProjectInput, updateProjectInput } from "./inputs";
import { mutation, parseInput } from "./mutation";
import { rankUnranked } from "./ranking";

export type ProjectRow = typeof projects.$inferSelect;

export async function createProject(raw: unknown): Promise<ProjectRow> {
  const input = parseInput(createProjectInput, raw);
  return mutation(async (ctx) => {
    const [created] = await ctx.tx
      .insert(projects)
      .values({
        key: input.key,
        name: input.name,
        description: input.description ?? "",
        repos: input.repos ?? [],
        ...(input.ordering ? { ordering: input.ordering } : {}),
        website: input.website ?? null,
      })
      .onConflictDoNothing()
      .returning();
    if (!created) {
      throw new DomainError(
        "conflict",
        `A project with key ${input.key} already exists.`,
        {
          hint: "Project keys are unique; pick another.",
        },
      );
    }
    ctx.emit({ type: "project", projectKey: created.key });
    return created;
  });
}

export async function updateProject(raw: unknown): Promise<ProjectRow> {
  const input = parseInput(updateProjectInput, raw);
  return mutation(async (ctx) => {
    // Locked before the project, as everywhere else (see ranking.ts).
    if (input.ordering === "rank") {
      await ctx.tx
        .select({ id: items.id })
        .from(items)
        .innerJoin(projects, eq(items.projectId, projects.id))
        .where(eq(projects.key, input.key))
        .orderBy(asc(items.id))
        .for("update", { of: items });
    }
    const [updated] = await ctx.tx
      .update(projects)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined
          ? { description: input.description }
          : {}),
        ...(input.repos !== undefined ? { repos: input.repos } : {}),
        ...(input.ordering !== undefined ? { ordering: input.ordering } : {}),
        ...(input.website !== undefined ? { website: input.website } : {}),
        ...(input.archived !== undefined
          ? { archivedAt: input.archived ? new Date() : null }
          : {}),
      })
      .where(eq(projects.key, input.key))
      .returning();
    if (!updated) throw notFound(`Project ${input.key}`);
    if (input.ordering === "rank") await rankUnranked(ctx.tx, updated.id);
    ctx.emit({ type: "project", projectKey: updated.key });
    return updated;
  });
}
