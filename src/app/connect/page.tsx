import type { Metadata } from "next";
import { Suspense } from "react";
import { ConnectFlow } from "@/components/connect/connect-flow";
import { Skeleton } from "@/components/ui/skeleton";

export const metadata: Metadata = { title: "Connect an agent" };

/**
 * Where an agent's sign-in lands (public: it opens on whatever device the
 * agent started from). It shows a code for the owner to approve in
 * Settings → Agents, then returns to the agent.
 */
export default function ConnectPage() {
  return (
    <main className="flex min-h-svh items-center justify-center p-4">
      <div className="w-full max-w-md">
        <Suspense fallback={<Skeleton className="h-72 w-full" />}>
          <ConnectFlow />
        </Suspense>
      </div>
    </main>
  );
}
