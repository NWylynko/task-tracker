import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/events/route";
import type { TrackerEvent } from "@/server/domain/events";
import { createProject } from "@/server/domain/projects";
import { eventBroker } from "@/server/realtime/broker";
import { setupTestDatabase } from "../support/db";

// The route reads the Access token from the request headers.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const database = setupTestDatabase();

afterEach(async () => {
  await eventBroker().close();
});

async function read(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  until: (text: string) => boolean,
) {
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + 5000;
  while (!until(text)) {
    if (Date.now() > deadline) throw new Error(`timed out; got: ${text}`);
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text;
}

describe("event broker", () => {
  it("fans committed changes out to every subscriber", async () => {
    const broker = eventBroker();
    await broker.ready();
    const first: TrackerEvent[] = [];
    const second: TrackerEvent[] = [];
    const offFirst = broker.subscribe((event) => first.push(event));
    broker.subscribe((event) => second.push(event));

    await createProject({ key: "LIVE", name: "Live" });
    await vi.waitFor(() => {
      expect(first).toContainEqual({ type: "project", projectKey: "LIVE" });
      expect(second).toContainEqual({ type: "project", projectKey: "LIVE" });
    });

    offFirst();
    await createProject({ key: "LATER", name: "Later" });
    await vi.waitFor(() => {
      expect(second).toContainEqual({ type: "project", projectKey: "LATER" });
    });
    expect(first).not.toContainEqual({ type: "project", projectKey: "LATER" });
  });

  it("ignores malformed payloads and keeps going", async () => {
    const broker = eventBroker();
    await broker.ready();
    const received: TrackerEvent[] = [];
    broker.subscribe((event) => received.push(event));
    await database.sql`select pg_notify('tracker_events', 'not json')`;
    await database.sql`select pg_notify('tracker_events', ${JSON.stringify({ type: "labels" })})`;
    await vi.waitFor(() => {
      expect(received).toEqual([{ type: "labels" }]);
    });
  });
});

describe("GET /api/events", () => {
  it("streams a ready event, then changes as they commit", async () => {
    const controller = new AbortController();
    const response = await GET(
      new Request("http://tracker.test/api/events", {
        signal: controller.signal,
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const body = response.body;
    if (!body) throw new Error("no body");
    const reader = body.getReader();

    expect(
      await read(reader, (text) => text.includes("event: ready")),
    ).toContain("retry: 3000");

    await createProject({ key: "SSE", name: "Streamed" });
    const text = await read(reader, (chunk) => chunk.includes('"SSE"'));
    expect(text).toContain("event: change");
    expect(text).toContain(
      `data: ${JSON.stringify({ type: "project", projectKey: "SSE" })}`,
    );

    controller.abort();
    await vi.waitFor(() => {
      expect(eventBroker().size).toBe(0);
    });
  });
});
