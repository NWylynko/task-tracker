import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { activity, attachments } from "@/server/db/schema";
import {
  createAttachment,
  deleteAttachment,
  listAttachments,
} from "@/server/domain/attachments";
import { addComment, postProgress } from "@/server/domain/comments";
import { claimItem, createItem } from "@/server/domain/items";
import { createProject } from "@/server/domain/projects";
import { resetEnvCache } from "@/server/env";
import { objectStore } from "@/server/storage/object-store";
import { serveAttachment } from "@/server/storage/serve-attachment";
import { agent, expectRefusal, owner } from "../support/actors";
import { setupTestDatabase } from "../support/db";
import { DEV_S3 } from "../support/s3";

const database = setupTestDatabase();

const S3_ENV = {
  S3_ENDPOINT: inject("s3Endpoint"),
  S3_BUCKET: "tracker-test",
  S3_ACCESS_KEY_ID: DEV_S3.accessKeyId,
  S3_SECRET_ACCESS_KEY: DEV_S3.secretAccessKey,
  S3_FORCE_PATH_STYLE: "true",
};

function setEnv(values: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
  resetEnvCache();
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Bytes that sniff as the given type, padded with a recognisable pattern. */
function file(type: "png" | "mp4" | "svg", size: number) {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index++) bytes[index] = index % 251;
  const header =
    type === "png"
      ? PNG_SIGNATURE
      : type === "mp4"
        ? [0, 0, 0, 0x18, ...new TextEncoder().encode("ftypisom")]
        : [
            ...new TextEncoder().encode(
              '<svg xmlns="http://www.w3.org/2000/svg">',
            ),
          ];
  bytes.set(header);
  return bytes;
}

/** Splits bytes into a stream of small chunks, like a network upload. */
function chunked(bytes: Uint8Array, chunk = 64 * 1024) {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + chunk));
      offset += chunk;
    },
  });
}

function get(id: string, headers: Record<string, string> = {}) {
  return serveAttachment(
    new Request(`http://tracker.test/attachments/${id}`, { headers }),
    id,
  );
}

let itemKey = "";

beforeAll(async () => {
  setEnv(S3_ENV);
  await createProject({ key: "ATT", name: "Attachments" });
  ({ key: itemKey } = await createItem(owner, {
    project: "ATT",
    title: "Has attachments",
    type: "bug",
  }));
});

afterAll(() => {
  setEnv(
    Object.fromEntries(Object.keys(S3_ENV).map((name) => [name, undefined])),
  );
});

describe("uploading", () => {
  it("stores an image, records who attached it, and lists it", async () => {
    const bytes = file("png", 2048);
    const created = await createAttachment(agent("fixer-2"), {
      key: itemKey,
      filename: "screenshot.png",
      contentType: "image/png",
      body: bytes,
    });
    expect(created).toMatchObject({
      key: itemKey,
      url: `/attachments/${created.id}`,
      filename: "screenshot.png",
      contentType: "image/png",
      kind: "image",
      size: 2048,
      commentId: null,
      uploadedBy: { kind: "agent", name: "fixer-2" },
    });

    const listed = await listAttachments(database.db, itemKey);
    expect(listed.map((entry) => entry.id)).toContain(created.id);

    const [entry] = await database.db
      .select()
      .from(activity)
      .where(eq(activity.kind, "attachment_added"));
    expect(entry).toMatchObject({
      actorName: "fixer-2",
      data: { id: created.id, filename: "screenshot.png", size: 2048 },
    });

    const response = await get(created.id);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });

  it("takes the type from the bytes when none is declared", async () => {
    const created = await createAttachment(owner, {
      key: itemKey,
      filename: "clip",
      contentType: "application/octet-stream",
      body: file("mp4", 1000),
    });
    expect(created.contentType).toBe("video/mp4");
    expect(created.filename).toBe("clip.mp4");
  });

  it("refuses types other than images and videos, judged by the bytes", async () => {
    await expectRefusal(
      createAttachment(owner, {
        key: itemKey,
        filename: "logo.svg",
        contentType: "image/svg+xml",
        body: file("svg", 100),
      }),
      "invalid",
      /Only PNG, JPEG, GIF and WebP images and MP4 and WebM videos/,
    );
    // An SVG (or HTML) dressed up as a PNG.
    await expectRefusal(
      createAttachment(owner, {
        key: itemKey,
        filename: "innocent.png",
        contentType: "image/png",
        body: file("svg", 100),
      }),
      "invalid",
    );
    // Real PNG bytes declared as something else.
    await expectRefusal(
      createAttachment(owner, {
        key: itemKey,
        filename: "x.gif",
        contentType: "image/gif",
        body: file("png", 100),
      }),
      "invalid",
      /says it is image\/gif, but its contents are image\/png/,
    );
    await expectRefusal(
      createAttachment(owner, {
        key: itemKey,
        filename: "empty.png",
        contentType: "image/png",
        body: new Uint8Array(),
      }),
      "invalid",
      /empty/,
    );
  });

  it("makes file names safe to serve and save", async () => {
    const created = await createAttachment(owner, {
      key: itemKey,
      filename: '../../etc/"evil"\u0007.html',
      contentType: "image/png",
      body: file("png", 100),
    });
    expect(created.filename).toBe("evil.html.png");
  });

  it("enforces the size limits while streaming, and before when the size is declared", async () => {
    setEnv({ ATTACHMENT_MAX_IMAGE_MB: "0.01" }); // 10,485 bytes
    try {
      await expectRefusal(
        createAttachment(owner, {
          key: itemKey,
          filename: "big.png",
          body: chunked(file("png", 50_000), 4096),
        }),
        "invalid",
        /larger than the 10 KB limit for images/,
      );
      let read = 0;
      const neverRead = new ReadableStream<Uint8Array>(
        {
          pull() {
            read += 1;
            throw new Error("should not be read");
          },
        },
        { highWaterMark: 0 },
      );
      await expectRefusal(
        createAttachment(owner, {
          key: itemKey,
          filename: "huge.mp4",
          size: 200 * 1024 * 1024,
          body: neverRead,
        }),
        "invalid",
        /limit for videos/,
      );
      expect(read).toBe(0);
      const rows = await database.db
        .select()
        .from(attachments)
        .where(eq(attachments.filename, "big.png"));
      expect(rows).toEqual([]);
    } finally {
      setEnv({ ATTACHMENT_MAX_IMAGE_MB: undefined });
    }
  });

  it("attaches to discussion comments on the same item only", async () => {
    const comment = await addComment(owner, { key: itemKey, body: "See:" });
    const created = await createAttachment(owner, {
      key: itemKey,
      commentId: comment.id,
      filename: "a.png",
      body: file("png", 100),
    });
    expect(created.commentId).toBe(comment.id);

    const { key: other } = await createItem(owner, {
      project: "ATT",
      title: "Another",
      type: "bug",
    });
    await expectRefusal(
      createAttachment(owner, {
        key: other,
        commentId: comment.id,
        filename: "a.png",
        body: file("png", 100),
      }),
      "not_found",
    );

    await claimItem(agent("worker"), { key: other });
    const progress = await postProgress(agent("worker"), {
      key: other,
      body: "Working on it",
    });
    await expectRefusal(
      createAttachment(agent("worker"), {
        key: other,
        commentId: progress.id,
        filename: "a.png",
        body: file("png", 100),
      }),
      "invalid",
      /Progress updates can't have attachments/,
    );
  });
});

describe("serving", () => {
  it("streams with headers that keep the file inert", async () => {
    const created = await createAttachment(owner, {
      key: itemKey,
      filename: "Bildschirmfoto 2026 ü.png",
      body: file("png", 500),
    });
    const response = await get(created.id);
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "image/png",
      "content-length": "500",
      "x-content-type-options": "nosniff",
      "content-disposition":
        "inline; filename=\"Bildschirmfoto 2026 _.png\"; filename*=UTF-8''Bildschirmfoto%202026%20%C3%BC.png",
      "cache-control": "private, max-age=31536000, immutable",
      etag: `"${created.id}"`,
      "accept-ranges": "bytes",
    });
    expect(response.headers.get("location")).toBeNull();

    const cached = await get(created.id, {
      "if-none-match": `"${created.id}"`,
    });
    expect(cached.status).toBe(304);
    expect(cached.body).toBeNull();
  });

  it("serves byte ranges of a multipart-uploaded video", async () => {
    // Over the 5 MB part size, so the upload goes through multipart.
    const bytes = file("mp4", 12 * 1024 * 1024 + 123);
    const created = await createAttachment(owner, {
      key: itemKey,
      filename: "recording.mp4",
      contentType: "video/mp4",
      size: bytes.length,
      body: chunked(bytes),
    });
    expect(created.size).toBe(bytes.length);

    const first = await get(created.id, { range: "bytes=0-99" });
    expect(first.status).toBe(206);
    expect(first.headers.get("content-range")).toBe(
      `bytes 0-99/${String(bytes.length)}`,
    );
    expect(first.headers.get("content-length")).toBe("100");
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(
      bytes.slice(0, 100),
    );

    const middle = await get(created.id, { range: "bytes=6000000-6000009" });
    expect(new Uint8Array(await middle.arrayBuffer())).toEqual(
      bytes.slice(6_000_000, 6_000_010),
    );

    const tail = await get(created.id, { range: "bytes=-10" });
    expect(tail.status).toBe(206);
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(bytes.slice(-10));

    const beyond = await get(created.id, {
      range: `bytes=${String(bytes.length)}-`,
    });
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get("content-range")).toBe(
      `bytes */${String(bytes.length)}`,
    );

    const stale = await get(created.id, {
      range: "bytes=0-9",
      "if-range": '"something-else"',
    });
    expect(stale.status).toBe(200);
    await stale.body?.cancel();

    const head = await serveAttachment(
      new Request(`http://tracker.test/attachments/${created.id}`, {
        method: "HEAD",
      }),
      created.id,
      { head: true },
    );
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(bytes.length));
    expect(head.body).toBeNull();
  });

  it("answers 404 for unknown and malformed ids", async () => {
    expect((await get("01a276d9-0000-7000-8000-000000000000")).status).toBe(
      404,
    );
    expect((await get("../../etc/passwd")).status).toBe(404);
    expect((await get("x' OR 1=1 --")).status).toBe(404);
  });
});

describe("deleting", () => {
  it("is for the owner only and removes the bytes", async () => {
    const created = await createAttachment(owner, {
      key: itemKey,
      filename: "gone.png",
      body: file("png", 100),
    });
    await expectRefusal(
      deleteAttachment(agent("fixer-2"), created.id),
      "forbidden",
    );

    const [row] = await database.db
      .select({ storageKey: attachments.storageKey })
      .from(attachments)
      .where(eq(attachments.id, created.id));
    expect(row?.storageKey).toBe(`attachments/${created.id}`);

    await deleteAttachment(owner, created.id);
    expect((await get(created.id)).status).toBe(404);
    expect(await objectStore()?.get(`attachments/${created.id}`)).toBeNull();
    const removed = await database.db
      .select()
      .from(activity)
      .where(
        and(
          eq(activity.kind, "attachment_removed"),
          eq(activity.actorName, "Owner"),
        ),
      );
    expect(removed).toHaveLength(1);
    await expectRefusal(deleteAttachment(owner, created.id), "not_found");
  });
});

describe("with storage turned off", () => {
  it("refuses uploads and serves nothing, while the rest works", async () => {
    const created = await createAttachment(owner, {
      key: itemKey,
      filename: "before.png",
      body: file("png", 100),
    });
    setEnv(Object.fromEntries(Object.keys(S3_ENV).map((name) => [name, ""])));
    try {
      await expectRefusal(
        createAttachment(owner, {
          key: itemKey,
          filename: "after.png",
          body: file("png", 100),
        }),
        "unavailable",
        /turned off/,
      );
      const response = await get(created.id);
      expect(response.status).toBe(404);
      expect(await response.text()).toMatch(/turned off/);
      await addComment(owner, { key: itemKey, body: "Still works" });
      expect(await listAttachments(database.db, itemKey)).not.toHaveLength(0);
    } finally {
      setEnv(S3_ENV);
    }
  });
});
