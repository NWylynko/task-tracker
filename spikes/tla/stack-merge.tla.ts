/**
 * TT-32 spike (never merged): PR b is stacked on PR a, each on its own
 * ticket. Whatever happens to the tickets, once a merges some agent can still
 * record b as rebased. record_work asks only claimRefusal, not holdRefusal.
 */
import type { Actor } from "@/server/domain/actor";
import { claimRefusal } from "@/server/domain/pipeline";

type AgentName = "a1" | "a2";
type State = "open" | "merged" | "closed";

let stateA: State = "open";
let bOnA = true;
let bClaim: "none" | AgentName = "none";
let bHeld = false;

const agent = (name: AgentName): Actor => ({
  kind: "agent",
  name,
  connectionId: null,
  connectionName: null,
});
const refused = (who: AgentName) =>
  claimRefusal(
    {
      key: "TT-2",
      status: "in_pr",
      holdKind: bHeld ? "parked" : null,
      claimedBy: bClaim === "none" ? null : bClaim,
      owner: false,
      openQuestions: 0,
    },
    agent(who),
  ) !== null;

/** Any agent may change a recorded branch's state. */
export const setStateA = (next: State) => {
  stateA = next;
};
export const claimB = (who: AgentName) => {
  if (bHeld || bClaim !== "none") return;
  bClaim = who;
};
export const releaseB = () => {
  bClaim = "none";
};
export const holdB = (who: AgentName) => {
  if (refused(who) || bHeld) return;
  bClaim = "none";
  bHeld = true;
};
export const liftB = () => {
  bHeld = false;
};
export const restackB = (who: AgentName, onA: boolean) => {
  if (refused(who)) return;
  bOnA = onA;
};

export const canAlwaysRebase = () =>
  stateA !== "merged" || !bOnA || !refused("a1") || !refused("a2");
