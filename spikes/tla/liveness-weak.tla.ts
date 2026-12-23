/**
 * TT-32 spike (never merged): a claimed Todo ticket is eventually a2's, if
 * (weak variant: expected to fail)
 * whoever has it releases it (@fair) and a2 keeps trying (@strongFair, since
 * a1 may claim it again in between). See liveness-weak for @fair alone.
 */
import { holdRefusal } from "@/server/domain/pipeline";

let claimedBy: "none" | "a1" | "a2" = "none";

const claimable = () =>
  claimedBy === "none" &&
  holdRefusal({
    key: "TT-1",
    status: "todo",
    holdKind: null,
    claimedBy: null,
    owner: false,
    openQuestions: 0,
  }) === null;

export const claimA1 = () => {
  if (claimable()) claimedBy = "a1";
};
/** @fair */
export const claimA2 = () => {
  if (claimable()) claimedBy = "a2";
};
/** @fair */
export const release = () => {
  claimedBy = "none";
};

const a2HasIt = () => claimedBy === "a2";

/** @leadsTo a2HasIt */
export const a1HasIt = () => claimedBy === "a1";
