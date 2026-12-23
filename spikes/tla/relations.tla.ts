/**
 * TT-32 spike (never merged): link_items with kind "blocks", from
 * relations.ts, for two tickets and one call each way at the same time.
 * linkItems locks neither ticket before it looks for the reverse link.
 *
 *   check   SELECT the reverse row (committed rows only)
 *   insert  INSERT the row
 *   touch1  UPDATE the from ticket (row lock until commit)
 *   touch2  UPDATE the to ticket, then commit
 *
 * A deadlock is Postgres aborting one transaction (abort).
 */
type Call = "ab" | "ba";
type Phase = "idle" | "checked" | "inserted" | "touched";

let abBlocks = false;
let baBlocks = false;
let phaseAb: Phase = "idle";
let phaseBa: Phase = "idle";

const phase = (call: Call) => (call === "ab" ? phaseAb : phaseBa);
const setPhase = (call: Call, next: Phase) => {
  if (call === "ab") phaseAb = next;
  else phaseBa = next;
};
const other = (call: Call): Call => (call === "ab" ? "ba" : "ab");

export const check = (call: Call) => {
  if (phase(call) !== "idle") return;
  if (call === "ab" ? baBlocks || abBlocks : abBlocks || baBlocks) return;
  setPhase(call, "checked");
};

export const insert = (call: Call) => {
  if (phase(call) !== "checked") return;
  setPhase(call, "inserted");
};

/** Each call touches its own from ticket first, so these never conflict. */
export const touchFrom = (call: Call) => {
  if (phase(call) !== "inserted") return;
  // The other call's second touch commits with it, so only its first counts.
  setPhase(call, "touched");
};

export const touchToAndCommit = (call: Call) => {
  if (phase(call) !== "touched") return;
  if (phase(other(call)) === "touched") return; // waits for its row lock
  if (call === "ab") abBlocks = true;
  else baBlocks = true;
  setPhase(call, "idle");
};

export const abort = (call: Call) => {
  if (phase(call) !== "idle") setPhase(call, "idle");
};

export const neverMutual = () => !(abBlocks && baBlocks);
