/** Who made a change. Every write records one. */
export type OwnerActor = {
  kind: "owner";
  name: string;
  email: string;
};

export type AgentActor = {
  kind: "agent";
  /** The agent's own name, e.g. "fixer-2". */
  name: string;
  /** The approved OAuth connection it came through, if any. */
  connectionId: string | null;
  connectionName: string | null;
};

export type Actor = OwnerActor | AgentActor;

export function actorConnectionId(actor: Actor): string | null {
  return actor.kind === "agent" ? actor.connectionId : null;
}

/** "fixer-2 via bot-3", or the owner's name. */
export function describeActor(actor: Actor): string {
  if (actor.kind === "owner") return actor.name;
  return actor.connectionName && actor.connectionName !== actor.name
    ? `${actor.name} via ${actor.connectionName}`
    : actor.name;
}
