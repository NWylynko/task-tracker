"use server";

import { refresh } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { startAgent } from "@/server/agent-starts/starts";
import { decideApproval, lookupApproval } from "@/server/auth/agents/approvals";
import { revokeConnection } from "@/server/auth/agents/connections";
import { getOwner, getViewer } from "@/server/auth/session";
import { db } from "@/server/db/client";
import type { OwnerActor } from "@/server/domain/actor";
import { deleteAttachment } from "@/server/domain/attachments";
import {
  addComment,
  deleteComment,
  editComment,
} from "@/server/domain/comments";
import { DomainError } from "@/server/domain/errors";
import {
  claimItem,
  createItem,
  holdItem,
  liftHold,
  moveItem,
  releaseItem,
  updateItem,
} from "@/server/domain/items";
import { createLabel, deleteLabel, updateLabel } from "@/server/domain/labels";
import { createProject, updateProject } from "@/server/domain/projects";
import { searchItems } from "@/server/domain/queries";
import { rankItem } from "@/server/domain/ranking";
import {
  answerQuestion,
  askQuestions,
  withdrawQuestion,
} from "@/server/domain/questions";
import { markLive } from "@/server/domain/ready-to-deploy";
import { addLink, removeLink } from "@/server/domain/links";
import { linkItems, unlinkItems } from "@/server/domain/relations";
import { logger } from "@/server/logger";

/**
 * Server Actions for the owner. Each verifies the Cloudflare Access identity
 * (getOwner, which refuses a reader), delegates to the domain layer, which
 * validates its input, and returns a result the client shows as a toast.
 */
function run<T>(
  work: (owner: OwnerActor) => Promise<T>,
  options: { refresh?: boolean } = {},
): Promise<ActionResult<T>> {
  return settle(async () => {
    const value = await work(await getOwner());
    if (options.refresh !== false) refresh();
    return value;
  });
}

/** For an action that only reads: open to a reader too. */
function runReadOnly<T>(work: () => Promise<T>): Promise<ActionResult<T>> {
  return settle(async () => {
    await getViewer();
    return work();
  });
}

async function settle<T>(work: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    if (error instanceof DomainError) {
      return { ok: false, error: error.describe(), code: error.code };
    }
    logger.error({ err: error }, "server action failed");
    return {
      ok: false,
      error: "Something went wrong. Try again.",
      code: "internal",
    };
  }
}

export async function createProjectAction(input: unknown) {
  return run(async () => {
    const project = await createProject(input);
    return { key: project.key };
  });
}

export async function updateProjectAction(input: unknown) {
  return run(async () => {
    const project = await updateProject(input);
    return { key: project.key };
  });
}

export async function createItemAction(input: unknown) {
  return run((owner) => createItem(owner, input));
}

export async function updateItemAction(input: unknown) {
  return run((owner) => updateItem(owner, input));
}

export async function moveItemAction(input: unknown) {
  return run((owner) => moveItem(owner, input));
}

export async function rankItemAction(input: unknown) {
  return run((owner) => rankItem(owner, input));
}

export async function markLiveAction(input: unknown) {
  return run((owner) => markLive(owner, input));
}

export async function holdItemAction(input: unknown) {
  return run((owner) => holdItem(owner, input));
}

export async function liftHoldAction(input: unknown) {
  return run((owner) => liftHold(owner, input));
}

export async function claimItemAction(input: unknown) {
  return run((owner) => claimItem(owner, input));
}

/** Its answer can hold a sign-in code for the owner: never log it. */
export async function startAgentAction(input: unknown) {
  return run((owner) => startAgent(owner, input));
}

export async function releaseItemAction(input: unknown) {
  return run((owner) => releaseItem(owner, input));
}

export async function askQuestionsAction(input: unknown) {
  return run((owner) => askQuestions(owner, input));
}

export async function answerQuestionAction(input: unknown) {
  return run((owner) => answerQuestion(owner, input));
}

export async function withdrawQuestionAction(input: unknown) {
  return run((owner) => withdrawQuestion(owner, input));
}

export async function linkItemsAction(input: unknown) {
  return run((owner) => linkItems(owner, input));
}

export async function unlinkItemsAction(input: unknown) {
  return run((owner) => unlinkItems(owner, input));
}

export async function addLinkAction(input: unknown) {
  return run((owner) => addLink(owner, input));
}

export async function removeLinkAction(input: unknown) {
  return run((owner) => removeLink(owner, input));
}

export async function addCommentAction(input: unknown) {
  return run((owner) => addComment(owner, input));
}

export async function editCommentAction(input: unknown) {
  return run((owner) => editComment(owner, input));
}

export async function deleteCommentAction(id: string) {
  return run((owner) => deleteComment(owner, id));
}

/** Removes an attachment and its file (owner only, as every action is). */
export async function deleteAttachmentAction(id: string) {
  return run((owner) => deleteAttachment(owner, id));
}

export async function createLabelAction(input: unknown) {
  return run(async () => {
    const label = await createLabel(input);
    return { name: label.name };
  });
}

export async function updateLabelAction(input: unknown) {
  return run(async () => {
    const label = await updateLabel(input);
    return { name: label.name };
  });
}

export async function deleteLabelAction(name: string) {
  return run(() => deleteLabel(name));
}

/** Quick search for the command palette and item pickers. */
export async function quickSearchAction(query: string) {
  return runReadOnly(async () => {
    const result = await searchItems(
      db(),
      { query: query.trim() || undefined, held: "include" },
      { limit: 12 },
    );
    return result.items.map((item) => ({
      key: item.key,
      title: item.title,
      status: item.status,
      type: item.type,
      held: item.hold?.kind ?? null,
    }));
  });
}

/* ------------------------------------------------------------ agents */

/** Settings → Agents: what a typed code would approve. */
export async function lookupAgentApprovalAction(code: string) {
  return run(
    async () => {
      const found = await lookupApproval({ code });
      return { ...found, expiresAt: found.expiresAt.toISOString() };
    },
    { refresh: false },
  );
}

export async function decideAgentApprovalAction(input: unknown) {
  return run(() => decideApproval(input));
}

export async function revokeAgentConnectionAction(id: string) {
  return run(() => revokeConnection(id));
}
