import { z } from "zod";
import { ConnectError, createApproval } from "@/server/auth/agents/approvals";
import { clientIp, createRateLimiter } from "@/server/auth/agents/rate-limit";
import { logger } from "@/server/logger";

const limited = createRateLimiter({ max: 30, windowMs: 60_000 });
const body = z.object({ query: z.string().min(1).max(8192) });

/** Creates the code /connect shows for the request it was sent with. */
export async function POST(request: Request) {
  if (limited(clientIp(request))) {
    return Response.json(
      { error: "rate_limited", message: "Too many requests. Wait a minute." },
      { status: 429, headers: { "retry-after": "60" } },
    );
  }
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json(
      { error: "invalid_request", message: "Missing the sign-in request." },
      { status: 400 },
    );
  }
  try {
    const approval = await createApproval(parsed.data.query);
    return Response.json(approval, {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    if (error instanceof ConnectError) {
      return Response.json(
        { error: error.code, message: error.message },
        { status: 400 },
      );
    }
    logger.error({ err: error }, "creating an agent approval failed");
    return Response.json(
      { error: "server_error", message: "Something went wrong. Try again." },
      { status: 500 },
    );
  }
}
