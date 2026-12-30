import "server-only";
import {
  DEFAULT_MAX_REQUEST_BODY_SIZE,
  type McpServer,
} from "@modelcontextprotocol/server";
import { formatBytes } from "@/lib/uploads";
import { z } from "zod";
import { LABEL_COLORS } from "@/lib/enums";
import { db } from "@/server/db/client";
import type { AgentActor } from "@/server/domain/actor";
import { mcpResourceUrl } from "@/server/auth/agents/auth";
import {
  createUpload,
  createUploadInput,
} from "@/server/domain/attachment-uploads";
import {
  createAttachment,
  formatSize,
  listAttachments,
  readAttachment,
} from "@/server/domain/attachments";
import { addComment, postProgress } from "@/server/domain/comments";
import { DomainError } from "@/server/domain/errors";
import {
  addCommentInput,
  addLinkInput,
  agentNameSchema,
  askQuestionsInput,
  answerQuestionInput,
  claimItemInput,
  createItemInput,
  holdItemInput,
  itemFiltersSchema,
  itemKeySchema,
  labelColorSchema,
  labelNameSchema,
  liftHoldInput,
  linkItemsInput,
  markdownSchema,
  moveItemInput,
  postProgressInput,
  projectKeySchema,
  recordWorkInput,
  removeWorkInput,
  releaseItemInput,
  removeLinkInput,
  repoSchema,
  orderingSchema,
  rankItemInput,
  triageItemInput,
  updateItemInput,
  websiteSchema,
  withdrawQuestionInput,
} from "@/server/domain/inputs";
import {
  claimItem,
  createItem,
  holdItem,
  liftHold,
  moveItem,
  releaseItem,
  triageItem,
  updateItem,
} from "@/server/domain/items";
import { createLabel, deleteLabel, updateLabel } from "@/server/domain/labels";
import { createProject, updateProject } from "@/server/domain/projects";
import {
  findWork,
  getItemDetail,
  getTimeline,
  listLabels,
  listProjects,
  inbox,
  myWork,
  searchItems,
  type CommentView,
} from "@/server/domain/queries";
import {
  answerQuestion,
  askQuestions,
  withdrawQuestion,
} from "@/server/domain/questions";
import { addLink, removeLink } from "@/server/domain/links";
import { stageLabel } from "@/server/domain/pipeline";
import { rankItem } from "@/server/domain/ranking";
import { linkItems, unlinkItems } from "@/server/domain/relations";
import { claimInsteadNote, finishNote } from "@/server/domain/umbrella";
import {
  getStack,
  getStackInput,
  recordWork,
  removeWork,
} from "@/server/domain/work";
import { logger } from "@/server/logger";
import { readGuide, SKILL_VERSION } from "./guide";
import { UPLOAD_PARAM } from "./upload";
import { uploadLoop } from "@/lib/upload-loop";
import {
  attachmentOut,
  attachmentReadOut,
  toAttachmentOut,
  toUploadOut,
  uploadOut,
  itemDetailOut,
  itemList,
  itemMarkdown,
  itemOut,
  itemStateMarkdown,
  itemStateOut,
  plain,
  projectLine,
  projectOut,
  stackOut,
  timelineEntryOut,
  timelineMarkdown,
  toItemDetailOut,
  inboxItemOut,
  inboxMarkdown,
  toInboxItemOut,
  toItemOut,
  toItemStateOut,
  toProjectOut,
  toStackOut,
  toTimelineOut,
} from "./views";

/** Decoded size attach_file accepts; larger files use create_upload. */
/**
 * The largest file attach_file takes: what fits as base64 in the MCP SDK's
 * request body limit (4 MiB) with room for the JSON-RPC envelope. About
 * 2.9 MB; larger files go through create_upload.
 */
const ENVELOPE_BYTES = 128 * 1024;
export const ATTACH_FILE_MAX_BYTES = Math.floor(
  ((DEFAULT_MAX_REQUEST_BODY_SIZE - ENVELOPE_BYTES) / 4) * 3,
);
const ATTACH_FILE_MAX = formatBytes(ATTACH_FILE_MAX_BYTES);

/**
 * The largest image get_attachment returns inline: 3.75 MiB, which is
 * 5 MiB once base64-encoded, the most a Claude model takes per image.
 * Larger images (and all videos) come back as details only.
 */
export const INLINE_IMAGE_MAX_BYTES = 3.75 * 1024 * 1024;

const EMBED_NOTE =
  " To show a screenshot or recording, attach it first (attach_file or create_upload) and paste the `markdown` it returns into the body.";

/**
 * Decodes attach_file's base64 (standard or URL-safe, padding optional, a
 * `data:` URL prefix and whitespace tolerated), refusing anything larger
 * than ATTACH_FILE_MAX_BYTES before decoding it.
 */
export function decodeAttachData(raw: string): Uint8Array {
  const data = raw.replace(/^data:[^,]*;base64,/, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(data)) {
    throw new DomainError("invalid", "`data` is not valid base64.", {
      hint: "Send the file's bytes base64-encoded, without line prefixes.",
    });
  }
  const unpadded = data.replace(/=+$/, "").length;
  const bytes = Math.floor((unpadded * 3) / 4);
  if (bytes > ATTACH_FILE_MAX_BYTES) {
    throw new DomainError(
      "invalid",
      `attach_file takes files up to ${ATTACH_FILE_MAX}; this one is ${formatBytes(bytes)}.`,
      {
        hint: "Use create_upload for larger files, then PUT the file to /mcp in chunks as it explains.",
      },
    );
  }
  return new Uint8Array(Buffer.from(data, "base64"));
}

/** The approved connection a request came through. */
export type Connection = { id: string; name: string };

export const TOOL_NAMES = [
  "get_guide",
  "list_projects",
  "find_work",
  "my_work",
  "waiting_on_owner",
  "search_items",
  "get_item",
  "get_history",
  "create_item",
  "triage_item",
  "update_item",
  "link_items",
  "unlink_items",
  "add_link",
  "remove_link",
  "ask_questions",
  "withdraw_question",
  "answer_question",
  "claim_item",
  "release_item",
  "move_item",
  "rank_item",
  "hold_item",
  "lift_hold",
  "record_work",
  "remove_work",
  "get_stack",
  "post_progress",
  "add_comment",
  "attach_file",
  "create_upload",
  "get_attachment",
  "manage_project",
  "manage_labels",
] as const;

type ToolName = (typeof TOOL_NAMES)[number];

const agentField = agentNameSchema
  .optional()
  .describe(
    "Your agent name, stable for this piece of work (e.g. 'fixer-2'). Defaults to your connection's name.",
  );

/** Adds the caller's `agent` name to a domain input schema. */
function withAgent<S extends z.ZodRawShape>(schema: z.ZodObject<S>) {
  return schema.extend({ agent: agentField });
}

const READ = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;
const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;
const UPSERT = { ...WRITE, idempotentHint: true } as const;

type Result = {
  text: string;
  data: unknown;
  /** An image to show the model, after the text. */
  image?: { data: string; mimeType: string };
};

/** A refusal or failure as an MCP tool error the agent can act on. */
function errorResult(name: string, error: unknown) {
  if (error instanceof DomainError) {
    return {
      isError: true,
      content: [
        { type: "text" as const, text: `${error.describe()} (${error.code})` },
      ],
    };
  }
  logger.error({ err: error, tool: name }, "MCP tool failed");
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: "The tracker hit an internal error. Try again; if it keeps failing, tell the owner.",
      },
    ],
  };
}

/**
 * Paths of object keys in `sent` that `kept` (the output schema's parse of
 * it) dropped: fields a mapper copied that the schema doesn't declare.
 */
export function droppedKeys(sent: unknown, kept: unknown, path = ""): string[] {
  if (Array.isArray(sent) && Array.isArray(kept)) {
    return sent.flatMap((value, i) =>
      droppedKeys(value, kept[i], `${path}/${String(i)}`),
    );
  }
  if (
    sent === null ||
    kept === null ||
    typeof sent !== "object" ||
    typeof kept !== "object"
  ) {
    return [];
  }
  const keptObject = kept as Record<string, unknown>;
  return Object.entries(sent as Record<string, unknown>).flatMap(
    ([key, value]) =>
      key in keptObject
        ? droppedKeys(value, keptObject[key], `${path}/${key}`)
        : [`${path}/${key}`],
  );
}

/**
 * The output schema as clients get it: unknown fields are allowed at every
 * level. A client checks answers against the schemas it loaded when it
 * connected, so a deploy that adds a field would otherwise break it (TT-97).
 * structuredOutput() is what keeps undeclared fields from being sent.
 */
function outputSchemaForClients(output: z.ZodObject) {
  const standard = output["~standard"];
  const toJsonSchema = standard.jsonSchema.output;
  const allowUnknownFields = (node: {
    jsonSchema: z.core.JSONSchema.BaseSchema;
  }) => {
    if (node.jsonSchema.additionalProperties === false) {
      delete node.jsonSchema.additionalProperties;
    }
  };
  return {
    "~standard": {
      ...standard,
      jsonSchema: {
        ...standard.jsonSchema,
        output: (options: Parameters<typeof toJsonSchema>[0]) =>
          toJsonSchema({
            ...options,
            libraryOptions: { override: allowUnknownFields },
          }),
      },
    },
  };
}

/**
 * Structured content exactly as the output schema declares it. Undeclared
 * fields are private or a mistake (TT-5), so they are stripped and logged in
 * production; anywhere else they throw, so tests catch a mapper that copies
 * too much.
 */
export function structuredOutput(
  name: string,
  schema: z.ZodObject,
  data: unknown,
): Record<string, unknown> {
  const sent = plain(data);
  const kept = schema.parse(sent);
  const dropped = droppedKeys(sent, kept);
  if (dropped.length > 0) {
    if (process.env.NODE_ENV !== "production") {
      throw new Error(
        `${name} output has fields its schema doesn't declare: ${dropped.join(", ")}`,
      );
    }
    logger.warn({ tool: name, dropped }, "MCP output had undeclared fields");
  }
  return kept;
}

/** What get_item, claim_item and the item resource show besides the item. */
export async function itemExtras(key: string) {
  const [discussion, attachments] = await Promise.all([
    discussionOf(key),
    listAttachments(db(), key),
  ]);
  return { discussion, attachments };
}

async function discussionOf(key: string): Promise<CommentView[]> {
  const { entries } = await getTimeline(db(), key, {
    include: ["comments"],
    limit: 10,
  });
  return entries.flatMap((entry) =>
    entry.type === "comment" ? [entry.comment] : [],
  );
}

export function registerTools(server: McpServer, connection: Connection) {
  const actorFor = (agent: string | undefined): AgentActor => ({
    kind: "agent",
    name: agent ?? connection.name,
    connectionId: connection.id,
    connectionName: connection.name,
  });

  function tool<I extends z.ZodObject>(
    name: ToolName,
    config: {
      title: string;
      description: string;
      input: I;
      output: z.ZodObject;
      annotations: Record<string, boolean>;
    },
    run: (args: z.output<I>) => Promise<Result>,
  ) {
    server.registerTool(
      name,
      {
        title: config.title,
        description: config.description,
        inputSchema: config.input,
        outputSchema: outputSchemaForClients(config.output),
        annotations: { title: config.title, ...config.annotations },
      },
      // The SDK has validated `args` against `input` already.
      (async (args: z.output<I>) => {
        try {
          const { text, data, image } = await run(args);
          return {
            content: [
              { type: "text" as const, text },
              ...(image ? [{ type: "image" as const, ...image }] : []),
            ],
            structuredContent: structuredOutput(name, config.output, data),
          };
        } catch (error) {
          return errorResult(name, error);
        }
      }) as never,
    );
  }

  /** The item after a change, for write tools' results. */
  async function stateAfter(key: string, actor: AgentActor) {
    const detail = await getItemDetail(db(), key, actor);
    return { detail, item: toItemStateOut(detail) };
  }

  /* ------------------------------------------------------------- orient */

  tool(
    "get_guide",
    {
      title: "Read the guide",
      description:
        "The full guide to working in this tracker (SKILL.md): the pipeline, questions, claiming, work records, stacks, progress updates and holds. Read it before working your first ticket.",
      input: z.object({}),
      output: z.object({ version: z.string(), markdown: z.string() }),
      annotations: READ,
    },
    () => {
      const markdown = readGuide();
      return Promise.resolve({
        text: markdown,
        data: { version: SKILL_VERSION, markdown },
      });
    },
  );

  tool(
    "list_projects",
    {
      title: "List projects",
      description:
        "Projects with their keys, repos, website and item counts per stage. Archived projects are left out unless includeArchived is true.",
      input: z.object({ includeArchived: z.boolean().optional() }),
      output: z.object({ projects: z.array(projectOut) }),
      annotations: READ,
    },
    async ({ includeArchived }) => {
      const projects = await listProjects(db(), {
        includeArchived: includeArchived ?? false,
      });
      return {
        text:
          projects.length === 0
            ? "No projects yet. The owner creates them (or use manage_project)."
            : projects.map(projectLine).join("\n"),
        data: { projects: projects.map(toProjectOut) },
      };
    },
  );

  tool(
    "find_work",
    {
      title: "Find work",
      description:
        "Tickets ready to pick up: in todo, unclaimed, not the owner's to do by hand, not held, no open questions, not blocked by an unfinished `blocks` relation and without sub-items (their work is in the sub-items, which are listed themselves). Highest priority first, then oldest; with project set to one that orders by rank, in exactly that order. Claim one with claim_item before starting.",
      input: z.object({
        project: projectKeySchema.optional(),
        limit: z.number().int().min(1).max(50).optional(),
      }),
      output: z.object({ items: z.array(itemOut) }),
      annotations: READ,
    },
    async ({ project, limit }) => {
      const items = await findWork(db(), {
        ...(project ? { project } : {}),
        limit: limit ?? 10,
      });
      return {
        text: itemList(items, "Nothing is ready to pick up right now."),
        data: { items: items.map(toItemOut) },
      };
    },
  );

  tool(
    "my_work",
    {
      title: "My work",
      description:
        "Everything claimed under your agent name, with work records and the latest progress update for each. Use it to resume after losing context.",
      input: z.object({ agent: agentField }),
      output: z.object({ agent: z.string(), items: z.array(itemDetailOut) }),
      annotations: READ,
    },
    async ({ agent }) => {
      const actor = actorFor(agent);
      const claimed = await myWork(db(), actor.name);
      const details = await Promise.all(
        claimed
          .slice(0, 20)
          .map((item) => getItemDetail(db(), item.key, actor)),
      );
      const attachments = await Promise.all(
        details.map((detail) => listAttachments(db(), detail.key)),
      );
      const text =
        details.length === 0
          ? `Nothing is claimed by ${actor.name}. Use find_work to pick something up.`
          : details
              .map((detail) =>
                [
                  itemStateMarkdown(detail),
                  ...detail.workRecords.map(
                    (w) =>
                      `Work: ${w.repo} \`${w.branch}\`${w.prNumber ? ` PR #${String(w.prNumber)}` : ""} ${w.state}${w.alsoOn.length > 0 ? `, also on ${w.alsoOn.join(", ")}` : ""}`,
                  ),
                  detail.latestProgress
                    ? `Latest progress: ${detail.latestProgress.body}`
                    : "No progress posted yet.",
                ].join("\n"),
              )
              .join("\n\n---\n\n");
      return {
        text,
        data: {
          agent: actor.name,
          items: details.map((detail, index) =>
            toItemDetailOut(detail, [], attachments[index] ?? []),
          ),
        },
      };
    },
  );

  tool(
    "waiting_on_owner",
    {
      title: "Waiting on the owner",
      description:
        "Everything that needs the owner's answer or review, across all projects in one call: tickets with open questions (with their options) and tickets in in_review. Newest first, grouped by project. Held tickets are left out. `merged: true` means only the deploy is left. The owner's own tickets are here only when they have an open question; list those the owner can do now with search_items and ready: true, and those that wait with ready: false.",
      input: z.object({ project: projectKeySchema.optional() }),
      output: z.object({
        total: z.number(),
        projects: z.array(
          z.object({
            key: z.string(),
            name: z.string(),
            items: z.array(inboxItemOut),
          }),
        ),
      }),
      annotations: READ,
    },
    async ({ project }) => {
      const groups = await inbox(db(), project ? { project } : {});
      return {
        text: inboxMarkdown(groups),
        data: {
          total: groups.reduce((sum, group) => sum + group.items.length, 0),
          projects: groups.map((group) => ({
            key: group.key,
            name: group.name,
            items: group.items.map(toInboxItemOut),
          })),
        },
      };
    },
  );

  tool(
    "search_items",
    {
      title: "Search items",
      description:
        'Full-text search (quotes, -exclude and OR work) plus filters. Held items are excluded unless `held` says otherwise. `readyToDeploy: true` lists merged tickets waiting for a deploy. `ready: true` lists what the owner can do by hand now, `ready: false` what the owner can do later. To check for news (a manager bot waking up), pass `updatedSince` with the newest `updatedAt` you have seen, and `held: "include"` so new holds show too: without a query, the newest change comes first. Page with `cursor` from the previous result.',
      input: itemFiltersSchema.extend({
        limit: z.number().int().min(1).max(100).optional(),
        cursor: z
          .string()
          .regex(/^\d+$/)
          .optional()
          .describe("nextCursor from the previous page"),
      }),
      output: z.object({
        items: z.array(itemOut),
        total: z.number(),
        nextCursor: z.string().nullable(),
      }),
      annotations: READ,
    },
    async ({ limit, cursor, ...filters }) => {
      const result = await searchItems(db(), filters, {
        limit: limit ?? 20,
        offset: cursor ? Number(cursor) : 0,
      });
      const more =
        result.nextOffset === null
          ? ""
          : `\n\n${String(result.total)} matches; more with cursor "${String(result.nextOffset)}".`;
      return {
        text: itemList(result.items, "No items match.") + more,
        data: {
          items: result.items.map(toItemOut),
          total: result.total,
          nextCursor:
            result.nextOffset === null ? null : String(result.nextOffset),
        },
      };
    },
  );

  tool(
    "get_item",
    {
      title: "Get an item",
      description:
        "The full ticket: fields, description, parent and sub-items, relations, questions, work records with their stacks, claim (with a stale flag), hold, latest progress, recent discussion, attachments (ids to pass to get_attachment), and allowedMoves (every stage, ok or why not).",
      input: z.object({ key: itemKeySchema }),
      output: itemDetailOut,
      annotations: READ,
    },
    async ({ key }) => {
      const detail = await getItemDetail(db(), key, actorFor(undefined));
      const { discussion, attachments } = await itemExtras(detail.key);
      return {
        text: itemMarkdown(detail, discussion, attachments),
        data: toItemDetailOut(detail, discussion, attachments),
      };
    },
  );

  tool(
    "get_history",
    {
      title: "Get history",
      description:
        "An item's history, newest first: activity (moves, claims, holds, edits), discussion comments and progress updates. Page back with `before` from the previous result.",
      input: z.object({
        key: itemKeySchema,
        include: z
          .array(z.enum(["comments", "progress", "activity"]))
          .optional()
          .describe("Defaults to all three"),
        before: z.iso
          .datetime()
          .optional()
          .describe("nextBefore from the previous page"),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      output: z.object({
        entries: z.array(timelineEntryOut),
        nextBefore: z.string().nullable(),
      }),
      annotations: READ,
    },
    async ({ key, include, before, limit }) => {
      const { entries, nextBefore } = await getTimeline(db(), key, {
        ...(include ? { include } : {}),
        ...(before ? { before: new Date(before) } : {}),
        limit: limit ?? 50,
      });
      return {
        text: timelineMarkdown(entries),
        data: { entries: entries.map(toTimelineOut), nextBefore },
      };
    },
  );

  /* ------------------------------------------------------------- triage */

  tool(
    "create_item",
    {
      title: "Create an item",
      description:
        "Create a raw issue (backlog, the default) or a ready ticket (triaged). Search first to avoid duplicates. Can set a parent (to make a sub-item) and labels; link related items afterwards with link_items. For a step only the owner can do (accounts, secrets, money, physical steps), pass owner: true and status: todo, then link it to the ticket that needs it. If the owner can't do all of it right now, link its blocker or set waitingFor or readyOn.",
      input: withAgent(createItemInput),
      output: itemStateOut,
      annotations: WRITE,
    },
    async (args) => {
      const actor = actorFor(args.agent);
      const ref = await createItem(actor, args);
      const { detail, item } = await stateAfter(ref.key, actor);
      return {
        text: `Created ${ref.key}.\n\n${itemStateMarkdown(detail)}`,
        data: item,
      };
    },
  );

  tool(
    "triage_item",
    {
      title: "Triage an item",
      description:
        "Turn a raw issue into a ticket in one step: rewrite the title and description, set type, priority and labels, mark it as the owner's to do by hand (owner) and say what that waits for (waitingFor, readyOn), ask questions, split off sub-items, and move it to triaged — or straight to todo with ready: true when no questions are open.",
      input: withAgent(triageItemInput),
      output: z.object({
        status: z.string(),
        questions: z.array(z.number()),
        subItems: z.array(z.string()),
        item: itemStateOut,
      }),
      annotations: WRITE,
    },
    async (args) => {
      const actor = actorFor(args.agent);
      const result = await triageItem(actor, args);
      const { detail, item } = await stateAfter(result.key, actor);
      const notes = [
        `Triaged ${result.key} → ${result.status}.`,
        result.questions.length > 0
          ? `Asked ${result.questions.map((n) => `Q${String(n)}`).join(", ")}.`
          : null,
        result.subItems.length > 0
          ? `Sub-items: ${result.subItems.join(", ")}.`
          : null,
      ].filter(Boolean);
      return {
        text: `${notes.join(" ")}\n\n${itemStateMarkdown(detail)}`,
        data: {
          status: result.status,
          questions: result.questions,
          subItems: result.subItems,
          item,
        },
      };
    },
  );

  tool(
    "update_item",
    {
      title: "Update an item",
      description:
        "Edit an item's title, description, type, priority, labels or parent, or mark it as the owner's to do by hand (owner). waitingFor says what it waits for that isn't a ticket, and readyOn from which day the owner can do an owner's ticket; null clears them. Pass ifRevision (from get_item) to refuse the change if someone else edited the item since you read it.",
      input: withAgent(updateItemInput),
      output: itemStateOut.extend({ changed: z.boolean() }),
      annotations: UPSERT,
    },
    async (args) => {
      const actor = actorFor(args.agent);
      const result = await updateItem(actor, args);
      const { detail, item } = await stateAfter(result.key, actor);
      return {
        text: `${result.changed ? "Updated" : "No change to"} ${result.key}.\n\n${itemStateMarkdown(detail)}`,
        data: { ...item, changed: result.changed },
      };
    },
  );

  const relationOutput = z.object({
    from: z.string(),
    to: z.string(),
    kind: z.string(),
    changed: z.boolean(),
  });

  tool(
    "link_items",
    {
      title: "Link items",
      description:
        "Relate two items: `blocks` (from blocks to — to can't be picked up by find_work until from is live, or merged and in in_review or later), `duplicate` (from duplicates to) or `related`. Works across projects. Refuses a `blocks` link that would close a loop of any length, counting links of live and canceled items too.",
      input: withAgent(linkItemsInput),
      output: relationOutput,
      annotations: UPSERT,
    },
    async (args) => {
      const result = await linkItems(actorFor(args.agent), args);
      return {
        text: result.created
          ? `Linked: ${result.from} ${result.kind} ${result.to}.`
          : `Already linked: ${result.from} ${result.kind} ${result.to}.`,
        data: {
          from: result.from,
          to: result.to,
          kind: result.kind,
          changed: result.created,
        },
      };
    },
  );

  tool(
    "unlink_items",
    {
      title: "Unlink items",
      description: "Remove a blocks, duplicate or related link between items.",
      input: withAgent(linkItemsInput),
      output: relationOutput,
      annotations: { ...UPSERT, destructiveHint: true },
    },
    async (args) => {
      const result = await unlinkItems(actorFor(args.agent), args);
      return {
        text: result.removed
          ? `Unlinked ${result.from} ${result.kind} ${result.to}.`
          : `There was no ${result.kind} link from ${result.from} to ${result.to}.`,
        data: {
          from: result.from,
          to: result.to,
          kind: result.kind,
          changed: result.removed,
        },
      };
    },
  );

  /* ----------------------------------------------------- external links */

  const linkOutput = z.object({
    key: z.string(),
    url: z.string(),
    title: z.string().nullable(),
    changed: z.boolean(),
  });

  tool(
    "add_link",
    {
      title: "Add an external link",
      description:
        "Link an item to something outside the tracker: the Linear ticket it came from, a GitHub issue, a doc. https URLs only, with an optional title. Adding a URL the item already links updates its title; otherwise it changes nothing, so retries are safe. Link other tickets with link_items instead.",
      input: withAgent(addLinkInput),
      output: linkOutput,
      annotations: UPSERT,
    },
    async (args) => {
      const result = await addLink(actorFor(args.agent), args);
      return {
        text: result.changed
          ? `Linked ${result.key} to ${result.url}.`
          : `${result.key} already links ${result.url}.`,
        data: {
          key: result.key,
          url: result.url,
          title: result.title,
          changed: result.changed,
        },
      };
    },
  );

  tool(
    "remove_link",
    {
      title: "Remove an external link",
      description: "Remove an external link (by its URL) from an item.",
      input: withAgent(removeLinkInput),
      output: linkOutput,
      annotations: { ...UPSERT, destructiveHint: true },
    },
    async (args) => {
      const result = await removeLink(actorFor(args.agent), args);
      return {
        text: `Removed the link to ${result.url} from ${result.key}.`,
        data: {
          key: result.key,
          url: result.url,
          title: result.title,
          changed: result.changed,
        },
      };
    },
  );

  /* ---------------------------------------------------------- questions */

  const questionOutput = z.object({
    numbers: z.array(z.number()),
    openQuestions: z.number(),
    item: itemStateOut,
  });

  tool(
    "ask_questions",
    {
      title: "Ask the owner",
      description:
        "Ask the owner one or more questions on an item. Only ask what blocks correct work; one decision per question. When it is a choice, give the options and the one you recommend, so the owner can answer with one click. Open questions keep the item out of todo while it is in backlog or triaged.",
      input: withAgent(askQuestionsInput),
      output: questionOutput,
      annotations: WRITE,
    },
    async (args) => {
      const actor = actorFor(args.agent);
      const result = await askQuestions(actor, args);
      const { detail, item } = await stateAfter(result.key, actor);
      return {
        text: `Asked ${result.numbers.map((n) => `Q${String(n)}`).join(", ")} on ${result.key}; ${String(result.openQuestions)} open.\n\n${itemStateMarkdown(detail)}`,
        data: {
          numbers: result.numbers,
          openQuestions: result.openQuestions,
          item,
        },
      };
    },
  );

  tool(
    "withdraw_question",
    {
      title: "Withdraw a question",
      description:
        "Withdraw one of your own open questions, with the reason (for example, you found the answer in the code). The withdrawal shows in the item's history.",
      input: withAgent(withdrawQuestionInput),
      output: questionOutput,
      annotations: WRITE,
    },
    async (args) => {
      const actor = actorFor(args.agent);
      const result = await withdrawQuestion(actor, args);
      const { detail, item } = await stateAfter(result.key, actor);
      return {
        text: `Withdrew Q${String(result.number)} on ${result.key}; ${String(result.openQuestions)} open.\n\n${itemStateMarkdown(detail)}`,
        data: {
          numbers: [result.number],
          openQuestions: result.openQuestions,
          item,
        },
      };
    },
  );

  tool(
    "answer_question",
    {
      title: "Relay the owner's answer",
      description:
        "Record the owner's answer to a question. Use this ONLY to pass on the owner's own words from the current conversation — never your own judgement. If they picked one of the question's options, pass that option's text. The history records that you relayed it.",
      input: withAgent(answerQuestionInput),
      output: questionOutput,
      annotations: WRITE,
    },
    async (args) => {
      const actor = actorFor(args.agent);
      const result = await answerQuestion(actor, args);
      const { detail, item } = await stateAfter(result.key, actor);
      return {
        text: `Recorded the owner's answer to Q${String(result.number)} on ${result.key}; ${String(result.openQuestions)} open.\n\n${itemStateMarkdown(detail)}`,
        data: {
          numbers: [result.number],
          openQuestions: result.openQuestions,
          item,
        },
      };
    },
  );

  /* --------------------------------------------------------------- work */

  tool(
    "claim_item",
    {
      title: "Claim an item",
      description:
        "Claim a ticket under your agent name before you start work on it (one claim per ticket). start: true also moves it to in_progress. Pass sessionUrl if you have a Claude session address, so the owner can open your session from the ticket. The owner's own tickets (owner: true) are refused. Returns the full ticket, with a `note` when its work is in sub-items you should claim instead.",
      input: claimItemInput.extend({
        agent: agentNameSchema.describe(
          "Your agent name, stable for this piece of work (e.g. 'fixer-2'). Required: the claim is held under it.",
        ),
      }),
      output: itemDetailOut.extend({
        alreadyClaimed: z.boolean(),
        started: z.boolean(),
        note: z.string().nullable(),
      }),
      annotations: UPSERT,
    },
    async (args) => {
      const actor = actorFor(args.agent);
      const result = await claimItem(actor, args);
      const detail = await getItemDetail(db(), result.key, actor);
      const { discussion, attachments } = await itemExtras(result.key);
      const head = result.alreadyClaimed
        ? `${result.key} was already claimed by you.`
        : `Claimed ${result.key} as ${actor.name}${result.started ? " and moved it to in_progress" : ""}.`;
      const note = claimInsteadNote(detail) ?? finishNote(detail);
      return {
        text: `${head}${note ? ` ${note}` : ""}\n\n${itemMarkdown(detail, discussion, attachments)}`,
        data: {
          ...toItemDetailOut(detail, discussion, attachments),
          alreadyClaimed: result.alreadyClaimed,
          started: result.started,
          note,
        },
      };
    },
  );

  tool(
    "release_item",
    {
      title: "Release a claim",
      description:
        "Give up your claim, with a note on where you got to. Releasing another agent's claim needs force: true and a note, and only when the owner asked you to.",
      input: withAgent(releaseItemInput),
      output: itemStateOut.extend({ released: z.string() }),
      annotations: { ...WRITE, destructiveHint: true },
    },
    async (args) => {
      const actor = actorFor(args.agent);
      const result = await releaseItem(actor, args);
      const { detail, item } = await stateAfter(result.key, actor);
      return {
        text: `Released ${result.released}'s claim on ${result.key}.\n\n${itemStateMarkdown(detail)}`,
        data: { ...item, released: result.released },
      };
    },
  );

  tool(
    "move_item",
    {
      title: "Move an item",
      description:
        "Move a ticket to another stage (backlog, triaged, todo, in_progress, in_pr, in_review, live), with an optional note. Moves may skip stages or go backwards. Check allowedMoves first; refusals explain why. Moving an unclaimed ticket to in_progress claims it for you unless you pass claim: false (migrations, managers fixing state); moving to live releases the claim. When that finishes a parent's last sub-item, the `note` says so.",
      input: withAgent(moveItemInput),
      output: itemStateOut.extend({
        from: z.string(),
        to: z.string(),
        note: z.string().nullable(),
      }),
      annotations: WRITE,
    },
    async (args) => {
      const actor = actorFor(args.agent);
      const result = await moveItem(actor, args);
      const { detail, item } = await stateAfter(result.key, actor);
      const unclaimed =
        result.to === "in_progress" && result.claimedBy === null
          ? ", unclaimed"
          : "";
      const note =
        result.to === "live" && detail.parent
          ? finishNote(await getItemDetail(db(), detail.parent.key, actor))
          : null;
      return {
        text: `Moved ${result.key}: ${result.from} → ${result.to}${unclaimed}.${note ? ` ${note}` : ""}\n\n${itemStateMarkdown(detail)}`,
        data: { ...item, from: result.from, to: result.to, note },
      };
    },
  );

  tool(
    "rank_item",
    {
      title: "Rank an item",
      description:
        "Put a ticket right above (before) or right below (after) another one, in a project that orders its tickets by rank. Use it to pass on the owner's order. The ranking spans all stages, so a ticket keeps its place when it moves. Works on tickets other agents have claimed.",
      input: withAgent(rankItemInput),
      output: itemStateOut.extend({ changed: z.boolean() }),
      annotations: UPSERT,
    },
    async (args) => {
      const actor = actorFor(args.agent);
      const result = await rankItem(actor, args);
      const { detail, item } = await stateAfter(result.key, actor);
      return {
        text: `${result.changed ? "Ranked" : "No change to"} ${result.key}${detail.rank === null ? "" : `: number ${String(detail.rank)} in ${stageLabel(detail.status)}`}.`,
        data: { ...item, changed: result.changed },
      };
    },
  );

  tool(
    "hold_item",
    {
      title: "Park or cancel",
      description:
        "Put a hold on a ticket with a reason: parked (blocked outside the tracker; you may park your own claimed ticket) or canceled (suggest cancels to the owner, except clear duplicates: pass duplicateOf). The stage is kept; the claim is released. Refuses duplicateOf when that ticket is already canceled as a duplicate of this one, directly or through others.",
      input: withAgent(holdItemInput),
      output: itemStateOut,
      annotations: { ...WRITE, destructiveHint: true },
    },
    async (args) => {
      const actor = actorFor(args.agent);
      const ref = await holdItem(actor, args);
      const { detail, item } = await stateAfter(ref.key, actor);
      return {
        text: `${args.kind === "parked" ? "Parked" : "Canceled"} ${ref.key}.\n\n${itemStateMarkdown(detail)}`,
        data: item,
      };
    },
  );

  tool(
    "lift_hold",
    {
      title: "Lift a hold",
      description:
        "Lift a park or cancel. The item stays at the stage it was held in; move it yourself if that is no longer right.",
      input: withAgent(liftHoldInput),
      output: itemStateOut,
      annotations: WRITE,
    },
    async (args) => {
      const actor = actorFor(args.agent);
      const result = await liftHold(actor, args);
      const { detail, item } = await stateAfter(result.key, actor);
      return {
        text: `Lifted the hold on ${result.key}; it is in ${result.status}.\n\n${itemStateMarkdown(detail)}`,
        data: item,
      };
    },
  );

  tool(
    "record_work",
    {
      title: "Record a branch or PR",
      description:
        "Create or update the work record for (repo, branch) on a ticket: record the branch as soon as it exists, the PR as soon as it opens, keep state current (open, merged, closed), and set stackedOn when it is based on another branch or PR (possibly on another ticket). When one branch finishes several tickets, call it once for each of them, with just repo and branch: it stays one branch, so its PR, state and stackedOn are the same on all of them, and a change through one shows on all. Only the claimant records branches and PRs, and changing the PR or stackedOn needs every ticket of the branch to be yours or unclaimed; any agent may change the state of a branch already recorded (e.g. merged).",
      input: withAgent(recordWorkInput),
      output: z.object({
        ref: z.string(),
        created: z.boolean(),
        item: itemStateOut,
      }),
      annotations: UPSERT,
    },
    async (args) => {
      const actor = actorFor(args.agent);
      const result = await recordWork(actor, args);
      const { detail, item } = await stateAfter(result.key, actor);
      return {
        text: `${result.created ? "Recorded" : "Updated"} ${result.ref} on ${result.key} (${result.record.state}).\n\n${itemStateMarkdown(detail)}`,
        data: { ref: result.ref, created: result.created, item },
      };
    },
  );

  tool(
    "remove_work",
    {
      title: "Take a branch off a ticket",
      description:
        "Take a branch (and its PR) off a ticket it was recorded on by mistake. It stays as it is on its other tickets. Refused when this is its only ticket: record it on the right one first, or set its state to closed if the branch was given up.",
      input: withAgent(removeWorkInput),
      output: z.object({
        key: z.string(),
        ref: z.string(),
        stillOn: z.array(z.string()),
      }),
      annotations: { ...UPSERT, destructiveHint: true },
    },
    async (args) => {
      const result = await removeWork(actorFor(args.agent), args);
      return {
        text: `Removed ${result.ref} from ${result.key}. It is still on ${result.stillOn.join(", ")}.`,
        data: result,
      };
    },
  );

  tool(
    "get_stack",
    {
      title: "Get a stack",
      description:
        "The whole stack around a branch or PR, across tickets, base first, each with every ticket it is on: what it is based on, and everything stacked on it that needs a rebase when it merges.",
      input: getStackInput,
      output: stackOut,
      annotations: READ,
    },
    async (args) => {
      const stack = await getStack(db(), args);
      const text = stack.nodes
        .map(
          (node) =>
            `${"  ".repeat(node.depth)}- ${node.ref === stack.focus ? "**" : ""}${node.ref}${node.ref === stack.focus ? "**" : ""} ${node.state} — ${node.items.map((item) => `${item.key} ${item.title} (${item.status})`).join("; ")}`,
        )
        .join("\n");
      return { text, data: toStackOut(stack) };
    },
  );

  tool(
    "post_progress",
    {
      title: "Post progress",
      description:
        "A short progress update (1–3 lines: what changed, what's next), attached to a recorded branch or PR when there is one. Post when you start, when the plan is settled, on each push or CI result, when the PR opens, after addressing review, and at least every 30 minutes of active work. Any agent may post, under its own name (e.g. a manager reporting a merge). Pass waitingFor when what the ticket waits for has changed, null when it waits for nothing any more; on another agent's claimed ticket that is refused." +
        EMBED_NOTE,
      input: withAgent(postProgressInput),
      output: z.object({
        id: z.string(),
        key: z.string(),
        workRef: z.string().nullable(),
      }),
      annotations: WRITE,
    },
    async (args) => {
      const result = await postProgress(actorFor(args.agent), args);
      return {
        text: `Posted progress on ${result.key}${result.workRef ? ` (${result.workRef})` : ""}.`,
        data: { id: result.id, key: result.key, workRef: result.workRef },
      };
    },
  );

  tool(
    "add_comment",
    {
      title: "Comment",
      description:
        "A discussion comment for people to read and reply to: design notes, trade-offs, findings. Use post_progress for status updates instead." +
        EMBED_NOTE,
      input: withAgent(addCommentInput),
      output: z.object({ id: z.string(), key: z.string() }),
      annotations: WRITE,
    },
    async (args) => {
      const result = await addComment(actorFor(args.agent), args);
      return {
        text: `Commented on ${result.key}.`,
        data: { id: result.id, key: result.key },
      };
    },
  );

  /* -------------------------------------------------------- attachments */

  tool(
    "attach_file",
    {
      title: "Attach a file",
      description: `Attach a screenshot or short recording (PNG, JPEG, GIF, WebP, MP4 or WebM, up to ${ATTACH_FILE_MAX}) to a ticket or one of its discussion comments, as base64. Returns the markdown to embed in a comment, progress update or description. For anything larger use create_upload.`,
      input: z.object({
        key: itemKeySchema,
        commentId: z
          .uuid()
          .optional()
          .describe("A discussion comment on the same item to attach to"),
        filename: z.string().trim().min(1).max(1_000),
        contentType: z
          .string()
          .max(200)
          .optional()
          .describe(
            "image/png, image/jpeg, image/gif, image/webp, video/mp4 or video/webm. Checked against the file's bytes; omit to use what the bytes say.",
          ),
        data: z
          .string()
          .describe(
            `The file, base64-encoded (at most ${ATTACH_FILE_MAX} decoded)`,
          ),
        agent: agentField,
      }),
      output: attachmentOut,
      annotations: WRITE,
    },
    async ({ agent, data, ...input }) => {
      const body = decodeAttachData(data);
      const attachment = await createAttachment(actorFor(agent), {
        ...input,
        size: body.length,
        body,
      });
      const out = toAttachmentOut(attachment);
      return {
        text: `Attached ${out.filename} to ${out.key}. Embed it with:\n\n${out.markdown}`,
        data: out,
      };
    },
  );

  tool(
    "create_upload",
    {
      title: "Upload a large file",
      description: `For files over ${ATTACH_FILE_MAX} (recordings, up to the server's video limit): opens an upload of one file, of the declared exact size and type, to a ticket (or a discussion comment), and returns a token for it, valid for 10 minutes. Send the file in order, in chunks of at most \`chunkSize\` bytes: PUT each to \`url\` with \`?offset=<where it starts>\`, the \`X-Upload-Token\` header (preferred; \`urlWithToken\` puts it in the query instead) and \`X-Chunk-Length\`. Don't pause more than a minute between chunks. The last chunk's response has the attachment and the markdown to embed. The result text has a shell loop that does all this.`,
      input: withAgent(createUploadInput),
      output: uploadOut,
      annotations: WRITE,
    },
    async ({ agent, ...input }) => {
      const grant = await createUpload(actorFor(agent), input);
      const out = toUploadOut(
        grant,
        mcpResourceUrl(),
        "X-Upload-Token",
        UPLOAD_PARAM,
      );
      return {
        text: [
          `Upload open for ${out.filename} (${String(out.size)} bytes) on ${out.key}, until ${grant.expiresAt.toISOString()}. Send it in order, in chunks of at most ${String(out.chunkSize)} bytes, with no more than a minute between chunks:`,
          "",
          "```sh",
          uploadLoop({
            file: out.filename,
            url: out.url,
            token: grant.token,
            chunkSize: out.chunkSize,
          }),
          "```",
          "",
          "Each chunk answers `{done: false, nextOffset}`; the last answers `{done: true, ..., markdown}`. If a chunk fails, read the JSON error: most failures end the upload, so call create_upload again and start over. If you can't set headers, use `urlWithToken` (plus `&offset=`) instead of the X-Upload-Token header.",
        ].join("\n"),
        data: out,
      };
    },
  );

  tool(
    "get_attachment",
    {
      title: "See an attachment",
      description: `See a screenshot or recording on a ticket, by its id (from get_item's attachments, or the /attachments/<id> path in an embed). Images up to ${formatSize(INLINE_IMAGE_MAX_BYTES)} come back as image content you can look at; videos and larger images come back as details only (filename, type, size), with a note saying why.`,
      input: z.object({
        id: z
          .string()
          .max(200)
          .describe("The attachment's id, or its /attachments/<id> path"),
      }),
      output: attachmentReadOut,
      annotations: READ,
    },
    async ({ id }) => {
      const { attachment, bytes } = await readAttachment(id, {
        maxImageBytes: INLINE_IMAGE_MAX_BYTES,
      });
      const out = toAttachmentOut(attachment);
      const about = `${out.filename} (${out.contentType}, ${formatSize(out.size)}) on ${out.key}${out.commentId ? `, comment ${out.commentId}` : ""}`;
      if (bytes) {
        return {
          text: `${about}:`,
          data: { ...out, shown: true, note: null },
          image: {
            data: Buffer.from(bytes).toString("base64"),
            mimeType: out.contentType,
          },
        };
      }
      const note =
        out.kind === "video"
          ? "Videos can't be shown inline; only its details are returned. Ask the owner to watch it in the web app if you need to know what it shows."
          : `This image is too large to show inline (over the ${formatSize(INLINE_IMAGE_MAX_BYTES)} limit); only its details are returned.`;
      return {
        text: `${about}. ${note}`,
        data: { ...out, shown: false, note },
      };
    },
  );

  /* -------------------------------------------------------------- admin */

  tool(
    "manage_project",
    {
      title: "Create or update a project",
      description:
        "Create a project (key, name, optional description and repos and website) or update one (name, description, repos, website, ordering, archived). ordering: rank gives the project one strict order (see rank_item) instead of priorities; switch it only when the owner asks. Priorities are kept for switching back. Project keys are 2–10 letters or digits and can't change.",
      input: z.object({
        action: z.enum(["create", "update"]),
        key: projectKeySchema,
        name: z.string().trim().min(1).max(100).optional(),
        description: markdownSchema.optional(),
        repos: z.array(repoSchema).max(20).optional(),
        ordering: orderingSchema.optional(),
        website: websiteSchema.optional(),
        archived: z
          .boolean()
          .optional()
          .describe("update only: archive or unarchive"),
      }),
      output: z.object({
        key: z.string(),
        name: z.string(),
        description: z.string(),
        repos: z.array(z.string()),
        ordering: orderingSchema,
        website: z.string().nullable(),
        archived: z.boolean(),
      }),
      annotations: UPSERT,
    },
    async ({ action, ...input }) => {
      if (action === "create" && !input.name) {
        throw new DomainError("invalid", "A new project needs a name.");
      }
      const project =
        action === "create"
          ? await createProject(input)
          : await updateProject(input);
      return {
        text: `${action === "create" ? "Created" : "Updated"} project ${project.key} (${project.name}).`,
        data: {
          key: project.key,
          name: project.name,
          description: project.description,
          repos: project.repos,
          ordering: project.ordering,
          website: project.website,
          archived: project.archivedAt !== null,
        },
      };
    },
  );

  tool(
    "manage_labels",
    {
      title: "Manage labels",
      description:
        "List labels, or create, rename, recolor or delete one. Labels are shared by all projects.",
      input: z.object({
        action: z.enum(["list", "create", "update", "delete"]),
        name: labelNameSchema
          .optional()
          .describe("The label (current name, for update and delete)"),
        newName: labelNameSchema.optional().describe("update: the new name"),
        color: labelColorSchema
          .optional()
          .describe(`One of ${LABEL_COLORS.join(", ")}`),
      }),
      output: z.object({
        labels: z.array(
          z.object({ name: z.string(), color: z.string(), items: z.number() }),
        ),
      }),
      annotations: { ...WRITE, destructiveHint: true },
    },
    async ({ action, name, newName, color }) => {
      if (action !== "list" && !name) {
        throw new DomainError("invalid", `${action} needs the label's name.`);
      }
      let done = "";
      if (action === "create") {
        const label = await createLabel({ name, color });
        done = `Created label ${label.name}.\n\n`;
      } else if (action === "update") {
        const label = await updateLabel({ name, newName, color });
        done = `Updated label ${label.name}.\n\n`;
      } else if (action === "delete") {
        const deleted = await deleteLabel(name);
        done = `Deleted label ${deleted.name}.\n\n`;
      }
      const labels = (await listLabels(db())).map(
        ({ name: labelName, color: labelColor, items }) => ({
          name: labelName,
          color: labelColor,
          items,
        }),
      );
      return {
        text: `${done}${labels.map((l) => `- ${l.name} (${l.color}, ${String(l.items)} items)`).join("\n") || "No labels."}`,
        data: { labels },
      };
    },
  );
}
