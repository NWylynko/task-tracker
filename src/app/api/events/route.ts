import { getViewer } from "@/server/auth/session";
import { AccessDeniedError } from "@/server/auth/cloudflare-access";
import { logger } from "@/server/logger";
import { eventBroker } from "@/server/realtime/broker";

/** Keeps the stream alive through proxies (Cloudflare drops idle ones at 100s). */
const HEARTBEAT_MS = 25_000;

/**
 * Server-sent events: one `change` event per committed change, for the
 * browser to refresh what it shows. Payloads say what changed, never data.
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
      stop = () => {
        clearInterval(heartbeat);
        unsubscribe();
        stop = undefined;
      };
      request.signal.addEventListener("abort", () => {
        stop?.();
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      });
      // Reconnect after 3s if the stream drops; say hello so the client
      // knows the subscription is live.
      send("retry: 3000\nevent: ready\ndata: {}\n\n");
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
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
