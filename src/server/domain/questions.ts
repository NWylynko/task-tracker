import { and, eq } from "drizzle-orm";
import { questions } from "@/server/db/schema";
import { recordActivity } from "./activity";
import type { Actor } from "./actor";
import { DomainError, notFound } from "./errors";
import {
  answerQuestionInput,
  askQuestionsInput,
  withdrawQuestionInput,
} from "./inputs";
import { countOpenQuestions, lockItem, touchItem } from "./item-store";
import type { ItemRef } from "./items";
import { questionInternals } from "./items";
import { mutation, parseInput } from "./mutation";

/** Anyone may ask: questions don't change the ticket's state. */
export async function askQuestions(
  actor: Actor,
  raw: unknown,
): Promise<ItemRef & { numbers: number[]; openQuestions: number }> {
  const input = parseInput(askQuestionsInput, raw);
  return mutation(async (ctx) => {
    const item = await lockItem(ctx.tx, input.key);
    const numbers = await questionInternals.insertQuestions(
      ctx,
      actor,
      item,
      input.questions,
    );
    await touchItem(ctx.tx, item.id);
    return {
      key: item.key,
      projectKey: item.projectKey,
      numbers,
      openQuestions: await countOpenQuestions(ctx.tx, item.id),
    };
  });
}

async function lockQuestion(
  itemId: string,
  number: number,
  key: string,
  tx: Parameters<typeof lockItem>[0],
) {
  const [question] = await tx
    .select()
    .from(questions)
    .where(and(eq(questions.itemId, itemId), eq(questions.number, number)))
    .for("update");
  if (!question) {
    throw notFound(
      `Question Q${number} on ${key}`,
      "get_item lists the item's questions.",
    );
  }
  return question;
}

/**
 * Records the owner's answer. Agents may call this only to relay the owner's
 * own words (activity shows who relayed it).
 */
export async function answerQuestion(
  actor: Actor,
  raw: unknown,
): Promise<ItemRef & { number: number; openQuestions: number }> {
  const input = parseInput(answerQuestionInput, raw);
  return mutation(async (ctx) => {
    const item = await lockItem(ctx.tx, input.key);
    const question = await lockQuestion(
      item.id,
      input.question,
      item.key,
      ctx.tx,
    );
    if (question.withdrawnAt) {
      throw new DomainError(
        "conflict",
        `Q${question.number} on ${item.key} was withdrawn.`,
      );
    }
    const replacing = question.answer !== null;
    await ctx.tx
      .update(questions)
      .set({
        answer: input.answer,
        answeredByKind: actor.kind,
        answeredByName: actor.name,
        answeredAt: new Date(),
      })
      .where(eq(questions.id, question.id));
    await recordActivity(ctx.tx, item.id, actor, "question_answered", {
      number: question.number,
      answer: input.answer,
      ...(replacing ? { edited: true } : {}),
      ...(actor.kind === "agent" ? { relayed: true } : {}),
    });
    await touchItem(ctx.tx, item.id);
    ctx.emit({
      type: "item",
      projectKey: item.projectKey,
      itemKey: item.key,
      change: "questions",
    });
    ctx.emit({ type: "project", projectKey: item.projectKey });
    return {
      key: item.key,
      projectKey: item.projectKey,
      number: question.number,
      openQuestions: await countOpenQuestions(ctx.tx, item.id),
    };
  });
}

/** The asker (or the owner) withdraws a question that no longer applies. */
export async function withdrawQuestion(
  actor: Actor,
  raw: unknown,
): Promise<ItemRef & { number: number; openQuestions: number }> {
  const input = parseInput(withdrawQuestionInput, raw);
  return mutation(async (ctx) => {
    const item = await lockItem(ctx.tx, input.key);
    const question = await lockQuestion(
      item.id,
      input.question,
      item.key,
      ctx.tx,
    );
    if (question.answer !== null) {
      throw new DomainError(
        "conflict",
        `Q${question.number} on ${item.key} is already answered.`,
      );
    }
    if (question.withdrawnAt) {
      throw new DomainError(
        "no_change",
        `Q${question.number} on ${item.key} is already withdrawn.`,
      );
    }
    if (actor.kind === "agent" && question.askedByName !== actor.name) {
      throw new DomainError(
        "forbidden",
        `Q${question.number} on ${item.key} was asked by ${question.askedByName}; only they or the owner can withdraw it.`,
      );
    }
    await ctx.tx
      .update(questions)
      .set({
        withdrawnReason: input.reason,
        withdrawnByName: actor.name,
        withdrawnAt: new Date(),
      })
      .where(eq(questions.id, question.id));
    await recordActivity(ctx.tx, item.id, actor, "question_withdrawn", {
      number: question.number,
      reason: input.reason,
    });
    await touchItem(ctx.tx, item.id);
    ctx.emit({
      type: "item",
      projectKey: item.projectKey,
      itemKey: item.key,
      change: "questions",
    });
    ctx.emit({ type: "project", projectKey: item.projectKey });
    return {
      key: item.key,
      projectKey: item.projectKey,
      number: question.number,
      openQuestions: await countOpenQuestions(ctx.tx, item.id),
    };
  });
}
