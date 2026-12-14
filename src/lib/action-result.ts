export type ActionResult<T = undefined> =
  { ok: true; value: T } | { ok: false; error: string; code: string };
