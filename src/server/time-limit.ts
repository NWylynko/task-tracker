import "server-only";
import vm from "node:vm";

const SLOT = Symbol.for("task-tracker.time-limit");
type Slots = Record<symbol, (() => unknown) | undefined>;

const script = new vm.Script(
  `globalThis[Symbol.for("task-tracker.time-limit")]()`,
);

/**
 * Runs synchronous code and stops it when it takes longer than `ms`, which
 * nothing else on the same thread can do: the timeout of `vm` also stops the
 * functions a script calls. Throws ERR_SCRIPT_EXECUTION_TIMEOUT then.
 * The code runs with full access; this limits time, it isn't a sandbox.
 */
export function withTimeLimit<T>(ms: number, work: () => T): T {
  const slots = globalThis as unknown as Slots;
  const outer = slots[SLOT];
  slots[SLOT] = work;
  try {
    return script.runInThisContext({ timeout: ms }) as T;
  } finally {
    slots[SLOT] = outer;
  }
}
