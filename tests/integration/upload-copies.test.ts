import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  inject,
  it,
  vi,
} from "vitest";
import { UPLOAD_CHUNK_BYTES } from "@/lib/uploads";
import { db } from "@/server/db/client";
import { uploadSessions } from "@/server/db/schema";
import { listAttachments } from "@/server/domain/attachments";
import { createItem } from "@/server/domain/items";
import { createProject } from "@/server/domain/projects";
import { resetEnvCache } from "@/server/env";
import { objectStore } from "@/server/storage/object-store";
import type * as uploadsModule from "@/server/storage/upload-sessions";
import { agent, owner } from "../support/actors";
import { setupTestDatabase } from "../support/db";
import { DEV_S3 } from "../support/s3";

/** TT-42: any copy of the app may get any request of an upload. */

setupTestDatabase();

const BUCKET = "tracker-test";
const S3_ENV = {
  S3_ENDPOINT: inject("s3Endpoint"),
  S3_BUCKET: BUCKET,
  S3_ACCESS_KEY_ID: DEV_S3.accessKeyId,
  S3_SECRET_ACCESS_KEY: DEV_S3.secretAccessKey,
  S3_FORCE_PATH_STYLE: "true",
};

type Uploads = typeof uploadsModule;
type Copy = <T>(work: (uploads: Uploads) => Promise<T>) => Promise<T>;

const globals = globalThis as unknown as Record<string, unknown>;
const ownState = () =>
  Object.keys(globals).filter(
    (name) => name.startsWith("__tracker") && name !== "__trackerDb",
  );

/**
 * Another copy of the app: its own modules and its own process-wide state,
 * sharing only the database and the storage.
 */
async function startCopy(): Promise<Copy> {
  vi.resetModules();
  const uploads = await import("@/server/storage/upload-sessions");
  let mine: Record<string, unknown> = {};
  return async (work) => {
    const others = Object.fromEntries(
      ownState().map((name) => [name, globals[name]]),
    );
    for (const name of ownState()) Reflect.deleteProperty(globals, name);
    Object.assign(globals, mine);
    try {
      return await work(uploads);
    } finally {
      mine = Object.fromEntries(
        ownState().map((name) => [name, globals[name]]),
      );
      for (const name of ownState()) Reflect.deleteProperty(globals, name);
      Object.assign(globals, others);
    }
  };
}

function png(size: number) {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index++) bytes[index] = index % 251;
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}

const streamed = (bytes: Uint8Array) =>
  new Blob([new Uint8Array(bytes)]).stream();

/** The chunks waiting in storage, of every upload. */
async function waiting(): Promise<string[]> {
  const client = new S3Client({
    endpoint: S3_ENV.S3_ENDPOINT,
    region: "us-east-1",
    forcePathStyle: true,
    credentials: {
      accessKeyId: DEV_S3.accessKeyId,
      secretAccessKey: DEV_S3.secretAccessKey,
    },
  });
  const { Contents = [] } = await client.send(
    new ListObjectsV2Command({ Bucket: BUCKET, Prefix: "uploads/" }),
  );
  return Contents.map((object) => object.Key ?? "").filter((key) =>
    started.some((id) => key.includes(id)),
  );
}

const FILE = png(UPLOAD_CHUNK_BYTES * 2 + 12_345);
const CHUNKS = [0, 1, 2].map((index) => ({
  offset: index * UPLOAD_CHUNK_BYTES,
  bytes: FILE.slice(
    index * UPLOAD_CHUNK_BYTES,
    (index + 1) * UPLOAD_CHUNK_BYTES,
  ),
}));

let key = "";
let first: Copy;
let second: Copy;
const started: string[] = [];

const start = (
  copy: Copy,
  actor: Parameters<Uploads["startUpload"]>[0] = owner,
) =>
  copy(async ({ startUpload }) => {
    const { uploadId } = await startUpload(actor, {
      key,
      filename: "shot.png",
      contentType: "image/png",
      size: FILE.length,
    });
    started.push(uploadId);
    return uploadId;
  });

const send = (copy: Copy, id: string, index: number) => {
  const chunk = CHUNKS[index];
  if (!chunk) throw new Error("no such chunk");
  return copy(({ putChunk }) =>
    putChunk(id, chunk.offset, chunk.bytes.length, streamed(chunk.bytes)),
  );
};

/** As if the last chunk came more than a minute ago. */
const goIdle = (id: string) =>
  db()
    .update(uploadSessions)
    .set({ touchedAt: sql`now() - interval '61 seconds'` })
    .where(eq(uploadSessions.id, id));

const GONE = { code: "not_found" };

beforeAll(async () => {
  Object.assign(process.env, S3_ENV);
  resetEnvCache();
  await createProject({ key: "TWO", name: "Two copies" });
  ({ key } = await createItem(owner, {
    project: "TWO",
    title: "Gets uploads",
    type: "bug",
  }));
  first = await startCopy();
  second = await startCopy();
});

afterAll(() => {
  for (const name of Object.keys(S3_ENV))
    Reflect.deleteProperty(process.env, name);
  resetEnvCache();
});

afterEach(async () => {
  // However an upload ended, nothing of it is left.
  expect(await waiting()).toEqual([]);
  expect(await db().$count(uploadSessions)).toBe(0);
});

describe("uploads with two copies of the app (TT-42)", () => {
  it("joins chunks that reached different copies", async () => {
    const id = await start(first, agent("shooter"));
    expect(await send(second, id, 0)).toMatchObject({ done: false });
    expect(await waiting()).toHaveLength(1);
    expect(await send(first, id, 1)).toMatchObject({ done: false });
    const result = await send(second, id, 2);
    if (!result.done) throw new Error("not done");
    const { attachment } = result;
    expect(attachment).toMatchObject({ key, size: FILE.length });
    const stored = await objectStore()?.get(`attachments/${attachment.id}`);
    if (!stored) throw new Error("not stored");
    const bytes = new Uint8Array(await new Response(stored).arrayBuffer());
    expect(Buffer.compare(bytes, FILE)).toBe(0);
    // It is from whoever started it.
    expect(
      (await listAttachments(db(), key)).find(({ id }) => id === attachment.id),
    ).toMatchObject({
      uploadedBy: { name: "shooter" },
    });
  });

  it("takes one chunk at a time, whichever copies they reach", async () => {
    const id = await start(first);
    const results = await Promise.allSettled([
      send(first, id, 0),
      send(second, id, 0),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    await second(({ cancelUpload }) => cancelUpload(id));
  });

  it("is canceled for every copy at once", async () => {
    const id = await start(first);
    await send(first, id, 0);
    await second(({ cancelUpload }) => cancelUpload(id));
    expect(await waiting()).toEqual([]);
    await expect(send(first, id, 1)).rejects.toMatchObject(GONE);
  });

  it("stores nothing when it is canceled while the last chunk is handled", async () => {
    const before = (await listAttachments(db(), key)).length;
    const id = await start(first);
    await send(first, id, 0);
    await send(second, id, 1);
    const chunk = CHUNKS[2];
    if (!chunk) throw new Error("no last chunk");
    // Canceled once this copy has begun to read the last chunk.
    const slow = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          await second(({ cancelUpload }) => cancelUpload(id));
          controller.enqueue(chunk.bytes);
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    await expect(
      first(({ putChunk }) =>
        putChunk(id, chunk.offset, chunk.bytes.length, slow),
      ),
    ).rejects.toMatchObject(GONE);
    expect(await listAttachments(db(), key)).toHaveLength(before);
  });

  it("goes idle after a minute, and any copy cleans up after it", async () => {
    const id = await start(first);
    await send(first, id, 0);
    await goIdle(id);
    await expect(send(second, id, 1)).rejects.toMatchObject(GONE);
    await second(({ sweepUploads }) => sweepUploads());
  });

  it("is cleaned up when its copy stopped in the middle of a chunk", async () => {
    const id = await start(first);
    await send(first, id, 0);
    // Stored the next chunk, then stopped before recording it.
    await db()
      .update(uploadSessions)
      .set({ busy: true })
      .where(eq(uploadSessions.id, id));
    await objectStore()?.put(
      `uploads/${id}/1`,
      streamed(new Uint8Array([1, 2, 3])),
      "application/octet-stream",
    );
    expect(await waiting()).toHaveLength(2);
    await goIdle(id);
    // The next upload anywhere sweeps it.
    const next = await start(second);
    expect(await waiting()).toEqual([]);
    await second(({ cancelUpload }) => cancelUpload(next));
  });
});
