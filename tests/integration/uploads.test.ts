import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { UPLOAD_CHUNK_BYTES } from "@/lib/uploads";
import { listAttachments } from "@/server/domain/attachments";
import { createItem } from "@/server/domain/items";
import { createProject } from "@/server/domain/projects";
import { db } from "@/server/db/client";
import { resetEnvCache } from "@/server/env";
import { objectStore } from "@/server/storage/object-store";
import {
  cancelUpload,
  openUploads,
  putChunk,
  startUpload,
} from "@/server/storage/upload-sessions";
import { expectRefusal, owner } from "../support/actors";
import { setupTestDatabase } from "../support/db";
import { DEV_S3 } from "../support/s3";

setupTestDatabase();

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

function png(size: number) {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index++) bytes[index] = index % 251;
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}

function stream(bytes: Uint8Array) {
  return new Blob([new Uint8Array(bytes)]).stream();
}

async function readAll(body: ReadableStream<Uint8Array>) {
  return new Uint8Array(await new Response(body).arrayBuffer());
}

/** Sends a file the way the browser does: chunk by chunk. */
async function upload(key: string, bytes: Uint8Array, filename = "shot.png") {
  const { uploadId, chunkSize } = await startUpload(owner, {
    key,
    filename,
    contentType: "image/png",
    size: bytes.length,
  });
  for (let offset = 0; ; offset += chunkSize) {
    const chunk = bytes.slice(offset, offset + chunkSize);
    const result = await putChunk(
      uploadId,
      offset,
      chunk.length,
      stream(chunk),
    );
    if (result.done) return result.attachment;
    expect(result.received).toBe(offset + chunk.length);
  }
}

let itemKey = "";

beforeAll(async () => {
  setEnv(S3_ENV);
  await createProject({ key: "UPL", name: "Uploads" });
  ({ key: itemKey } = await createItem(owner, {
    project: "UPL",
    title: "Gets uploads",
    type: "bug",
  }));
});

afterAll(() => {
  setEnv(
    Object.fromEntries(Object.keys(S3_ENV).map((key) => [key, undefined])),
  );
});

describe("chunked uploads", () => {
  it("stores a one-chunk file", async () => {
    const bytes = png(2_000);
    const attachment = await upload(itemKey, bytes);
    expect(attachment).toMatchObject({
      filename: "shot.png",
      kind: "image",
      size: 2_000,
      url: `/attachments/${attachment.id}`,
    });
    const stored = await objectStore()?.get(`attachments/${attachment.id}`);
    expect(stored).toBeTruthy();
    expect(await readAll(stored as ReadableStream<Uint8Array>)).toEqual(bytes);
    expect(await openUploads()).toBe(0);
  });

  it("joins several chunks into one file", async () => {
    const bytes = png(UPLOAD_CHUNK_BYTES * 2 + 12_345);
    const attachment = await upload(itemKey, bytes, "big.png");
    expect(attachment.size).toBe(bytes.length);
    const stored = await objectStore()?.get(`attachments/${attachment.id}`);
    expect(await readAll(stored as ReadableStream<Uint8Array>)).toEqual(bytes);
    const listed = await listAttachments(db(), itemKey);
    expect(listed.map((row) => row.id)).toContain(attachment.id);
  });

  it("refuses too-large and unsupported files before any bytes", async () => {
    await expectRefusal(
      startUpload(owner, {
        key: itemKey,
        filename: "huge.png",
        contentType: "image/png",
        size: 11 * 1024 * 1024,
      }),
      "invalid",
    );
    await expectRefusal(
      startUpload(owner, {
        key: itemKey,
        filename: "x.svg",
        contentType: "image/svg+xml",
        size: 100,
      }),
      "invalid",
    );
    await expectRefusal(
      startUpload(owner, {
        key: "UPL-999",
        filename: "a.png",
        contentType: "image/png",
        size: 100,
      }),
      "not_found",
    );
    expect(await openUploads()).toBe(0);
  });

  it("passes on createAttachment's refusal (contents aren't the declared type)", async () => {
    const { uploadId } = await startUpload(owner, {
      key: itemKey,
      filename: "fake.png",
      contentType: "image/png",
      size: 4_000,
    });
    const text = new TextEncoder()
      .encode("<html>".repeat(1_000))
      .slice(0, 4_000);
    await expectRefusal(
      putChunk(uploadId, 0, text.length, stream(text)),
      "invalid",
    );
    expect(await openUploads()).toBe(0);
  });

  it("refuses a chunk cut short on the way, and out-of-order chunks", async () => {
    const bytes = png(UPLOAD_CHUNK_BYTES + 10);
    const first = await startUpload(owner, {
      key: itemKey,
      filename: "a.png",
      contentType: "image/png",
      size: bytes.length,
    });
    const chunk = bytes.slice(0, UPLOAD_CHUNK_BYTES);
    // Declared a full chunk, but only part of it arrived.
    await expectRefusal(
      putChunk(first.uploadId, 0, chunk.length, stream(chunk.slice(0, 1_000))),
      "invalid",
    );
    await expectRefusal(
      putChunk(first.uploadId, 0, chunk.length, stream(chunk)),
      "not_found",
    );

    const second = await startUpload(owner, {
      key: itemKey,
      filename: "b.png",
      contentType: "image/png",
      size: bytes.length,
    });
    await expectRefusal(
      putChunk(second.uploadId, 5, 5, stream(bytes.slice(5, 10))),
      "invalid",
    );
    expect(await openUploads()).toBe(0);
  });

  it("can be canceled", async () => {
    const { uploadId } = await startUpload(owner, {
      key: itemKey,
      filename: "c.png",
      contentType: "image/png",
      size: 100,
    });
    await cancelUpload(uploadId);
    expect(await openUploads()).toBe(0);
    const bytes = png(100);
    await expectRefusal(putChunk(uploadId, 0, 100, stream(bytes)), "not_found");
  });

  it("is unavailable when storage is off", async () => {
    setEnv(
      Object.fromEntries(Object.keys(S3_ENV).map((key) => [key, undefined])),
    );
    try {
      await expectRefusal(
        startUpload(owner, {
          key: itemKey,
          filename: "a.png",
          contentType: "image/png",
          size: 100,
        }),
        "unavailable",
      );
    } finally {
      setEnv(S3_ENV);
    }
  });
});
