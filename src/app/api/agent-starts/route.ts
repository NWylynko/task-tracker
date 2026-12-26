import { checkAgentStart } from "@/server/agent-starts/starts";
import { ownerRoute } from "@/server/auth/owner-route";
import { DomainError } from "@/server/domain/errors";

/**
 * Has the server ask how a ticket's start is going: JSON `{ key }`. An open
 * ticket sends this while one is under way, and hears of news as a live
 * update. It isn't a Server Action, because those wait for one another: a slow
 * starter would hold up the owner's next change.
 */
export function POST(request: Request) {
  return ownerRoute(request, async () => {
    let input: unknown;
    try {
      input = await request.json();
    } catch {
      throw new DomainError("invalid", "Send the ticket's key as JSON.");
    }
    await checkAgentStart(input);
    return { checked: true };
  });
}
