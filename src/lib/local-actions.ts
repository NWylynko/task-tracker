/**
 * Tracks this tab's own Server Actions. They refresh the page themselves, so
 * live updates hold off while one runs and briefly after, instead of
 * rendering twice or racing the navigation that often follows an action.
 */
const QUIET_MS = 1500;

let running = 0;
let quietUntil = 0;

export function actionStarted() {
  running += 1;
}

export function actionFinished() {
  running = Math.max(0, running - 1);
  quietUntil = Date.now() + QUIET_MS;
}

/** Milliseconds to wait before a live refresh; 0 when it can go now. */
export function liveRefreshDelay(): number {
  if (running > 0) return 250;
  return Math.max(0, quietUntil - Date.now());
}
