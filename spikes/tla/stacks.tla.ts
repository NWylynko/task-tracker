/**
 * TT-32 spike (never merged): record_work's stackedOn, from work.ts, with
 * concurrent transactions. Each branch is on its own ticket, so lockItem
 * doesn't serialise the calls. One call is split where another transaction
 * can run in between (READ COMMITTED):
 *
 *   begin   lock the branch's own record, SELECT ... FOR UPDATE; waits while
 *           another transaction holds it FOR KEY SHARE (see write)
 *   check   assertNoStackCycle: walk from the base over committed rows
 *   write   UPDATE stacked_on_id. Its foreign key takes FOR KEY SHARE on the
 *           base's row, so it waits while another transaction has that row
 *           FOR UPDATE
 *   commit  release the locks
 *
 * A deadlock is Postgres aborting one transaction (abort).
 */
type Branch = "a" | "b" | "c";
const BRANCHES: readonly Branch[] = ["a", "b", "c"];
type Base = "none" | Branch;
type Phase = "idle" | "begun" | "checked" | "written";

/** Committed stackedOn. */
let onA: Base = "none";
let onB: Base = "none";
let onC: Base = "none";
/** One transaction per branch: a second one waits for the first's lock. */
let phaseA: Phase = "idle";
let phaseB: Phase = "idle";
let phaseC: Phase = "idle";
/** What the running transaction is stacking its branch on. */
let wantA: Base = "none";
let wantB: Base = "none";
let wantC: Base = "none";

const on = (x: Branch): Base => (x === "a" ? onA : x === "b" ? onB : onC);
const phase = (x: Branch): Phase =>
  x === "a" ? phaseA : x === "b" ? phaseB : phaseC;
const want = (x: Branch): Base =>
  x === "a" ? wantA : x === "b" ? wantB : wantC;
const setPhase = (x: Branch, next: Phase) => {
  if (x === "a") phaseA = next;
  else if (x === "b") phaseB = next;
  else phaseC = next;
};
const setWant = (x: Branch, next: Base) => {
  if (x === "a") wantA = next;
  else if (x === "b") wantB = next;
  else wantC = next;
};

/** Whether walking down from `from` reaches `target` in committed rows. */
const reaches = (from: Base, target: Branch): boolean => {
  let current = from;
  for (let step = 0; step < 4; step += 1) {
    if (current === "none") return false;
    if (current === target) return true;
    current = on(current);
  }
  return false;
};

/** Another transaction's foreign key holds x FOR KEY SHARE until it commits. */
const sharedByAnother = (x: Branch): boolean =>
  BRANCHES.some((y) => y !== x && phase(y) === "written" && want(y) === x);

export const begin = (x: Branch, base: Base) => {
  if (phase(x) !== "idle" || base === x) return;
  if (sharedByAnother(x)) return;
  setPhase(x, "begun");
  setWant(x, base);
};

export const check = (x: Branch) => {
  if (phase(x) !== "begun") return;
  if (reaches(want(x), x)) {
    // "That would make the stack circular.": rolled back.
    setPhase(x, "idle");
    setWant(x, "none");
    return;
  }
  setPhase(x, "checked");
};

export const write = (x: Branch) => {
  if (phase(x) !== "checked") return;
  const base = want(x);
  // Unchanged foreign keys aren't checked, so they take no lock.
  if (base !== "none" && base !== on(x) && phase(base) !== "idle") return;
  setPhase(x, "written");
};

export const commit = (x: Branch) => {
  if (phase(x) !== "written") return;
  if (x === "a") onA = wantA;
  else if (x === "b") onB = wantB;
  else onC = wantC;
  setPhase(x, "idle");
  setWant(x, "none");
};

export const abort = (x: Branch) => {
  if (phase(x) === "idle") return;
  setPhase(x, "idle");
  setWant(x, "none");
};

export const noCycle = () =>
  !reaches(onA, "a") && !reaches(onB, "b") && !reaches(onC, "c");
