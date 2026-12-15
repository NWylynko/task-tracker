import "server-only";
import {
  createMcpHandler,
  McpServer,
  ResourceTemplate,
  type AuthInfo,
} from "@modelcontextprotocol/server";
import {
  memorySkillFiles,
  SkillsExtension,
  type SkillCatalog,
} from "@modelcontextprotocol/server/ext/skills";
import { z } from "zod";
import { db } from "@/server/db/client";
import { itemKeySchema, projectKeySchema } from "@/server/domain/inputs";
import {
  getItemDetail,
  getTimeline,
  listProjects,
} from "@/server/domain/queries";
import { logger } from "@/server/logger";
import {
  readGuide,
  serverInstructions,
  SKILL_NAME,
  SKILL_VERSION,
} from "./guide";
import { registerTools, type Connection } from "./tools";
import { itemMarkdown, projectLine } from "./views";

/**
 * The MCP server agents use (plan section 5). Stateless: a fresh server per
 * request, built for the connection the request's token belongs to, serving
 * 2026-07-28 clients and 2025-era clients through the SDK's legacy fallback.
 */

let skills: Promise<SkillCatalog> | undefined;

/** SKILL.md through the Skills extension, built once per process. */
function skillCatalog(): Promise<SkillCatalog> {
  skills ??= SkillsExtension.load(
    memorySkillFiles({ [`${SKILL_NAME}/SKILL.md`]: readGuide() }),
    {
      onWarning: (warning) => {
        logger.warn({ warning }, "skill catalog warning");
      },
    },
  ).catch((error: unknown) => {
    skills = undefined;
    throw error;
  });
  return skills;
}

export function connectionFromAuth(authInfo: AuthInfo | undefined): Connection {
  const id = authInfo?.extra?.connectionId;
  const name = authInfo?.extra?.connectionName;
  if (typeof id !== "string" || typeof name !== "string") {
    throw new Error("MCP request without a verified connection");
  }
  return { id, name };
}

export async function createTrackerServer(connection: Connection) {
  const server = new McpServer(
    { name: "task-tracker", version: SKILL_VERSION },
    { instructions: serverInstructions() },
  );

  registerTools(server, connection);

  server.registerResource(
    "guide",
    "tracker://guide",
    {
      title: "Agent guide (SKILL.md)",
      description: "How to work tickets in this tracker.",
      mimeType: "text/markdown",
    },
    (uri) => ({
      contents: [
        { uri: uri.href, mimeType: "text/markdown", text: readGuide() },
      ],
    }),
  );

  server.registerResource(
    "projects",
    "tracker://projects",
    {
      title: "Projects",
      description: "Every project, with its repos and item counts per stage.",
      mimeType: "text/markdown",
    },
    async (uri) => {
      const projects = await listProjects(db());
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text:
              projects.length === 0
                ? "No projects yet."
                : projects.map(projectLine).join("\n"),
          },
        ],
      };
    },
  );

  server.registerResource(
    "item",
    new ResourceTemplate("tracker://items/{key}", { list: undefined }),
    {
      title: "Ticket",
      description: "A ticket as markdown, e.g. tracker://items/APP-42.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const key = itemKeySchema.parse(String(variables.key));
      const actor = {
        kind: "agent" as const,
        name: connection.name,
        connectionId: connection.id,
        connectionName: connection.name,
      };
      const detail = await getItemDetail(db(), key, actor);
      const { entries } = await getTimeline(db(), key, {
        include: ["comments"],
        limit: 10,
      });
      const discussion = entries.flatMap((entry) =>
        entry.type === "comment" ? [entry.comment] : [],
      );
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: itemMarkdown(detail, discussion),
          },
        ],
      };
    },
  );

  server.registerPrompt(
    "work-ticket",
    {
      title: "Work a ticket",
      description: "Pick up a ticket and work it through the pipeline.",
      argsSchema: z.object({ key: itemKeySchema }),
    },
    ({ key }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Work ticket ${key} in the task tracker.`,
              "",
              "1. If you haven't this session, read the guide (get_guide).",
              `2. get_item ${key}: read the description, questions, relations and work records. If it isn't ready (open questions, held, claimed by someone else), stop and tell me why.`,
              `3. claim_item ${key} with your agent name and start: true.`,
              "4. Post progress as you go (post_progress), record your branch and PR (record_work), and move the ticket through in_pr and in_review.",
              "5. When you stop before it's done, release the claim with a note on where you got to.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "triage-backlog",
    {
      title: "Triage a backlog",
      description: "Turn a project's raw issues into well-defined tickets.",
      argsSchema: z.object({ project: projectKeySchema }),
    },
    ({ project }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Triage the backlog of project ${project} in the task tracker.`,
              "",
              `1. search_items with project ${project} and status backlog.`,
              "2. For each raw issue: check for duplicates (search_items) and cancel clear duplicates with hold_item and duplicateOf.",
              "3. Otherwise triage_item: a clear title, the problem, acceptance criteria and scope; type, priority and labels; sub-items when it needs more than one PR.",
              "4. Ask questions only for decisions you can't make yourself — one per question, with options and your recommendation. Use ready: true when nothing is open.",
              "5. Finish with a summary: what you triaged, what's in todo, and which questions are waiting for me.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  (await skillCatalog()).attach(server);
  return server;
}

/** Request body limit for /mcp's JSON-RPC (not uploads, which stream). */
export const MCP_MAX_REQUEST_BYTES = 8 * 1024 * 1024;

const globalForMcp = globalThis as unknown as {
  __trackerMcp?: ReturnType<typeof createMcpHandler>;
};

export function mcpHandler() {
  globalForMcp.__trackerMcp ??= createMcpHandler(
    ({ authInfo }) => createTrackerServer(connectionFromAuth(authInfo)),
    {
      // attach_file carries up to 5 MB as base64 (~6.7 MB of JSON); the
      // SDK's default is 4 MiB.
      maxRequestBodySize: MCP_MAX_REQUEST_BYTES,
      onerror: (error) => {
        logger.warn({ err: error }, "MCP request error");
      },
      logger: {
        debug: () => undefined,
        warn: (...args: unknown[]) => {
          logger.warn({ component: "mcp", details: args }, "MCP SDK warning");
        },
      },
    },
  );
  return globalForMcp.__trackerMcp;
}
