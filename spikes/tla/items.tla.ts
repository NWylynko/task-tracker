/**
 * TT-32 spike (never merged): one ticket, two agents and the owner, two
 * questions, every order of calls. The rules are imported from pipeline.ts.
 * The effects mirror items.ts and questions.ts; each action is atomic because
 * the real calls take the item's row FOR UPDATE first (lockItem).
 */
import type { Actor } from "@/server/domain/actor";
import {
  allowedMoves,
  checkMove,
  claimAfterMove,
  claimRefusal,
  holdRefusal,
  isBeforeTodo,
  STAGES,
  stageIndex,
  type ItemSnapshot,
} from "@/server/domain/pipeline";

type Status =
  | "backlog"
  | "triaged"
  | "todo"
  | "in_progress"
  | "in_pr"
  | "in_review"
  | "live";
type Who = "a1" | "a2" | "owner";
type AgentName = "a1" | "a2";
type Hold = "none" | "parked" | "canceled";
/** none, open (by its asker), answered or withdrawn. */
type Question = "none" | "a1" | "a2" | "owner" | "answered" | "withdrawn";
/** What the last successful call was (lastOp, lastWho), so step rules can name it. */
type Op =
  | "create"
  | "move"
  | "claim"
  | "release"
  | "forceRelease"
  | "hold"
  | "lift"
  | "ask"
  | "answer"
  | "withdraw"
  | "triage"
  | "setOwner";

let status: Status = "backlog";
let hold: Hold = "none";
let claimedBy: "none" | AgentName = "none";
let ownersOwn = false;
let q1: Question = "none";
let q2: Question = "none";
let lastOp: Op = "create";
let lastWho: Who = "owner";
let lastClaim = false;

const did = (op: Op, who: Who, claims = false) => {
  lastOp = op;
  lastWho = who;
  lastClaim = claims;
};

const actorOf = (who: Who): Actor =>
  who === "owner"
    ? { kind: "owner", name: "Owner", email: "owner@example.com" }
    : { kind: "agent", name: who, connectionId: null, connectionName: null };

const isOpen = (q: Question) => q === "a1" || q === "a2" || q === "owner";
const openCount = () => (isOpen(q1) ? 1 : 0) + (isOpen(q2) ? 1 : 0);

const snapshot = (): ItemSnapshot => ({
  key: "TT-1",
  status,
  holdKind: hold === "none" ? null : hold,
  claimedBy: claimedBy === "none" ? null : claimedBy,
  owner: ownersOwn,
  openQuestions: openCount(),
});

/** applyMove; false when refused (the caller's transaction rolls back). */
const applyMove = (who: Who, to: Status, claim: boolean): boolean => {
  const before = snapshot();
  if (checkMove(before, to, actorOf(who)) !== null) return false;
  const effect = claimAfterMove(before, to, actorOf(who), claim);
  status = to;
  if (effect === "claim" && who !== "owner") claimedBy = who;
  else if (effect === "release") claimedBy = "none";
  return true;
};

export const move = (who: Who, to: Status, claim: boolean) => {
  if (applyMove(who, to, claim)) did("move", who, claim);
};

export const claim = (who: AgentName, start: boolean) => {
  if (holdRefusal(snapshot()) !== null) return;
  if (ownersOwn) return;
  if (claimedBy !== "none" && claimedBy !== who) return;
  if (start && stageIndex(status) < stageIndex("in_progress")) {
    // A refused move rolls the claim back too.
    if (
      checkMove(
        { ...snapshot(), claimedBy: who },
        "in_progress",
        actorOf(who),
      ) !== null
    )
      return;
    claimedBy = who;
    if (!applyMove(who, "in_progress", true)) return;
  } else {
    claimedBy = who;
  }
  did("claim", who, true);
};

export const release = (who: Who, force: boolean) => {
  if (claimedBy === "none") return;
  if (who !== "owner" && claimedBy !== who && !force) return;
  claimedBy = "none";
  did(force ? "forceRelease" : "release", who);
};

export const holdItem = (who: Who, kind: "parked" | "canceled") => {
  if (claimRefusal(snapshot(), actorOf(who)) !== null) return;
  if (hold !== "none") return;
  claimedBy = "none";
  hold = kind;
  did("hold", who);
};

export const liftHold = (who: Who) => {
  if (claimRefusal(snapshot(), actorOf(who)) !== null) return;
  if (hold === "none") return;
  hold = "none";
  did("lift", who);
};

export const ask = (who: Who) => {
  if (q1 === "none") q1 = who;
  else if (q2 === "none") q2 = who;
  else return;
  did("ask", who);
};

export const answer = (who: Who, number: 1 | 2) => {
  const q = number === 1 ? q1 : q2;
  if (q === "none" || q === "withdrawn") return;
  if (number === 1) q1 = "answered";
  else q2 = "answered";
  did("answer", who);
};

export const withdraw = (who: Who, number: 1 | 2) => {
  const q = number === 1 ? q1 : q2;
  if (!isOpen(q)) return;
  if (who !== "owner" && q !== who) return;
  if (number === 1) q1 = "withdrawn";
  else q2 = "withdrawn";
  did("withdraw", who);
};

/** triage_item without its text edits: optionally one question, and ready. */
export const triage = (who: Who, withQuestion: boolean, ready: boolean) => {
  if (claimRefusal(snapshot(), actorOf(who)) !== null) return;
  if (holdRefusal(snapshot()) !== null) return;
  if (stageIndex(status) > stageIndex("triaged")) return;
  if (withQuestion) {
    if (q1 === "none") q1 = who;
    else if (q2 === "none") q2 = who;
    else return;
  }
  const target: Status = ready && openCount() === 0 ? "todo" : "triaged";
  if (status !== target) applyMove(who, target, true);
  did("triage", who);
};

/** update_item's owner flag (TT-35): taking it releases any claim. */
export const setOwnersOwn = (who: Who, next: boolean) => {
  if (claimRefusal(snapshot(), actorOf(who)) !== null) return;
  if (next === ownersOwn) return;
  ownersOwn = next;
  if (next) claimedBy = "none";
  did("setOwner", who);
};

/**
 * States that differ only in the last call are the same state. The step rules
 * still see each step's own last call (checked with mutate.sh).
 * @view
 */
export const view = () => ({ status, hold, claimedBy, ownersOwn, q1, q2 });

/* ------------------------------------------------------------ the rules */

type Before = {
  status: Status;
  hold: Hold;
  claimedBy: "none" | AgentName;
  ownersOwn: boolean;
  q1: Question;
  q2: Question;
};

export const heldIsUnclaimed = () => hold === "none" || claimedBy === "none";
export const ownersOwnIsUnclaimed = () => !ownersOwn || claimedBy === "none";

/** @always */
export const neverTakesOver = (before: Before) =>
  before.claimedBy === "none" ||
  claimedBy === before.claimedBy ||
  claimedBy === "none";

/** Another agent only ends a claim with force. @always */
export const onlyForceEndsOthersClaim = (before: Before) =>
  before.claimedBy === "none" ||
  claimedBy !== "none" ||
  lastWho === before.claimedBy ||
  lastWho === "owner" ||
  lastOp === "forceRelease";

/** @always */
export const heldNeverMovesOrClaims = (before: Before) =>
  before.hold === "none" || (status === before.status && claimedBy === "none");

/** @always */
export const questionGate = (before: Before) =>
  !(isOpen(before.q1) || isOpen(before.q2)) ||
  !isBeforeTodo(before.status) ||
  isBeforeTodo(status);

/** @always */
export const goingLiveReleases = (before: Before) =>
  before.status === "live" || status !== "live" || claimedBy === "none";

/** An agent's move of an unclaimed ticket to In Progress claims it. @always */
export const startingClaims = (before: Before) =>
  !(
    lastOp === "move" &&
    lastClaim &&
    lastWho !== "owner" &&
    before.status !== "in_progress" &&
    status === "in_progress" &&
    before.claimedBy === "none" &&
    !before.ownersOwn
  ) || claimedBy === lastWho;

export const allowedMovesAgree = () =>
  (["a1", "a2", "owner"] as const).every((who) => {
    const item = snapshot();
    const moves = allowedMoves(item, actorOf(who));
    return STAGES.every((stage) => {
      const listed = moves.find((m) => m.status === stage.status);
      return stage.status === status
        ? listed === undefined
        : listed !== undefined &&
            listed.ok ===
              (checkMove(item, stage.status, actorOf(who)) === null);
    });
  });
