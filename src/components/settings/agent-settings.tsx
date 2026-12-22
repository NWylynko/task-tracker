"use client";

import { BotIcon, KeyRoundIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import {
  decideAgentApprovalAction,
  lookupAgentApprovalAction,
  revokeAgentConnectionAction,
} from "@/app/(app)/actions";
import { RelativeTime } from "@/components/item-meta";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAction } from "@/lib/use-action";

export type ConnectionRow = {
  id: string;
  name: string;
  clientName: string;
  approvedAt: string;
  lastUsedAt: string | null;
  /** The agent names that wrote through it, last seen first. */
  agents: SeenAgentRow[];
};

type SeenAgentRow = {
  name: string;
  firstSeen: string;
  lastSeen: string;
  /** Not seen for 30 days. */
  older: boolean;
};

type Pending = {
  userCode: string;
  clientName: string;
  redirectHost: string;
  suggestedName: string;
};

/**
 * Approving an agent: type the code its sign-in page shows, check which
 * client it is and where it returns to, name the connection, then approve
 * or deny. There is deliberately no list of pending requests to click.
 */
export function ApproveAgent() {
  const { pending: busy, run } = useAction();
  const [code, setCode] = useState("");
  const [found, setFound] = useState<Pending | null>(null);
  const [name, setName] = useState("");

  async function lookUp() {
    const result = await run(() => lookupAgentApprovalAction(code));
    if (result) {
      setFound(result);
      setName(result.suggestedName);
    }
  }

  async function decide(decision: "approve" | "deny") {
    if (!found) return;
    const result = await run(
      () =>
        decideAgentApprovalAction(
          decision === "approve"
            ? { decision, code: found.userCode, name }
            : { decision, code: found.userCode },
        ),
      {
        success: (value) =>
          value.status === "approved"
            ? `Approved ${value.clientName} as ${value.name ?? "an agent"}.`
            : `Denied ${value.clientName}.`,
      },
    );
    if (result) {
      setFound(null);
      setCode("");
    }
  }

  if (!found) {
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void lookUp();
        }}
        className="flex flex-col gap-2 rounded-lg border p-4"
      >
        <Label htmlFor="agent-code">Connection code</Label>
        <p className="text-sm text-muted-foreground">
          When an agent connects, its sign-in page shows a code such as
          KQ7M-3XHP. Enter it here to approve the connection.
        </p>
        <div className="flex gap-2">
          <Input
            id="agent-code"
            value={code}
            onChange={(event) => {
              setCode(event.target.value);
            }}
            placeholder="XXXX-XXXX"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={12}
            className="max-w-48 font-mono tracking-widest uppercase"
          />
          <Button type="submit" disabled={busy || code.trim().length < 8}>
            <KeyRoundIcon className="size-4" aria-hidden /> Continue
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void decide("approve");
      }}
      className="flex flex-col gap-3 rounded-lg border p-4"
      aria-label="Approve connection"
    >
      <div className="text-sm">
        <p>
          <span className="font-medium">{found.clientName}</span> wants to use
          the tracker. After approval it returns to{" "}
          <span className="font-medium">{found.redirectHost}</span>.
        </p>
        <p className="text-muted-foreground">
          Code <span className="font-mono">{found.userCode}</span>. Approve only
          if you started this connection.
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="agent-name">Connection name</Label>
        <Input
          id="agent-name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
          maxLength={40}
          className="max-w-64"
        />
        <p className="text-xs text-muted-foreground">
          Shown in activity next to the agent&apos;s own name, e.g.
          &ldquo;fixer-2 via {name || "bot-3"}&rdquo;.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !name.trim()}>
          Approve
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => void decide("deny")}
        >
          Deny
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setFound(null);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Who acts through a connection: several agents can share one. */
function SeenAgents({ connection }: { connection: ConnectionRow }) {
  const recent = connection.agents.filter((agent) => !agent.older);
  const older = connection.agents.filter((agent) => agent.older);
  if (connection.agents.length === 0) return null;
  return (
    <div className="flex basis-full flex-col gap-1 pl-7">
      <SeenAgentList
        connectionId={connection.id}
        agents={recent}
        label={`Agents seen on ${connection.name}`}
      />
      {older.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
            {older.length} older
          </summary>
          <SeenAgentList
            connectionId={connection.id}
            agents={older}
            label={`Older agents seen on ${connection.name}`}
          />
        </details>
      ) : null}
    </div>
  );
}

function SeenAgentList({
  connectionId,
  agents,
  label,
}: {
  connectionId: string;
  agents: SeenAgentRow[];
  label: string;
}) {
  if (agents.length === 0) return null;
  return (
    <ul aria-label={label}>
      {agents.map((agent) => (
        <li
          key={agent.name}
          className="flex flex-wrap items-baseline justify-between gap-x-3 py-0.5"
        >
          <Link
            href={{
              pathname: `/settings/agents/${connectionId}`,
              query: { agent: agent.name },
            }}
            className="min-w-0 wrap-anywhere underline-offset-4 hover:underline"
          >
            {agent.name}
          </Link>
          <span className="text-xs text-muted-foreground">
            first seen <RelativeTime date={agent.firstSeen} /> · last seen{" "}
            <RelativeTime date={agent.lastSeen} />
          </span>
        </li>
      ))}
    </ul>
  );
}

export function AgentConnections({
  connections,
}: {
  connections: ConnectionRow[];
}) {
  const { pending, run } = useAction();
  if (connections.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">No agents connected yet.</p>
    );
  }
  return (
    <ul className="divide-y rounded-lg border" aria-label="Connected agents">
      {connections.map((connection) => (
        <li
          key={connection.id}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm"
        >
          <BotIcon className="size-4 text-muted-foreground" aria-hidden />
          <div className="min-w-0 flex-1 wrap-anywhere">
            <p className="font-medium">{connection.name}</p>
            <p className="text-muted-foreground">
              {connection.clientName} · approved{" "}
              <RelativeTime date={connection.approvedAt} /> ·{" "}
              {connection.lastUsedAt ? (
                <>
                  last used <RelativeTime date={connection.lastUsedAt} />
                </>
              ) : (
                "not used yet"
              )}
            </p>
          </div>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="sm" variant="outline" disabled={pending}>
                Revoke
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader className="wrap-anywhere">
                <AlertDialogTitle>Revoke {connection.name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  Its tokens stop working immediately. To use the tracker again,
                  the agent has to connect with a new code.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() =>
                    void run(() => revokeAgentConnectionAction(connection.id), {
                      success: `Revoked ${connection.name}.`,
                    })
                  }
                >
                  Revoke
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <SeenAgents connection={connection} />
        </li>
      ))}
    </ul>
  );
}
