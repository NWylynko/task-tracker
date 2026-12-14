import type { AgentActor, OwnerActor } from "@/server/domain/actor";

export const owner: OwnerActor = {
  kind: "owner",
  name: "Owner",
  email: "owner@example.com",
};

export function agent(name: string): AgentActor {
  return { kind: "agent", name, connectionId: null, connectionName: null };
}

/** Asserts a promise rejects with a DomainError of the given code. */
export async function expectRefusal(
  promise: Promise<unknown>,
  code: string,
  message?: RegExp,
) {
  const { DomainError } = await import("@/server/domain/errors");
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    if (error.code !== code) {
      throw new Error(`expected ${code}, got ${error.code}: ${error.message}`);
    }
    if (message && !message.test(error.describe())) {
      throw new Error(
        `message "${error.describe()}" does not match ${String(message)}`,
      );
    }
    return error;
  }
  throw new Error(`expected a ${code} refusal, but it succeeded`);
}
