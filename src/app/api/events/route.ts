import { getViewer } from "@/server/auth/session";
import { AccessDeniedError } from "@/server/auth/cloudflare-access";
import { logger } from "@/server/logger";
import { eventBroker } from "@/server/realtime/broker";
import { stoppingSignal } from "@/server/stopping";

/** Keeps the stream alive through proxies (Cloudflare drops idle ones at 100s). */
const HEARTBEAT_MS = 25_000;

/**
 * Server-sent events: one `change` event per committed change, for the
 * browser to refresh what it shows. Payloads say what changed, never data.
 * Ends when the server is told to stop; the browser reconnects to another.
 */
export async function GET(request: Request) {
  try {
    await getViewer();
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      return Response.json(
        { error: "forbidden", reason: error.message },
        { status: 403 },
      );
    }
    throw error;
  }

  const broker = eventBroker();
  try {
    await broker.ready();
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503 });
  }

  const ended = AbortSignal.any([request.signal, stoppingSignal()]);
  const encoder = new TextEncoder();
  let stop: (() => void) | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop?.();
        }
      };
      const unsubscribe = broker.subscribe((event) => {
        send(`event: change\ndata: ${JSON.stringify(event)}\n\n`);
      });
      const heartbeat = setInterval(() => {
        send(": ping\n\n");
      }, HEARTBEAT_MS);
      const end = () => {
        stop?.();
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      };
      stop = () => {
        clearInterval(heartbeat);
        unsubscribe();
        ended.removeEventListener("abort", end);
        stop = undefined;
      };
      ended.addEventListener("abort", end);
      // Reconnect after 3s if the stream drops; say hello so the client
      // knows the subscription is live.
      send("retry: 3000\nevent: ready\ndata: {}\n\n");
      logger.debug({ listeners: broker.size }, "event stream opened");
      // An abort before the listener was added doesn't call it.
      if (ended.aborted) end();
    },
    cancel() {
      stop?.();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      // Not kept for another request, so a stopping server needn't wait for it.
      connection: "close",
      "x-accel-buffering": "no",
    },
  });
}
