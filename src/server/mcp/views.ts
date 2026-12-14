import "server-only";
import { z } from "zod";
import {
  ACTOR_KINDS,
  COMMENT_KINDS,
  HOLD_KINDS,
  ITEM_PRIORITIES,
  ITEM_STATUSES,
  ITEM_TYPES,
  RELATION_KINDS,
  WORK_STATES,
} from "@/lib/enums";
import { stageLabel } from "@/server/domain/pipeline";
import {
  itemUrl,
  type CommentView,
  type ItemDetail,
  type ItemSummary,
  type ProjectSummary,
  type TimelineEntry,
} from "@/server/domain/queries";

/**
 * What MCP tools return: typed structured content (the output schemas
 * below, dates as ISO strings) and a short markdown rendering of the same
 * data for the model to read.
 */

const iso = z.string().describe("ISO 8601 timestamp");
const status = z.enum(ITEM_STATUSES);

const holdOut = z
  .object({
    kind: z.enum(HOLD_KINDS),
    reason: z.string(),
    at: iso.nullable(),
    by: z.string().nullable(),
  })
  .nullable();

const claimOut = z
  .object({
    agent: z.string(),
    at: iso,
    connectionName: z.string().nullable(),
    lastActiveAt: iso,
    stale: z.boolean().describe("No activity from the agent for a while"),
  })
  .nullable();

const workChipOut = z.object({
  ref: z.string(),
  repo: z.string(),
  branch: z.string(),
  prNumber: z.number().nullable(),
  prUrl: z.string().nullable(),
  state: z.enum(WORK_STATES),
});

export const itemOut = z.object({
  key: z.string(),
  projectKey: z.string(),
  title: z.string(),
  type: z.enum(ITEM_TYPES),
  priority: z.enum(ITEM_PRIORITIES),
  status,
  url: z.string(),
  hold: holdOut,
  claim: claimOut,
  labels: z.array(z.string()),
  openQuestions: z.number(),
  parentKey: z.string().nullable(),
  subItems: z.object({ total: z.number(), live: z.number() }),
  work: z.array(workChipOut),
  updatedAt: iso,
});

export const commentOut = z.object({
  id: z.string(),
  kind: z.enum(COMMENT_KINDS),
  body: z.string(),
  author: z.string(),
  authorKind: z.enum(ACTOR_KINDS),
  workRef: z.string().nullable(),
  createdAt: iso,
  editedAt: iso.nullable(),
});

const questionOut = z.object({
  number: z.number(),
  body: z.string(),
  askedBy: z.string(),
  askedAt: iso,
  state: z.enum(["open", "answered", "withdrawn"]),
  answer: z.string().nullable(),
  answeredBy: z.string().nullable(),
  withdrawnReason: z.string().nullable(),
});

const stackLinkOut = z.object({
  ref: z.string(),
  itemKey: z.string(),
  state: z.enum(WORK_STATES),
});

const workRecordOut = workChipOut.extend({
  prTitle: z.string().nullable(),
  stackedOn: stackLinkOut.nullable(),
  stackedBy: z.array(stackLinkOut),
  latestProgress: commentOut.nullable(),
  updatedAt: iso,
});

export const allowedMoveOut = z.object({
  status,
  label: z.string(),
  ok: z.boolean(),
  reason: z.string().optional(),
});

const itemRefOut = z.object({
  key: z.string(),
  title: z.string(),
  status,
});

/** An item after a change: its summary, revision and where it can go next. */
export const itemStateOut = itemOut.extend({
  revision: z.number(),
  allowedMoves: z.array(allowedMoveOut),
});

export const itemDetailOut = itemStateOut.extend({
  description: z.string(),
  createdBy: z.string(),
  parent: itemRefOut.nullable(),
  children: z.array(itemOut),
  relations: z.array(
    z.object({
      kind: z.enum(RELATION_KINDS),
      direction: z.enum(["outgoing", "incoming"]),
      item: itemRefOut.extend({ holdKind: z.enum(HOLD_KINDS).nullable() }),
    }),
  ),
  blockedBy: z.array(itemRefOut),
  questions: z.array(questionOut),
  workRecords: z.array(workRecordOut),
  latestProgress: commentOut.nullable(),
  progressCount: z.number(),
  recentDiscussion: z.array(commentOut),
});

export const projectOut = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  repos: z.array(z.string()),
  archived: z.boolean(),
  counts: z.record(z.string(), z.number()),
  held: z.number(),
  openQuestions: z.number(),
});

export const timelineEntryOut = z.object({
  type: z.enum(["comment", "activity"]),
  at: iso,
  comment: commentOut.optional(),
  kind: z.string().optional(),
  actor: z.string().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

/** Dates to ISO strings, as JSON would carry them. */
export function plain(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

export function toItemOut(item: ItemSummary) {
  return {
    key: item.key,
    projectKey: item.projectKey,
    title: item.title,
    type: item.type,
    priority: item.priority,
    status: item.status,
    url: itemUrl(item.key),
    hold: item.hold,
    claim: item.claim,
    labels: item.labels.map((label) => label.name),
    openQuestions: item.openQuestions,
    parentKey: item.parentKey,
    subItems: item.subItems,
    work: item.work,
    updatedAt: item.updatedAt,
  };
}

export function toItemStateOut(item: ItemDetail) {
  return {
    ...toItemOut(item),
    revision: item.revision,
    allowedMoves: item.allowedMoves,
  };
}

export function toItemDetailOut(item: ItemDetail, discussion: CommentView[]) {
  return {
    ...toItemStateOut(item),
    description: item.description,
    createdBy: item.createdBy,
    parent: item.parent,
    children: item.children.map(toItemOut),
    relations: item.relations,
    blockedBy: item.blockedBy,
    questions: item.questions,
    workRecords: item.workRecords,
    latestProgress: item.latestProgress,
    progressCount: item.progressCount,
    recentDiscussion: discussion,
  };
}

export function toTimelineOut(entry: TimelineEntry) {
  return entry.type === "comment"
    ? { type: entry.type, at: entry.at, comment: entry.comment }
    : {
        type: entry.type,
        at: entry.at,
        kind: entry.kind,
        actor: entry.actor,
        data: entry.data,
      };
}

/* --------------------------------------------------------------- markdown */

function when(date: Date | string | null): string {
  if (!date) return "";
  return new Date(date).toISOString().replace(/\.\d+Z$/, "Z");
}

function claimText(claim: ItemSummary["claim"]): string | null {
  if (!claim) return null;
  return `claimed by ${claim.agent}${claim.stale ? " (stale)" : ""}`;
}

function holdText(hold: ItemSummary["hold"]): string | null {
  return hold ? `${hold.kind}: ${hold.reason}` : null;
}

/** One line per item, for lists. */
export function itemLine(item: ItemSummary): string {
  const facts = [
    stageLabel(item.status),
    item.priority === "none" ? null : item.priority,
    item.type,
    claimText(item.claim),
    holdText(item.hold),
    item.openQuestions > 0
      ? `${String(item.openQuestions)} open question${item.openQuestions === 1 ? "" : "s"}`
      : null,
    item.labels.length > 0
      ? item.labels.map((label) => label.name).join(", ")
      : null,
    ...item.work.map((work) => `${work.ref} ${work.state}`),
  ].filter(Boolean);
  return `- **${item.key}** ${item.title} — ${facts.join(" · ")}`;
}

export function itemList(items: ItemSummary[], empty: string): string {
  return items.length === 0 ? empty : items.map(itemLine).join("\n");
}

function movesText(item: ItemDetail): string {
  return item.allowedMoves
    .map((move) =>
      move.ok
        ? `- ${move.status}: ok`
        : `- ${move.status}: blocked — ${move.reason ?? ""}`,
    )
    .join("\n");
}

function commentText(comment: CommentView): string {
  const where = comment.workRef ? ` on ${comment.workRef}` : "";
  return `**${comment.author}**${where}, ${when(comment.createdAt)}:\n${comment.body}`;
}

/** A short status block for an item after a change. */
export function itemStateMarkdown(item: ItemDetail): string {
  const lines = [
    `**${item.key}** ${item.title}`,
    item.url,
    `Stage: ${item.status}${item.hold ? ` (${holdText(item.hold) ?? ""})` : ""} · revision ${String(item.revision)}`,
  ];
  const claim = claimText(item.claim);
  if (claim) lines.push(`Claim: ${claim}`);
  if (item.openQuestions > 0)
    lines.push(`Open questions: ${String(item.openQuestions)}`);
  lines.push("Allowed moves:", movesText(item));
  return lines.join("\n");
}

/** The whole ticket as markdown (get_item, tracker://items/{key}). */
export function itemMarkdown(
  item: ItemDetail,
  discussion: CommentView[] = [],
): string {
  const out: string[] = [
    `# ${item.key}: ${item.title}`,
    "",
    item.url,
    "",
    `- Stage: ${item.status} (${stageLabel(item.status)})`,
    `- Type: ${item.type} · Priority: ${item.priority}`,
    `- Labels: ${item.labels.map((label) => label.name).join(", ") || "none"}`,
    `- Claim: ${claimText(item.claim) ?? "unclaimed"}`,
    `- Revision: ${String(item.revision)} · Created by ${item.createdBy}`,
  ];
  if (item.hold) {
    out.push(
      `- Hold: **${item.hold.kind}** — ${item.hold.reason}${item.hold.by ? ` (by ${item.hold.by})` : ""}`,
    );
  }
  if (item.parent) {
    out.push(
      `- Parent: ${item.parent.key} ${item.parent.title} (${item.parent.status})`,
    );
  }

  const open = item.questions.filter((q) => q.state === "open");
  if (open.length > 0) {
    out.push("", "## Open questions");
    for (const q of open) {
      out.push(`- **Q${String(q.number)}** (asked by ${q.askedBy}): ${q.body}`);
    }
  }

  out.push("", "## Description", "", item.description.trim() || "_None._");

  const settled = item.questions.filter((q) => q.state !== "open");
  if (settled.length > 0) {
    out.push("", "## Answered and withdrawn questions");
    for (const q of settled) {
      out.push(
        q.state === "answered"
          ? `- **Q${String(q.number)}** ${q.body}\n  → ${q.answer ?? ""} (${q.answeredBy ?? ""})`
          : `- **Q${String(q.number)}** ${q.body}\n  → withdrawn: ${q.withdrawnReason ?? ""}`,
      );
    }
  }

  if (item.children.length > 0) {
    out.push("", "## Sub-items", itemList(item.children, ""));
  }

  if (item.relations.length > 0 || item.blockedBy.length > 0) {
    out.push("", "## Relations");
    for (const r of item.relations) {
      const verb =
        r.kind === "related"
          ? "related to"
          : r.direction === "outgoing"
            ? r.kind === "blocks"
              ? "blocks"
              : "duplicates"
            : r.kind === "blocks"
              ? "blocked by"
              : "duplicated by";
      out.push(`- ${verb} ${r.item.key} ${r.item.title} (${r.item.status})`);
    }
    if (item.blockedBy.length > 0) {
      out.push(
        `- Unfinished blockers: ${item.blockedBy.map((b) => b.key).join(", ")}`,
      );
    }
  }

  if (item.workRecords.length > 0) {
    out.push("", "## Work");
    for (const w of item.workRecords) {
      const pr = w.prNumber ? ` PR #${String(w.prNumber)}` : "";
      const base = w.stackedOn
        ? ` ← stacked on ${w.stackedOn.ref} ${w.stackedOn.state} (${w.stackedOn.itemKey})`
        : "";
      const above =
        w.stackedBy.length > 0
          ? `; stacked on it: ${w.stackedBy.map((s) => `${s.ref} (${s.itemKey})`).join(", ")}`
          : "";
      out.push(`- ${w.repo} \`${w.branch}\`${pr} ${w.state}${base}${above}`);
    }
  }

  if (item.latestProgress) {
    out.push(
      "",
      `## Latest progress (${String(item.progressCount)} total)`,
      commentText(item.latestProgress),
    );
  }

  if (discussion.length > 0) {
    out.push("", "## Recent discussion");
    for (const comment of discussion) out.push("", commentText(comment));
  }

  out.push("", "## Allowed moves", movesText(item));
  return out.join("\n");
}

export function projectLine(project: ProjectSummary): string {
  const counts = ITEM_STATUSES.filter((s) => project.counts[s] > 0)
    .map((s) => `${s} ${String(project.counts[s])}`)
    .join(", ");
  const extra = [
    project.archived ? "archived" : null,
    project.repos.length > 0 ? `repos: ${project.repos.join(", ")}` : null,
    project.held > 0 ? `held ${String(project.held)}` : null,
    project.openQuestions > 0
      ? `open questions ${String(project.openQuestions)}`
      : null,
  ].filter(Boolean);
  return `- **${project.key}** ${project.name} — ${counts || "no items"}${extra.length ? ` · ${extra.join(" · ")}` : ""}`;
}

export function timelineMarkdown(entries: TimelineEntry[]): string {
  if (entries.length === 0) return "No history.";
  return entries
    .map((entry) =>
      entry.type === "comment"
        ? `- ${when(entry.at)} ${entry.comment.kind} by ${entry.comment.author}${entry.comment.workRef ? ` on ${entry.comment.workRef}` : ""}: ${entry.comment.body}`
        : `- ${when(entry.at)} ${entry.actor} ${entry.kind} ${JSON.stringify(entry.data)}`,
    )
    .join("\n");
}
