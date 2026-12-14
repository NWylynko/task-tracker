import { z } from "zod";
import { ConnectError, waitForApproval } from "@/server/auth/agents/approvals";
import { logger } from "@/server/logger";

const approvalId = z.uuid();

/**
 * Long-poll from /connect: answers when the owner approves or denies the
 * code, when it expires, or after 50 s (the page asks again). An approval
 * comes back with the URL that returns the agent its authorization code.
 */
export async function GET(request: Request) {
  const id = approvalId.safeParse(
    new URL(request.url).searchParams.get("approval"),
  );
  if (!id.success) {
    return Response.json(
      { error: "unknown_approval", message: "Unknown connection request." },
      { status: 404 },
    );
  }
  try {
    const result = await waitForApproval(id.data, request.signal);
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof ConnectError) {
      return Response.json(
        { error: error.code, message: error.message },
        { status: error.code === "unknown_approval" ? 404 : 500 },
      );
    }
    logger.error({ err: error }, "waiting for an agent approval failed");
    return Response.json(
      { error: "server_error", message: "Something went wrong. Try again." },
      { status: 500 },
    );
  }
}
