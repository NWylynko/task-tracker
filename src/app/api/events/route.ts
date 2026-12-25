import { getViewer } from "@/server/auth/session";
import { AccessDeniedError } from "@/server/auth/cloudflare-access";
import { logger } from "@/server/logger";
import { eventBroker } from "@/server/realtime/broker";
import { changeMarker } from "@/server/realtime/change-marker";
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
    async start(controller) {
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
      // An abort before the listener was added doesn't call it.
      if (ended.aborted) {
        end();
        return;
      }
      // Asked only now that changes are being sent, so none falls in between.
      let marker: string;
      try {
        marker = await changeMarker();
      } catch (error) {
        logger.error({ err: error }, "could not read the change marker");
        stop();
        throw error;
      }
      // Reconnect after 3s if the stream drops; say hello so the client
      // knows the subscription is live, and whether its page missed anything.
      send(
        `retry: 3000\nevent: ready\ndata: ${JSON.stringify({ marker })}\n\n`,
      );
      logger.debug({ listeners: broker.size }, "event stream opened");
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
