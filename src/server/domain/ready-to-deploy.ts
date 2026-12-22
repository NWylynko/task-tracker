import { z } from "zod";
import { db } from "@/server/db/client";
import type { OwnerActor } from "./actor";
import { DomainError } from "./errors";
import { itemKeySchema } from "./inputs";
import { moveItem } from "./items";
import { parseInput } from "./mutation";
import { searchItems } from "./queries";

const markLiveInput = z.object({
  keys: z.array(itemKeySchema).min(1).max(100),
});

export type MarkLiveResult = {
  moved: string[];
  failed: { key: string; reason: string }[];
};

/**
 * TT-7: the owner deployed, so these tickets are live. Each is moved on its
 * own (its own transaction and history entry), so one refusal doesn't stop
 * the rest. A ticket that stopped being ready since the owner saw the list
 * (its PR was reopened, say) is refused rather than moved.
 */
export async function markLive(
  owner: OwnerActor,
  raw: unknown,
): Promise<MarkLiveResult> {
  const { keys } = parseInput(markLiveInput, raw);
  const result: MarkLiveResult = { moved: [], failed: [] };
  for (const key of new Set(keys)) {
    try {
      const { items } = await searchItems(db(), {
        query: key,
        readyToDeploy: true,
      });
      if (!items.some((item) => item.key === key)) {
        throw new DomainError("conflict", `${key} is no longer ready.`);
      }
      await moveItem(owner, { key, to: "live", note: "deployed" });
      result.moved.push(key);
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      result.failed.push({ key, reason: error.describe() });
    }
  }
  return result;
}
