/** Who made a change. Every write records one. */
export type OwnerActor = {
  kind: "owner";
  name: string;
  email: string;
};

/**
 * Someone who can see everything the owner sees and change nothing: the
 * review agent, signed in with its Cloudflare service token. Not an Actor, so
 * no write accepts one.
 */
export type Reader = {
  kind: "reader";
  name: string;
};

/** Who is looking at the web app. */
export type Viewer = OwnerActor | Reader;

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
