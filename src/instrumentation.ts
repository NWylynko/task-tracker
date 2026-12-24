/** Next.js calls this once, before the server takes requests. */
export async function register() {
  // Next.js also builds this file for its Edge runtime, which has no signals.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { listenForStop } = await import("@/server/stopping");
    listenForStop();
  }
}
