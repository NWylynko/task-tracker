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

export const linkUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .regex(/^https:\/\/\S+$/, "Links must be https:// URLs, without spaces.")
  .pipe(z.url({ protocol: /^https$/, error: "Links must be https:// URLs." }))
  .describe("An https:// URL outside the tracker (Linear, GitHub, a doc)");

/**
 * A Claude session's address (TT-54). The owner clicks it, so it is parsed
 * rather than matched by prefix, and its query string (claude.ai/code reads
 * a prompt from `?q=`) and fragment are dropped.
 */
export const sessionUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .transform((value, ctx) => {
    const url = URL.canParse(value) ? new URL(value) : null;
    if (
      url?.origin !== "https://claude.ai" ||
      url.username !== "" ||
      url.password !== "" ||
      !/^\/code\/[\w-]+$/.test(url.pathname)
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "must be a Claude session's address: https://claude.ai/code/ and the session's ID, e.g. https://claude.ai/code/session_... Leave it out if you have none",
      });
      return z.NEVER;
    }
    return url.origin + url.pathname;
  })
  .describe(
    "Your Claude session's address, https://claude.ai/code/session_..., so the owner can open it from the claim. In Claude Code, use the one it gives you for commits (the Claude-Session line), or build it from $CLAUDE_CODE_REMOTE_SESSION_ID (cloud session; replace a leading cse_ with session_) or $CLAUDE_CODE_BRIDGE_SESSION_ID (Remote Control). Never guess it: leave it out if you have none. Claim your own ticket again to add or change it.",
  );

/* --------------------------------------------------------------- projects */

export const orderingSchema = z
  .enum(PROJECT_ORDERINGS)
  .describe(
    "How its tickets are ordered: by priority (the default), or in one strict ranking, top first (see rank_item)",
  );
export const websiteSchema = linkUrlSchema
  .nullable()
  .describe("The project's live site, an https:// URL; null clears it");

export const createProjectInput = z.object({
  key: projectKeySchema,
  name: z.string().trim().min(1).max(100),
  description: markdownSchema.optional(),
  repos: z.array(repoSchema).max(20).optional(),
  ordering: orderingSchema.optional(),
  website: websiteSchema.optional(),
});

export const updateProjectInput = z.object({
  key: projectKeySchema,
  name: z.string().trim().min(1).max(100).optional(),
  description: markdownSchema.optional(),
  repos: z.array(repoSchema).max(20).optional(),
  ordering: orderingSchema.optional(),
  website: websiteSchema.optional(),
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

export const waitingForSchema = titleSchema
  .nullable()
  .describe(
    "What it waits for that isn't a ticket, in a few words, such as 'the first backup is checked'. On an agent's ticket it only informs; one of the owner's isn't ready until it is cleared. Nothing private: /api/overview shows it. Stays until changed; null clears it, and so does going live",
  );
export const readyOnSchema = z.iso
  .date({ error: "Use a day like 2026-12-30" })
  .nullable()
  .describe(
    "Only on the owner's tickets: the day the owner can do it from, like 2026-12-30, in the owner's time zone. null clears it",
  );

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
  waitingFor: waitingForSchema.optional(),
  readyOn: readyOnSchema.optional(),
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
  waitingFor: waitingForSchema.optional(),
  readyOn: readyOnSchema.optional(),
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
  sessionUrl: sessionUrlSchema.optional(),
});

/** For the owner's Start button; no MCP tool takes it. */
export const agentStartInput = z.object({ key: itemKeySchema });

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

const questionBodySchema = markdownSchema.pipe(z.string().trim().min(1));

/** A question: its text alone, or with answers to pick from (TT-27). */
export const questionSchema = z.union([
  questionBodySchema,
  z
    .strictObject({
      body: questionBodySchema.describe("The question, as markdown"),
      options: z
        .array(z.string().trim().min(1).max(500))
        .max(10)
        .optional()
        .describe(
          "Complete answers the owner can pick with one click, as plain text. The one picked becomes the answer, word for word",
        ),
      recommended: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("The option you recommend, counted from 1"),
    })
    .superRefine(({ options = [], recommended }, ctx) => {
      if (new Set(options).size !== options.length) {
        ctx.addIssue({
          code: "custom",
          path: ["options"],
          message: "options must differ from each other",
        });
      }
      if (recommended !== undefined && recommended > options.length) {
        ctx.addIssue({
          code: "custom",
          path: ["recommended"],
          message: `recommended is an option's number, counted from 1; there are ${options.length} options`,
        });
      }
    }),
]);

export type QuestionInput = z.output<typeof questionSchema>;

export const askQuestionsInput = z.object({
  key: itemKeySchema,
  questions: z
    .array(questionSchema)
    .min(1)
    .max(10)
    .describe(
      "One decision per question. For a choice, pass { body, options, recommended } so the owner can answer with one click; otherwise a plain string",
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

export const removeWorkInput = recordWorkInput.pick({
  key: true,
  repo: true,
  branch: true,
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
  waitingFor: waitingForSchema.optional(),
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
  waitingFor: waitingForSchema.optional(),
  readyOn: readyOnSchema.optional(),
  labels: z.array(labelNameSchema).max(20).optional(),
  questions: z
    .array(questionSchema)
    .max(10)
    .optional()
    .describe("As in ask_questions: plain strings, or with options"),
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
  ready: z
    .boolean()
    .optional()
    .describe(
      "true: only the owner's tickets the owner can do now; false: only those that wait for a blocker, waitingFor or readyOn. Neither has live or held ones",
    ),
  held: z.enum(["exclude", "include", "only"]).optional(),
  hasOpenQuestions: z.boolean().optional(),
  readyToDeploy: z
    .boolean()
    .optional()
    .describe(
      "Merged but not live: in in_review, with every work record merged or closed and at least one merged",
    ),
  parent: itemKeySchema.optional(),
  updatedSince: z.iso
    .datetime({
      offset: true,
      error:
        "Use an ISO 8601 date-time with a time zone, e.g. 2026-12-24T16:19:03.561Z",
    })
    .optional()
    .describe(
      "Only items whose updatedAt is later than this ISO date-time. Pass the newest updatedAt you have seen; that same item may come back",
    ),
});

export type ItemFilters = z.infer<typeof itemFiltersSchema>;
