import type postgres from "postgres";
import { sql } from "@/server/db/client";
import { EVENTS_CHANNEL, type TrackerEvent } from "@/server/domain/events";
import { logger } from "@/server/logger";

type Listener = (event: TrackerEvent) => void;

/**
 * Fans change notifications out to the open SSE streams in this process.
 * One LISTEN connection per database client, opened on first use; postgres.js
 * re-establishes it after a dropped connection.
 */
export class EventBroker {
  private readonly listeners = new Set<Listener>();
  private listening: Promise<postgres.ListenMeta> | undefined;

  constructor(private readonly client: postgres.Sql) {}

  /** Starts LISTEN if needed. Resolves once it is active. */
  async ready(): Promise<void> {
    this.listening ??= this.client
      .listen(EVENTS_CHANNEL, (payload) => {
        this.dispatch(payload);
      })
      .catch((error: unknown) => {
        // Let the next subscriber try again.
        this.listening = undefined;
        logger.error({ err: error }, "could not listen for change events");
        throw error;
      });
    await this.listening;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get size(): number {
    return this.listeners.size;
  }

  async close(): Promise<void> {
    const listening = this.listening;
    this.listening = undefined;
    this.listeners.clear();
    if (listening) await (await listening).unlisten();
  }

  private dispatch(payload: string) {
    let event: TrackerEvent;
    try {
      event = JSON.parse(payload) as TrackerEvent;
    } catch {
      logger.warn({ payload }, "ignored a malformed change event");
      return;
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        logger.error({ err: error }, "change event listener failed");
      }
    }
  }
}

// One broker per database client, kept across dev hot reloads.
const globalForBroker = globalThis as unknown as {
  __trackerBrokers?: WeakMap<postgres.Sql, EventBroker>;
};

export function eventBroker(): EventBroker {
  const client = sql();
  const brokers = (globalForBroker.__trackerBrokers ??= new WeakMap());
  let broker = brokers.get(client);
  if (!broker) {
    broker = new EventBroker(client);
    brokers.set(client, broker);
  }
  return broker;
}
