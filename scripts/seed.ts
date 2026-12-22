/**
 * Fills an empty database with a demo project for local development and
 * screenshots. Everything goes through the domain layer, so the history looks
 * like real use. Refuses to run against a database that already has projects.
 *
 *   pnpm db:seed
 */
import { createDatabase, setDatabaseForTests } from "@/server/db/client";
import type { AgentActor, OwnerActor } from "@/server/domain/actor";
import { addComment, postProgress } from "@/server/domain/comments";
import {
  claimItem,
  createItem,
  holdItem,
  moveItem,
  triageItem,
  updateItem,
} from "@/server/domain/items";
import { createLabel } from "@/server/domain/labels";
import { createProject } from "@/server/domain/projects";
import { listProjects } from "@/server/domain/queries";
import { answerQuestion, askQuestions } from "@/server/domain/questions";
import { linkItems } from "@/server/domain/relations";
import { recordWork } from "@/server/domain/work";

const owner: OwnerActor = {
  kind: "owner",
  name: process.env.OWNER_NAME ?? "Owner",
  email: "owner@example.com",
};
const agent = (name: string): AgentActor => ({
  kind: "agent",
  name,
  connectionId: null,
  connectionName: null,
});
const builder = agent("builder-1");
const reviewer = agent("builder-2");
const triager = agent("triage-bot");

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const database = createDatabase(url, { max: 2 });
  setDatabaseForTests(database);
  try {
    if (
      (await listProjects(database.db, { includeArchived: true })).length > 0
    ) {
      console.log("The database already has projects; not seeding.");
      return;
    }
    await seed();
    console.log("Seeded the APP demo project.");
  } finally {
    await database.sql.end();
  }
}

async function seed() {
  await createProject({
    key: "APP",
    name: "Demo App",
    description: "A sample project to show the pipeline.",
    repos: ["acme/app"],
    website: "https://app.example.com",
  });
  await createProject({
    key: "WEB",
    name: "Marketing Site",
    repos: ["acme/site"],
  });
  for (const [name, color] of [
    ["frontend", "blue"],
    ["backend", "purple"],
    ["auth", "amber"],
    ["performance", "green"],
  ] as const) {
    await createLabel({ name, color });
  }

  // Backlog: raw reports.
  await createItem(owner, {
    project: "APP",
    type: "bug",
    title: "Avatar upload fails for HEIC photos",
    description:
      "Uploading a photo from an iPhone shows *Something went wrong*.",
    priority: "medium",
  });
  await createItem(owner, {
    project: "APP",
    type: "feature",
    title: "Export a project as CSV",
    priority: "low",
  });

  // Triaged, with open questions.
  const search = await createItem(owner, {
    project: "APP",
    type: "feature",
    title: "Search across comments",
    description:
      "Find tickets by words in their discussion, not just the title.",
  });
  await triageItem(triager, {
    key: search.key,
    title: "Full-text search over comments and descriptions",
    description: [
      "## Goal",
      "Search should match words in descriptions and comments as well as titles.",
      "",
      "## Approach",
      "- Postgres `tsvector` columns, weighted title > description > comments",
      "- Highlight the matching snippet in results",
    ].join("\n"),
    priority: "high",
    labels: ["backend"],
    questions: [
      {
        body: "Should archived projects be included in search results? I'd leave them out: their tickets are rarely what you're after.",
        options: [
          "Leave archived projects out",
          "Include them, marked as archived",
          "Include them only when a filter asks for it",
        ],
        recommended: 1,
      },
      "Is a 300ms debounce OK for search-as-you-type on mobile?",
    ],
  });

  // Todo, ready for an agent.
  const rate = await createItem(owner, {
    project: "APP",
    type: "improvement",
    title: "Rate-limit the login endpoint",
    status: "triaged",
    priority: "urgent",
    labels: ["auth", "backend"],
    description: "Return 429 after 10 attempts per minute per IP.",
  });
  await askQuestions(triager, {
    key: rate.key,
    questions: ["Per IP, or per account?"],
  });
  await answerQuestion(owner, {
    key: rate.key,
    question: 1,
    answer: "Both: 10/min per IP and 5/min per account.",
  });
  await moveItem(owner, { key: rate.key, to: "todo" });

  // In progress, claimed, with a stacked pair of PRs.
  const dark = await createItem(owner, {
    project: "APP",
    type: "feature",
    title: "Dark mode for the settings screens",
    status: "todo",
    priority: "medium",
    labels: ["frontend"],
    description: "Settings still render with a white background in dark mode.",
  });
  await claimItem(builder, { key: dark.key, start: true });
  await recordWork(builder, {
    key: dark.key,
    repo: "acme/app",
    branch: "dark-mode/tokens",
    pr: {
      number: 41,
      url: "https://github.com/acme/app/pull/41",
      title: "Add colour tokens for dark mode",
    },
    state: "open",
  });
  await recordWork(builder, {
    key: dark.key,
    repo: "acme/app",
    branch: "dark-mode/settings",
    state: "open",
    stackedOn: "#41",
  });
  await postProgress(builder, {
    key: dark.key,
    branch: "dark-mode/tokens",
    body: "Tokens added; replacing hard-coded colours in 14 components.",
  });
  await postProgress(builder, {
    key: dark.key,
    branch: "dark-mode/settings",
    body: "Settings pages converted. Checking contrast on the billing form.",
  });

  // In PR.
  const cache = await createItem(owner, {
    project: "APP",
    type: "improvement",
    title: "Cache the dashboard query",
    status: "todo",
    priority: "high",
    labels: ["performance", "backend"],
  });
  await claimItem(reviewer, { key: cache.key, start: true });
  await recordWork(reviewer, {
    key: cache.key,
    repo: "acme/app",
    branch: "cache-dashboard",
    pr: {
      number: 44,
      url: "https://github.com/acme/app/pull/44",
      title: "Cache dashboard aggregates for 60s",
    },
    state: "open",
  });
  await moveItem(reviewer, { key: cache.key, to: "in_pr" });
  await postProgress(reviewer, {
    key: cache.key,
    body: "PR #44 is up. p95 dropped from 820ms to 95ms locally.",
  });

  // In review, waiting on the owner.
  const signup = await createItem(owner, {
    project: "APP",
    type: "bug",
    title: "Signup email link expires too quickly",
    status: "todo",
    priority: "high",
    labels: ["auth"],
  });
  await claimItem(builder, { key: signup.key, start: true });
  await recordWork(builder, {
    key: signup.key,
    repo: "acme/app",
    branch: "fix/signup-expiry",
    pr: {
      number: 39,
      url: "https://github.com/acme/app/pull/39",
      title: "Extend signup links to 24h",
    },
    state: "open",
  });
  await moveItem(builder, { key: signup.key, to: "in_review" });
  await addComment(builder, {
    key: signup.key,
    body: "Ready for review. The link now lasts 24 hours and is single-use.",
  });

  // Live.
  const onboarding = await createItem(owner, {
    project: "APP",
    type: "feature",
    title: "Onboarding checklist",
    status: "todo",
    labels: ["frontend"],
  });
  await claimItem(reviewer, { key: onboarding.key, start: true });
  await recordWork(reviewer, {
    key: onboarding.key,
    repo: "acme/app",
    branch: "onboarding",
    pr: {
      number: 35,
      url: "https://github.com/acme/app/pull/35",
      title: "Onboarding checklist",
    },
    state: "merged",
  });
  await moveItem(reviewer, { key: onboarding.key, to: "live" });

  // Sub-items and a blocker.
  const sub = await createItem(owner, {
    project: "APP",
    type: "feature",
    title: "Highlight matches in search results",
    status: "triaged",
    parent: search.key,
  });
  await linkItems(owner, { from: search.key, to: sub.key, kind: "blocks" });
  await updateItem(owner, { key: sub.key, priority: "medium" });

  // On hold.
  const parked = await createItem(owner, {
    project: "APP",
    type: "feature",
    title: "Offline mode",
    status: "triaged",
  });
  await holdItem(owner, {
    key: parked.key,
    kind: "parked",
    reason: "Revisit after the sync engine rewrite",
  });
  const dup = await createItem(owner, {
    project: "APP",
    type: "bug",
    title: "Login page is slow",
  });
  await holdItem(owner, {
    key: dup.key,
    kind: "canceled",
    reason: "Same root cause",
    duplicateOf: cache.key,
  });

  await createItem(owner, {
    project: "WEB",
    type: "improvement",
    title: "Compress hero images",
    priority: "low",
  });
}

await main();
