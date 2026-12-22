import { z } from "zod";
import {
  ITEM_PRIORITIES,
  PROJECT_ORDERINGS,
  ITEM_STATUSES,
  ITEM_TYPES,
  LABEL_COLORS,
  RELATION_KINDS,
  WORK_STATES,
} from "@/server/db/schema";

/**
 * Input schemas shared by Server Actions and MCP tools. Descriptions are
 * written for agents: they appear in the MCP tool schemas.
 */

export const itemKeySchema = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z][A-Za-z0-9]{1,9}-\d{1,9}$/,
    "must be an item key like APP-42",
  )
  .transform((value) => value.toUpperCase())
  .describe("Item key, e.g. APP-42");

export const projectKeySchema = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z][A-Za-z0-9]{1,9}$/,
    "must be 2-10 letters or digits, starting with a letter",
  )
  .transform((value) => value.toUpperCase())
  .describe("Project key, e.g. APP");

export const agentNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._@-]*$/,
    "use letters, digits, '.', '_', '@' or '-'",
  )
  .describe(
    "Your agent name, stable for this piece of work (e.g. 'fixer-2'). Used for claims and attribution.",
  );

export const titleSchema = z.string().trim().min(1).max(300);
export const markdownSchema = z.string().max(100_000);
export const reasonSchema = z.string().trim().min(1).max(2_000);
export const noteSchema = z.string().trim().max(2_000);

export const itemTypeSchema = z.enum(ITEM_TYPES);
export const prioritySchema = z.enum(ITEM_PRIORITIES);
export const statusSchema = z.enum(ITEM_STATUSES);
export const relationKindSchema = z.enum(RELATION_KINDS);
export const workStateSchema = z.enum(WORK_STATES);
export const labelColorSchema = z.enum(LABEL_COLORS);

export const repoSchema = z
  .string()
  .trim()
  .regex(/^[\w.-]+\/[\w.-]+$/, "must be owner/name, e.g. acme/web")
  .describe("Repository as owner/name, e.g. acme/web");

export const labelNameSchema = z.string().trim().min(1).max(50);

/* --------------------------------------------------------------- projects */

export const orderingSchema = z
  .enum(PROJECT_ORDERINGS)
  .describe(
    "How its tickets are ordered: by priority (the default), or in one strict ranking, top first (see rank_item)",
  );

export const createProjectInput = z.object({
  key: projectKeySchema,
  name: z.string().trim().min(1).max(100),
  description: markdownSchema.optional(),
  repos: z.array(repoSchema).max(20).optional(),
  ordering: orderingSchema.optional(),
});

export const updateProjectInput = z.object({
  key: projectKeySchema,
  name: z.string().trim().min(1).max(100).optional(),
  description: markdownSchema.optional(),
  repos: z.array(repoSchema).max(20).optional(),
  ordering: orderingSchema.optional(),
  archived: z.boolean().optional(),
});

/* ----------------------------------------------------------------- labels */

export const createLabelInput = z.object({
  name: labelNameSchema,
  color: labelColorSchema.optional(),
});

export const updateLabelInput = z.object({
  name: labelNameSchema.describe("Current label name"),
  newName: labelNameSchema.optional(),
  color: labelColorSchema.optional(),
});

/* ------------------------------------------------------------------ items */

export const createItemInput = z.object({
  project: projectKeySchema,
  title: titleSchema,
  description: markdownSchema.optional(),
  type: itemTypeSchema,
  priority: prioritySchema.optional(),
  status: z
    .enum(["backlog", "triaged", "todo"])
    .optional()
    .describe(
      "Defaults to backlog (raw issue). Use triaged for a ready-made ticket.",
    ),
  parent: itemKeySchema
    .optional()
    .describe("Parent item key, to create a sub-item"),
  owner: z
    .boolean()
    .optional()
    .describe(
      "true: only the owner can do this by hand (accounts, secrets, money, physical steps), so agents skip it",
    ),
  labels: z.array(labelNameSchema).max(20).optional(),
});

/**
 * What the web app's create dialog sends: also the ids of files uploaded in
 * it (see pending-uploads.ts). Not part of the create_item MCP tool.
 */
export const createItemWithUploadsInput = createItemInput.extend({
  uploads: z.array(z.uuid()).max(100).default([]),
});

export const updateItemInput = z.object({
  key: itemKeySchema,
  title: titleSchema.optional(),
  description: markdownSchema.optional(),
  type: itemTypeSchema.optional(),
  priority: prioritySchema.optional(),
  parent: itemKeySchema
    .nullable()
    .optional()
    .describe("Parent key, or null to detach"),
  owner: z
    .boolean()
    .optional()
    .describe(
      "true marks it as the owner's to do by hand, so agents skip it (and releases any claim); false hands it back to agents. Unmark only when the owner says so",
    ),
  labels: z
    .array(labelNameSchema)
    .max(20)
    .optional()
    .describe("Replaces the full label set"),
  addLabels: z.array(labelNameSchema).max(20).optional(),
  removeLabels: z.array(labelNameSchema).max(20).optional(),
  ifRevision: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Only apply if the item's revision still equals this (from get_item); guards against overwriting concurrent edits",
    ),
});

export const moveItemInput = z.object({
  key: itemKeySchema,
  to: statusSchema,
  note: noteSchema.optional(),
  claim: z
    .boolean()
    .optional()
    .describe(
      "Moving an unclaimed ticket to in_progress claims it for you (default true). Pass false to leave it unclaimed: migrations, or a manager fixing another agent's stage.",
    ),
});

export const holdItemInput = z.object({
  key: itemKeySchema,
  kind: z.enum(["parked", "canceled"]),
  reason: reasonSchema,
  duplicateOf: itemKeySchema
    .optional()
    .describe("When canceling a duplicate: the item it duplicates"),
});

export const liftHoldInput = z.object({
  key: itemKeySchema,
  note: noteSchema.optional(),
});

export const claimItemInput = z.object({
  key: itemKeySchema,
  start: z
    .boolean()
    .optional()
    .describe(
      "Also move the item to in_progress (when it is in todo or earlier)",
    ),
});

export const releaseItemInput = z.object({
  key: itemKeySchema,
  note: noteSchema.optional(),
  force: z
    .boolean()
    .optional()
    .describe(
      "Release another agent's claim. Only when the owner asked you to.",
    ),
});

/* -------------------------------------------------------------- questions */

export const askQuestionsInput = z.object({
  key: itemKeySchema,
  questions: z
    .array(markdownSchema.pipe(z.string().trim().min(1)))
    .min(1)
    .max(10)
    .describe(
      "One decision per question, with options and your recommendation",
    ),
});

export const answerQuestionInput = z.object({
  key: itemKeySchema,
  question: z.number().int().positive().describe("Question number (Q1 → 1)"),
  answer: markdownSchema.pipe(z.string().trim().min(1)),
});

export const withdrawQuestionInput = z.object({
  key: itemKeySchema,
  question: z.number().int().positive().describe("Question number (Q1 → 1)"),
  reason: reasonSchema,
});

/* -------------------------------------------------------------- relations */

export const linkItemsInput = z.object({
  from: itemKeySchema,
  to: itemKeySchema,
  kind: relationKindSchema.describe(
    "blocks: from blocks to. duplicate: from duplicates to. related: either way.",
  ),
});

/* --------------------------------------------------------- external links */

export const linkUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .regex(/^https:\/\/\S+$/, "Links must be https:// URLs, without spaces.")
  .pipe(z.url({ protocol: /^https$/, error: "Links must be https:// URLs." }))
  .describe("An https:// URL outside the tracker (Linear, GitHub, a doc)");

export const addLinkInput = z.object({
  key: itemKeySchema,
  url: linkUrlSchema,
  title: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .optional()
    .describe("Optional; shown instead of the URL"),
});

export const removeLinkInput = z.object({
  key: itemKeySchema,
  url: linkUrlSchema,
});

/* ----------------------------------------------------------- work records */

export const recordWorkInput = z.object({
  key: itemKeySchema,
  repo: repoSchema,
  branch: z.string().trim().min(1).max(255).describe("Head branch name"),
  pr: z
    .object({
      number: z.number().int().positive(),
      url: z.url().optional(),
      title: z.string().trim().max(300).optional(),
    })
    .optional()
    .describe("The pull request for this branch, once opened"),
  state: workStateSchema
    .optional()
    .describe("open (default), merged or closed"),
  stackedOn: z
    .string()
    .trim()
    .max(300)
    .nullable()
    .optional()
    .describe(
      "What this branch/PR is based on: '#12' or 'owner/repo#12' (a PR), or a branch name ('feat-a' or 'owner/repo:feat-a'). null = the default branch.",
    ),
});

/* --------------------------------------------------------------- comments */

export const addCommentInput = z.object({
  key: itemKeySchema,
  body: markdownSchema.pipe(z.string().trim().min(1)),
});

export const postProgressInput = z.object({
  key: itemKeySchema,
  body: z
    .string()
    .trim()
    .min(1)
    .max(2_000)
    .describe("1-3 lines: what changed, what's next"),
  repo: repoSchema.optional(),
  branch: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .optional()
    .describe(
      "The branch this update is about (must be recorded with record_work)",
    ),
});

export const editCommentInput = z.object({
  id: z.uuid(),
  body: markdownSchema.pipe(z.string().trim().min(1)),
});

/* ----------------------------------------------------------------- triage */

export const triageItemInput = z.object({
  key: itemKeySchema,
  title: titleSchema.optional(),
  description: markdownSchema.optional(),
  type: itemTypeSchema.optional(),
  priority: prioritySchema.optional(),
  owner: z
    .boolean()
    .optional()
    .describe(
      "true marks it as the owner's to do by hand, so agents skip it (and releases any claim); false hands it back to agents. Unmark only when the owner says so",
    ),
  labels: z.array(labelNameSchema).max(20).optional(),
  questions: z
    .array(markdownSchema.pipe(z.string().trim().min(1)))
    .max(10)
    .optional(),
  subItems: z
    .array(
      z.object({
        title: titleSchema,
        description: markdownSchema.optional(),
        type: itemTypeSchema.optional(),
        priority: prioritySchema.optional(),
      }),
    )
    .max(20)
    .optional()
    .describe("Split the work: sub-items are created as triaged children"),
  ready: z
    .boolean()
    .optional()
    .describe(
      "Move straight to todo when there are no open questions; otherwise the item goes to triaged",
    ),
});

/** One of before and after; rankItem checks it's exactly one. */
export const rankItemInput = z.object({
  key: itemKeySchema,
  before: itemKeySchema
    .optional()
    .describe("Rank it right above this ticket (same project)"),
  after: itemKeySchema
    .optional()
    .describe("Rank it right below this ticket (same project)"),
});

/* --------------------------------------------------------------- queries */

export const itemFiltersSchema = z.object({
  project: projectKeySchema.optional(),
  query: z.string().trim().max(200).optional().describe("Full-text search"),
  status: z.array(statusSchema).optional(),
  type: z.array(itemTypeSchema).optional(),
  priority: z.array(prioritySchema).optional(),
  labels: z.array(labelNameSchema).optional(),
  claimedBy: z.string().trim().max(64).optional(),
  claimed: z.boolean().optional(),
  owner: z
    .boolean()
    .optional()
    .describe(
      "true: only the owner's manual tasks; false: only agents' tickets",
    ),
  held: z.enum(["exclude", "include", "only"]).optional(),
  hasOpenQuestions: z.boolean().optional(),
  parent: itemKeySchema.optional(),
});

export type ItemFilters = z.infer<typeof itemFiltersSchema>;
