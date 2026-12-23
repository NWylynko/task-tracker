import { AccessDeniedError } from "@/server/auth/cloudflare-access";
import { getViewer } from "@/server/auth/session";
import { serveAttachment } from "@/server/storage/serve-attachment";

/**
 * An attachment's bytes, for the owner, or a reader viewing a ticket. Not a public path:
 * the proxy checks the Cloudflare Access token first and this checks it
 * again. Responses carry a sandboxing CSP (next.config.ts) so a file opened
 * on its own can never run script in the app's origin.
 */
async function handle(
  request: Request,
  context: RouteContext<"/attachments/[id]">,
  head: boolean,
) {
  try {
    await getViewer();
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      return new Response("Forbidden: sign in through Cloudflare Access.\n", {
        status: 403,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    throw error;
  }
  const { id } = await context.params;
  return serveAttachment(request, id, { head });
}

export function GET(
  request: Request,
  context: RouteContext<"/attachments/[id]">,
) {
  return handle(request, context, false);
}

export function HEAD(
  request: Request,
  context: RouteContext<"/attachments/[id]">,
) {
  return handle(request, context, true);
}
