import "server-only";
import { z } from "zod";
import {
  ACTOR_KINDS,
  COMMENT_KINDS,
  HOLD_KINDS,
  ITEM_PRIORITIES,
  PROJECT_ORDERINGS,
  ITEM_STATUSES,
  ITEM_TYPES,
  RELATION_KINDS,
  WORK_STATES,
} from "@/lib/enums";
import { stageLabel } from "@/server/domain/pipeline";
import type { AllowedMove } from "@/server/domain/pipeline";
import {
  itemUrl,
  type ClaimInfo,
  type CommentView,
  type HoldInfo,
  type InboxItem,
  type InboxProject,
  type ItemDetail,
  type ItemSummary,
  type LinkView,
  type ProjectSummary,
  type QuestionView,
  type RelationView,
  type TimelineEntry,
  type WorkChip,
  type StackLink,
  type WorkRecordView,
} from "@/server/domain/queries";
import { finishNote } from "@/server/domain/umbrella";
import type { StackNode } from "@/server/domain/work";
import { formatSize, type AttachmentView } from "@/server/domain/attachments";
import type { UploadGrant } from "@/server/domain/attachment-uploads";
import { ATTACHMENT_CONTENT_TYPES } from "@/lib/attachment-types";

/**
 * What MCP tools return: typed structured content (the output schemas
 * below, dates as ISO strings) and a short markdown rendering of the same
 * data for the model to read.
 *
 * The generated JSON Schemas forbid additional properties, and MCP clients
 * reject a whole result that has one. So every `to*Out` mapper below copies
 * exactly the fields its schema declares, never a spread of a domain
 * object: domain types gain fields (ids, `*Kind`, timestamps) that must not
 * leak into structured content (TT-5). tools.ts also strips anything
 * undeclared before sending, as a backstop.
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
    sessionUrl: z
      .string()
      .nullable()
      .describe("The agent's Claude session, if it gave its address"),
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
  rank: z
    .number()
    .nullable()
    .describe(
      "Its place in its stage, from 1, when the project orders tickets by rank; the priority then has no effect",
    ),
  status,
  url: z.string(),
  hold: holdOut,
  claim: claimOut,
  owner: z
    .boolean()
    .describe("The owner's to do by hand: agents don't work on it"),
  waitingFor: z
    .string()
    .nullable()
    .describe(
      "What it waits for that isn't a ticket. It holds back only the owner's tickets",
    ),
  readyOn: z
    .string()
    .nullable()
    .describe("The day the owner can do it from, like 2026-12-30"),
  ready: z
    .boolean()
    .nullable()
    .describe(
      "Whether the owner can do it now: no unfinished blocker, no waitingFor, and readyOn has come. null when it is an agent's, live, held or in an archived project",
    ),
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
  options: z
    .array(z.string())
    .describe("Answers the owner can pick from; empty for a plain question"),
  recommended: z
    .number()
    .nullable()
    .describe("The asker's pick among options, counted from 1"),
  askedBy: z.string(),
  askedAt: iso,
  state: z.enum(["open", "answered", "withdrawn"]),
  answer: z.string().nullable().describe("The answer text, once answered"),
  answeredBy: z.string().nullable(),
  answeredAt: iso.nullable(),
  withdrawnReason: z.string().nullable(),
  withdrawnBy: z.string().nullable(),
  withdrawnAt: iso.nullable(),
});

export const inboxItemOut = itemOut.extend({
  questions: z
    .array(
      questionOut.pick({
        number: true,
        body: true,
        options: true,
        recommended: true,
        askedBy: true,
        askedAt: true,
      }),
    )
    .describe("Open questions, for answer_question"),
  review: z.boolean().describe("In in_review, waiting for the owner's review"),
  merged: z
    .boolean()
    .describe("Merged already: what's left is the deploy, not a review"),
  waitingSince: iso,
});

const stackLinkOut = z.object({
  ref: z.string(),
  itemKeys: z.array(z.string()).describe("Every ticket that branch is on"),
  state: z.enum(WORK_STATES),
});

const workRecordOut = workChipOut.extend({
  prTitle: z.string().nullable(),
  alsoOn: z
    .array(z.string())
    .describe("The other tickets this branch is recorded on"),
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

const relationOut = z.object({
  kind: z.enum(RELATION_KINDS),
  direction: z.enum(["outgoing", "incoming"]),
  item: itemRefOut.extend({ holdKind: z.enum(HOLD_KINDS).nullable() }),
});

export const linkOut = z.object({
  url: z.string(),
  title: z.string().nullable(),
  addedBy: z.string(),
  addedAt: iso,
});

/** An item after a change: its summary, revision and where it can go next. */
export const itemStateOut = itemOut.extend({
  revision: z.number(),
  allowedMoves: z.array(allowedMoveOut),
});

const itemAttachmentOut = z.object({
  id: z.string().describe("Pass to get_attachment to see it"),
  commentId: z
    .string()
    .nullable()
    .describe("The discussion comment it is attached to, if any"),
  filename: z.string(),
  contentType: z.enum(ATTACHMENT_CONTENT_TYPES),
  kind: z.enum(["image", "video"]),
  size: z.number().describe("Bytes"),
  uploadedBy: z.string(),
  createdAt: iso,
});

export const itemDetailOut = itemStateOut.extend({
  description: z.string(),
  createdBy: z.string(),
  parent: itemRefOut.nullable(),
  children: z.array(itemOut),
  relations: z.array(relationOut),
  links: z.array(linkOut).describe("External links (Linear, GitHub, docs)"),
  blockedBy: z.array(itemRefOut),
  questions: z.array(questionOut),
  workRecords: z.array(workRecordOut),
  latestProgress: commentOut.nullable(),
  progressCount: z.number(),
  recentDiscussion: z.array(commentOut),
  attachments: z
    .array(itemAttachmentOut)
    .describe(
      "Every image and video on the item or its comments, oldest first",
    ),
});

export const projectOut = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  repos: z.array(z.string()),
  ordering: z.enum(PROJECT_ORDERINGS),
  website: z.string().nullable(),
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
  actorKind: z.enum(ACTOR_KINDS).optional(),
  via: z
    .string()
    .nullable()
    .optional()
    .describe("The connection the agent acted through"),
  data: z.record(z.string(), z.unknown()).optional(),
});

export const stackOut = z.object({
  focus: z.string(),
  nodes: z.array(
    z.object({
      ref: z.string(),
      repo: z.string(),
      branch: z.string(),
      prNumber: z.number().nullable(),
      prUrl: z.string().nullable(),
      prTitle: z.string().nullable(),
      state: z.enum(WORK_STATES),
      stackedOn: z.string().nullable(),
      depth: z.number(),
      items: z.array(itemRefOut).describe("Every ticket the branch is on"),
    }),
  ),
});

export const attachmentOut = z.object({
  id: z.string(),
  key: z.string(),
  commentId: z.string().nullable(),
  filename: z.string(),
  contentType: z.enum(ATTACHMENT_CONTENT_TYPES),
  kind: z.enum(["image", "video"]),
  size: z.number().describe("Bytes"),
  url: z
    .string()
    .describe("Path the owner's browser opens; agents can't fetch it"),
  markdown: z
    .string()
    .describe("Paste into a comment, progress update or description"),
});

export const attachmentReadOut = attachmentOut.extend({
  shown: z.boolean().describe("Whether the image is in this result's content"),
  note: z
    .string()
    .nullable()
    .describe("Why it isn't shown (videos, images over the inline limit)"),
});

export const uploadOut = z.object({
  method: z.literal("PUT"),
  url: z.string().describe("Where to PUT each chunk, with ?offset="),
  header: z
    .object({ name: z.string(), value: z.string() })
    .describe("The upload token, as a header on every chunk"),
  urlWithToken: z
    .string()
    .describe("Fallback for clients that can't set headers"),
  chunkSize: z.number().describe("Largest chunk, in bytes"),
  contentType: z.enum(ATTACHMENT_CONTENT_TYPES),
  size: z.number().describe("Send exactly this many bytes in total"),
  expiresAt: iso,
  key: z.string(),
  commentId: z.string().nullable(),
  filename: z.string(),
});

/** Dates to ISO strings, as JSON would carry them. */
export function plain(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

function toHoldOut(hold: HoldInfo | null) {
  return (
    hold && { kind: hold.kind, reason: hold.reason, at: hold.at, by: hold.by }
  );
}

function toClaimOut(claim: ClaimInfo | null) {
  return (
    claim && {
      agent: claim.agent,
      at: claim.at,
      connectionName: claim.connectionName,
      lastActiveAt: claim.lastActiveAt,
      stale: claim.stale,
      sessionUrl: claim.sessionUrl,
    }
  );
}

function toWorkChipOut(work: WorkChip) {
  return {
    ref: work.ref,
    repo: work.repo,
    branch: work.branch,
    prNumber: work.prNumber,
    prUrl: work.prUrl,
    state: work.state,
  };
}

export function toCommentOut(comment: CommentView) {
  return {
    id: comment.id,
    kind: comment.kind,
    body: comment.body,
    author: comment.author,
    authorKind: comment.authorKind,
    workRef: comment.workRef,
    createdAt: comment.createdAt,
    editedAt: comment.editedAt,
  };
}

function toQuestionOut(question: QuestionView) {
  return {
    number: question.number,
    body: question.body,
    options: [...question.options],
    recommended: question.recommended,
    askedBy: question.askedBy,
    askedAt: question.askedAt,
    state: question.state,
    answer: question.answer,
    answeredBy: question.answeredBy,
    answeredAt: question.answeredAt,
    withdrawnReason: question.withdrawnReason,
    withdrawnBy: question.withdrawnBy,
    withdrawnAt: question.withdrawnAt,
  };
}

export function toInboxItemOut(item: InboxItem) {
  return {
    ...toItemOut(item),
    questions: item.questions.map((question) => ({
      ...question,
      options: [...question.options],
    })),
    review: item.review,
    merged: item.merged,
    waitingSince: item.waitingSince,
  };
}

export function inboxMarkdown(groups: InboxProject[]): string {
  if (groups.length === 0) return "Nothing is waiting on the owner.";
  return groups
    .map((group) =>
      [
        `## ${group.name} (${group.key})`,
        ...group.items.flatMap((item) => [
          itemLine(item) + (item.merged ? " · waiting for a deploy" : ""),
          ...item.questions.flatMap((q) => questionLines(q, "  ")),
        ]),
      ].join("\n"),
    )
    .join("\n\n");
}

function toStackLinkOut(link: StackLink) {
  return { ref: link.ref, itemKeys: link.itemKeys, state: link.state };
}

function toWorkRecordOut(record: WorkRecordView) {
  return {
    ...toWorkChipOut(record),
    prTitle: record.prTitle,
    alsoOn: record.alsoOn,
    stackedOn: record.stackedOn && toStackLinkOut(record.stackedOn),
    stackedBy: record.stackedBy.map(toStackLinkOut),
    latestProgress:
      record.latestProgress && toCommentOut(record.latestProgress),
    updatedAt: record.updatedAt,
  };
}

function toItemRefOut(item: {
  key: string;
  title: string;
  status: ItemSummary["status"];
}) {
  return { key: item.key, title: item.title, status: item.status };
}

function toRelationOut(relation: RelationView) {
  return {
    kind: relation.kind,
    direction: relation.direction,
    item: { ...toItemRefOut(relation.item), holdKind: relation.item.holdKind },
  };
}

export function toLinkOut(link: LinkView) {
  return {
    url: link.url,
    title: link.title,
    addedBy: link.addedBy,
    addedAt: link.addedAt,
  };
}

function toAllowedMoveOut(move: AllowedMove) {
  return {
    status: move.status,
    label: move.label,
    ok: move.ok,
    ...(move.reason === undefined ? {} : { reason: move.reason }),
  };
}

export function toItemOut(item: ItemSummary) {
  return {
    key: item.key,
    projectKey: item.projectKey,
    title: item.title,
    type: item.type,
    priority: item.priority,
    rank: item.rank,
    status: item.status,
    url: itemUrl(item.key),
    hold: toHoldOut(item.hold),
    claim: toClaimOut(item.claim),
    owner: item.owner !== null,
    waitingFor: item.waitingFor,
    readyOn: item.readyOn,
    ready: item.ready,
    labels: item.labels.map((label) => label.name),
    openQuestions: item.openQuestions,
    parentKey: item.parentKey,
    subItems: { total: item.subItems.total, live: item.subItems.live },
    work: item.work.map(toWorkChipOut),
    updatedAt: item.updatedAt,
  };
}

export function toItemStateOut(item: ItemDetail) {
  return {
    ...toItemOut(item),
    revision: item.revision,
    allowedMoves: item.allowedMoves.map(toAllowedMoveOut),
  };
}

function toItemAttachmentOut(attachment: AttachmentView) {
  return {
    id: attachment.id,
    commentId: attachment.commentId,
    filename: attachment.filename,
    contentType: attachment.contentType,
    kind: attachment.kind,
    size: attachment.size,
    uploadedBy: attachment.uploadedBy.name,
    createdAt: attachment.createdAt,
  };
}

export function toItemDetailOut(
  item: ItemDetail,
  discussion: CommentView[],
  attachments: AttachmentView[],
) {
  return {
    ...toItemStateOut(item),
    description: item.description,
    createdBy: item.createdBy,
    parent: item.parent && toItemRefOut(item.parent),
    children: item.children.map(toItemOut),
    relations: item.relations.map(toRelationOut),
    links: item.links.map(toLinkOut),
    blockedBy: item.blockedBy.map(toItemRefOut),
    questions: item.questions.map(toQuestionOut),
    workRecords: item.workRecords.map(toWorkRecordOut),
    latestProgress: item.latestProgress && toCommentOut(item.latestProgress),
    progressCount: item.progressCount,
    recentDiscussion: discussion.map(toCommentOut),
    attachments: attachments.map(toItemAttachmentOut),
  };
}

export function toProjectOut(project: ProjectSummary) {
  return {
    key: project.key,
    name: project.name,
    description: project.description,
    repos: [...project.repos],
    ordering: project.ordering,
    website: project.website,
    archived: project.archived,
    counts: { ...project.counts },
    held: project.held,
    openQuestions: project.openQuestions,
  };
}

export function toTimelineOut(entry: TimelineEntry) {
  return entry.type === "comment"
    ? { type: entry.type, at: entry.at, comment: toCommentOut(entry.comment) }
    : {
        type: entry.type,
        at: entry.at,
        kind: entry.kind,
        actor: entry.actor,
        actorKind: entry.actorKind,
        via: entry.via,
        data: entry.data,
      };
}

export function toStackOut(stack: { focus: string; nodes: StackNode[] }) {
  return {
    focus: stack.focus,
    nodes: stack.nodes.map((node) => ({
      ref: node.ref,
      repo: node.repo,
      branch: node.branch,
      prNumber: node.prNumber,
      prUrl: node.prUrl,
      prTitle: node.prTitle,
      state: node.state,
      stackedOn: node.stackedOn,
      depth: node.depth,
      items: node.items.map(toItemRefOut),
    })),
  };
}

/* --------------------------------------------------------------- markdown */

function when(date: Date | string | null): string {
  if (!date) return "";
  return new Date(date).toISOString().replace(/\.\d+Z$/, "Z");
}

/** An open question and its options, indented to nest under a list item. */
function questionLines(q: InboxItem["questions"][number], indent = "") {
  return [
    `${indent}- **Q${String(q.number)}** (asked by ${q.askedBy}): ${q.body}`,
    ...q.options.map((option, index) => {
      const pick = q.recommended === index + 1 ? " (recommended)" : "";
      return `${indent}  ${String(index + 1)}. ${option}${pick}`;
    }),
  ];
}

function claimText(claim: ItemSummary["claim"]): string | null {
  if (!claim) return null;
  return `claimed by ${claim.agent}${claim.stale ? " (stale)" : ""}`;
}

function holdText(hold: ItemSummary["hold"]): string | null {
  return hold ? `${hold.kind}: ${hold.reason}` : null;
}

/** What decides its place in the project; null when nothing does. */
function orderText(item: ItemSummary): string | null {
  if (item.ordering === "rank")
    return item.rank === null ? null : `rank ${String(item.rank)}`;
  return item.priority === "none" ? null : item.priority;
}

function waitText(item: ItemSummary): string | null {
  return item.waitingFor === null ? null : `waits for ${item.waitingFor}`;
}

/** Whether the owner can do it now, or what it waits for besides tickets. */
function readyText(item: ItemSummary): string {
  if (item.ready === null) return "";
  if (item.ready) return ", ready now";
  const reasons = [
    waitText(item),
    item.readyOn === null ? null : `not before ${item.readyOn}`,
  ].filter(Boolean);
  return `, later${reasons.length > 0 ? ` (${reasons.join("; ")})` : ""}`;
}

/** One line per item, for lists. */
export function itemLine(item: ItemSummary): string {
  const facts = [
    stageLabel(item.status),
    orderText(item),
    item.type,
    item.owner === null
      ? waitText(item)
      : `${item.owner}'s to do${readyText(item)}`,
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
  if (item.owner !== null)
    lines.push(
      `${item.owner}'s to do by hand${readyText(item)}; agents leave it alone.`,
    );
  else if (item.waitingFor !== null)
    lines.push(`Waits for: ${item.waitingFor}`);
  if (item.openQuestions > 0)
    lines.push(`Open questions: ${String(item.openQuestions)}`);
  lines.push("Allowed moves:", movesText(item));
  return lines.join("\n");
}

/** The whole ticket as markdown (get_item, tracker://items/{key}). */
export function itemMarkdown(
  item: ItemDetail,
  discussion: CommentView[],
  attachments: AttachmentView[],
): string {
  const out: string[] = [
    `# ${item.key}: ${item.title}`,
    "",
    item.url,
    "",
    `- Stage: ${item.status} (${stageLabel(item.status)})`,
    `- Type: ${item.type} · ${item.ordering === "rank" ? `Rank: ${item.rank === null ? "none while held" : `${String(item.rank)} in ${stageLabel(item.status)}`}` : `Priority: ${item.priority}`}`,
    `- Labels: ${item.labels.map((label) => label.name).join(", ") || "none"}`,
    `- Claim: ${claimText(item.claim) ?? "unclaimed"}`,
    ...(item.owner === null
      ? item.waitingFor === null
        ? []
        : [`- Waits for: ${item.waitingFor}`]
      : [
          `- **${item.owner}'s to do by hand**${readyText(item)}; agents leave it alone`,
        ]),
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
      out.push(...questionLines(q));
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
    const note = finishNote(item);
    if (note) out.push("", note);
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
      const note =
        r.kind === "blocks" &&
        r.direction === "incoming" &&
        r.done &&
        r.item.status !== "live" &&
        r.item.holdKind !== "canceled"
          ? ": merged, not yet live (doesn't block)"
          : "";
      out.push(
        `- ${verb} ${r.item.key} ${r.item.title} (${r.item.status})${note}`,
      );
    }
    if (item.blockedBy.length > 0) {
      out.push(
        `- Unfinished blockers: ${item.blockedBy.map((b) => b.key).join(", ")}`,
      );
    }
  }

  if (item.links.length > 0) {
    out.push("", "## Links");
    for (const link of item.links) {
      out.push(
        link.title
          ? `- [${link.title.replace(/[[\]\\]/g, "\\$&")}](<${link.url}>)`
          : `- <${link.url}>`,
      );
    }
  }

  if (item.workRecords.length > 0) {
    out.push("", "## Work");
    for (const w of item.workRecords) {
      const pr = w.prNumber ? ` PR #${String(w.prNumber)}` : "";
      const shared =
        w.alsoOn.length > 0 ? `, also on ${w.alsoOn.join(", ")}` : "";
      const base = w.stackedOn
        ? ` ← stacked on ${w.stackedOn.ref} ${w.stackedOn.state} (${w.stackedOn.itemKeys.join(", ")})`
        : "";
      const above =
        w.stackedBy.length > 0
          ? `; stacked on it: ${w.stackedBy.map((s) => `${s.ref} (${s.itemKeys.join(", ")})`).join(", ")}`
          : "";
      out.push(
        `- ${w.repo} \`${w.branch}\`${pr} ${w.state}${shared}${base}${above}`,
      );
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

  if (attachments.length > 0) {
    out.push(
      "",
      "## Attachments",
      "",
      "See one with get_attachment and its id.",
    );
    for (const a of attachments) {
      out.push(
        `- \`${a.id}\` ${a.filename} (${a.contentType}, ${formatSize(a.size)})${a.commentId ? ` on comment ${a.commentId}` : ""}, by ${a.uploadedBy.name}`,
      );
    }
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
    project.ordering === "rank" ? "ordered by rank" : null,
    project.repos.length > 0 ? `repos: ${project.repos.join(", ")}` : null,
    project.website === null ? null : `website: ${project.website}`,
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
        : `- ${when(entry.at)} ${entry.actor}${entry.via ? ` via ${entry.via}` : ""} ${entry.kind} ${JSON.stringify(entry.data)}`,
    )
    .join("\n");
}

/**
 * How to embed an attachment: an image renders inline, and a video link
 * renders as an inline player in the web app.
 */
export function attachmentMarkdown(
  attachment: Pick<AttachmentView, "filename" | "kind" | "url">,
): string {
  const label = attachment.filename.replace(/[[\]\\]/g, "");
  return attachment.kind === "image"
    ? `![${label}](${attachment.url})`
    : `[${label}](${attachment.url})`;
}

export function toAttachmentOut(
  attachment: AttachmentView & { key: string | null },
) {
  // Only the owner's create dialog uploads without an item.
  if (attachment.key === null) throw new Error("the attachment has no item");
  return {
    id: attachment.id,
    key: attachment.key,
    commentId: attachment.commentId,
    filename: attachment.filename,
    contentType: attachment.contentType,
    kind: attachment.kind,
    size: attachment.size,
    url: attachment.url,
    markdown: attachmentMarkdown(attachment),
  };
}

export function toUploadOut(
  grant: UploadGrant,
  endpoint: string,
  header: string,
  param: string,
) {
  const withToken = new URL(endpoint);
  withToken.searchParams.set(param, grant.token);
  return {
    method: "PUT" as const,
    url: endpoint,
    header: { name: header, value: grant.token },
    urlWithToken: withToken.toString(),
    chunkSize: grant.chunkSize,
    contentType: grant.contentType,
    size: grant.size,
    expiresAt: grant.expiresAt,
    key: grant.key,
    commentId: grant.commentId,
    filename: grant.filename,
  };
}
