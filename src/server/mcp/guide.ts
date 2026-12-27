import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * The agent guide, skill/SKILL.md, served as /skill.md, the tracker://guide
 * resource, the get_guide tool and through the MCP Skills extension.
 * tests/unit/guide.test.ts fails when SKILL_VERSION and the file's version
 * disagree, or when a rule below is missing from the guide.
 */

export const SKILL_NAME = "task-tracker";
export const SKILL_VERSION = "1.18.0";

let cached: string | undefined;

/** SKILL.md, as committed (traced into the standalone build). */
export function readGuide(): string {
  cached ??= readFileSync(
    path.join(process.cwd(), "skill", "SKILL.md"),
    "utf8",
  );
  return cached;
}

/**
 * The server instructions agents get on initialize, one rule per line. Each
 * names the passage of SKILL.md (`guide`) that covers it in full, so the two
 * cannot drift apart.
 */
export const INSTRUCTION_RULES: readonly { rule: string; guide: string }[] = [
  {
    rule: "This is the owner's issue tracker. Agents own ticket state: nothing moves unless you move it, and there is no GitHub integration.",
    guide: "**Agents own ticket state**",
  },
  {
    rule: "Pipeline: backlog → triaged → todo → in_progress → in_pr → in_review → live. Moves may skip stages or go backwards; add a note saying why.",
    guide:
      "`backlog` → `triaged` → `todo` → `in_progress` → `in_pr` → `in_review` → `live`",
  },
  {
    rule: "Question gate: an item with unanswered questions can't move from backlog/triaged to todo or later. Ask only what blocks correct work: one decision per question, with options and your recommendation.",
    guide: "**The question gate:**",
  },
  {
    rule: "Pass your own stable name as `agent` on every write; claim_item requires it.",
    guide: "Pass your own name as `agent` on every write",
  },
  {
    rule: "Claim before you start (claim_item with start: true). One claim per ticket: never take another agent's claim. Release (release_item) when you stop.",
    guide: "**Claim before you start**",
  },
  {
    rule: "Pick up ready work with find_work. After losing context, resume with my_work.",
    guide: "**Resume with `my_work`**",
  },
  {
    rule: "Record each branch as soon as it exists and each PR as soon as it opens (record_work); keep its state and stackedOn current. If one branch finishes several tickets, record it on each of them.",
    guide: "record the **branch as soon as it exists**",
  },
  {
    rule: "Stacks can cross tickets: when a base PR merges, use get_stack and rebase what is stacked on it.",
    guide: "When a base PR merges:",
  },
  {
    rule: "Post short progress updates (post_progress, 1–3 lines) when you start, on each push or CI result, when the PR opens, after review, and at least every 30 minutes of active work. Use add_comment for discussion.",
    guide: "**at least every 30 minutes of active work**",
  },
  {
    rule: "When your ticket waits for something that isn't a ticket, say so in a few words with waitingFor (in post_progress or update_item), nothing private, and clear it with null once it is over.",
    guide: "**Say what your ticket waits for**",
  },
  {
    rule: "Park and Cancel are holds (hold_item / lift_hold): they freeze the stage, and held items can't be moved or claimed. Park your own claimed ticket when blocked outside the tracker; suggest cancels to the owner.",
    guide: "Park and Cancel are holds, not stages",
  },
  {
    rule: "Record every step only the owner can do (accounts, secrets, money, physical steps) as its own ticket: create_item with owner: true, then link_items to the ticket that needs it (blocks if it can't merge or go live without it, else related). Don't leave it as a note, and never write a secret's value. Don't work on the owner's tickets.",
    guide: "**Manual tasks are the owner's.**",
  },
  {
    rule: "Leave an owner's ticket ready only when the owner can do all of it right now. Otherwise link its blocker (blocks), or set waitingFor (a few words) or readyOn (a day). Set waitingFor too when the owner's part is done and an agent has to check it. Don't park a ticket for these reasons.",
    guide: "**Ready or later.**",
  },
  {
    rule: "answer_question only relays the owner's own words from the current conversation. Withdraw your own questions (withdraw_question) when you find the answer yourself.",
    guide: "**only to pass on the owner's own words",
  },
  {
    rule: "Every item includes its url and allowedMoves (each stage, ok or why not). Refusals explain the next step: act on them instead of retrying unchanged.",
    guide: "don't retry the same call unchanged",
  },
  {
    rule: "Read the full guide once with get_guide (or the tracker://guide resource) before working your first ticket.",
    guide: "# Working in the task tracker",
  },
];

export function serverInstructions(): string {
  return INSTRUCTION_RULES.map(({ rule }) => `- ${rule}`).join("\n");
}

/** The frontmatter `version` of a SKILL.md. */
export function guideVersion(markdown: string): string | null {
  const frontmatter = /^---\n([\s\S]*?)\n---/.exec(markdown)?.[1] ?? "";
  return /^version:\s*"?([^"\n]+)"?\s*$/m.exec(frontmatter)?.[1] ?? null;
}
