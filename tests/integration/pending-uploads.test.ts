import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { activity, attachments, items } from "@/server/db/schema";
import {
  createAttachment,
  deleteAttachment,
  listAttachments,
  readAttachment,
} from "@/server/domain/attachments";
import { createItem } from "@/server/domain/items";
import { createProject } from "@/server/domain/projects";
import { resetEnvCache } from "@/server/env";
import { objectStore } from "@/server/storage/object-store";
import {
  openUploads,
  putChunk,
  startUpload,
} from "@/server/storage/upload-sessions";
import { agent, expectRefusal, owner } from "../support/actors";
import { setupTestDatabase } from "../support/db";
import { DEV_S3 } from "../support/s3";

/** Uploads from the create-item dialog, made before their item exists. */

const database = setupTestDatabase();

const S3_ENV: Record<string, string> = {
  S3_ENDPOINT: inject("s3Endpoint"),
  S3_BUCKET: "tracker-test",
  S3_ACCESS_KEY_ID: DEV_S3.accessKeyId,
  S3_SECRET_ACCESS_KEY: DEV_S3.secretAccessKey,
  S3_FORCE_PATH_STYLE: "true",
};

const PNG = new Uint8Array(200);
PNG.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Uploads a file with no item, the way the create dialog does. */
async function uploadPending(filename = "shot.png") {
  const { uploadId } = await startUpload(owner, {
    filename,
    contentType: "image/png",
    size: PNG.length,
  });
  const result = await putChunk(
    uploadId,
    0,
    PNG.length,
    new Blob([PNG]).stream(),
  );
  if (!result.done) throw new Error("one chunk should finish the upload");
  return result.attachment;
}

function newItem(title: string, uploads?: string[], actor = owner) {
  return createItem(actor, {
    project: "PEN",
    title,
    type: "bug",
    ...(uploads ? { uploads } : {}),
  });
}

async function rowOf(id: string) {
  const [row] = await database.db
    .select()
    .from(attachments)
    .where(eq(attachments.id, id));
  return row;
}

async function age(id: string, interval: string) {
  await database.db
    .update(attachments)
    .set({ createdAt: sql`now() - ${interval}::interval` })
    .where(eq(attachments.id, id));
}

beforeAll(async () => {
  Object.assign(process.env, S3_ENV);
  resetEnvCache();
  await createProject({ key: "PEN", name: "Pending" });
});

afterAll(() => {
  for (const name of Object.keys(S3_ENV))
    Reflect.deleteProperty(process.env, name);
  resetEnvCache();
});

describe("uploads made before their item exists", () => {
  it("belong to no item until one is created with them", async () => {
    const used = await uploadPending("used.png");
    const unused = await uploadPending("unused.png");
    expect((await rowOf(used.id))?.itemId).toBeNull();

    const { key } = await newItem("Has a screenshot", [used.id]);
    const listed = await listAttachments(database.db, key);
    expect(listed.map((entry) => entry.filename)).toEqual(["used.png"]);
    expect((await rowOf(unused.id))?.itemId).toBeNull();

    const row = await rowOf(used.id);
    const history = await database.db
      .select({ kind: activity.kind, data: activity.data })
      .from(activity)
      .where(eq(activity.itemId, row?.itemId ?? ""));
    expect(history).toContainEqual({
      kind: "attachment_added",
      data: {
        id: used.id,
        filename: "used.png",
        contentType: "image/png",
        size: PNG.length,
      },
    });
  });

  it("attach once: a used, unknown or another item's file refuses the whole create", async () => {
    const taken = await uploadPending("taken.png");
    const fresh = await uploadPending("fresh.png");
    const first = await newItem("First", [taken.id]);
    const before = await database.db.$count(items);

    await expectRefusal(newItem("Thief", [fresh.id, taken.id]), "invalid");
    await expectRefusal(
      newItem("Unknown", ["019b0000-0000-7000-8000-000000000000"]),
      "invalid",
    );

    // Nothing was created, moved or half-attached.
    expect(await database.db.$count(items)).toBe(before);
    expect((await rowOf(fresh.id))?.itemId).toBeNull();
    const kept = await listAttachments(database.db, first.key);
    expect(kept.map((entry) => entry.id)).toEqual([taken.id]);
  });

  it("are the owner's only", async () => {
    const upload = await uploadPending();
    const fixer = agent("fixer-2");
    await expectRefusal(
      createItem(fixer, {
        project: "PEN",
        title: "Agent's",
        type: "bug",
        uploads: [upload.id],
      }),
      "forbidden",
    );
    await expectRefusal(
      createAttachment(fixer, { filename: "a.png", body: PNG }),
      "forbidden",
    );
    await expectRefusal(
      startUpload(fixer, {
        filename: "a.png",
        contentType: "image/png",
        size: PNG.length,
      }),
      "forbidden",
    );
    // Not readable over MCP either, and not deletable as if on an item.
    await expectRefusal(
      readAttachment(upload.id, { maxImageBytes: 1_000 }),
      "not_found",
    );
    await expectRefusal(deleteAttachment(owner, upload.id), "not_found");
    expect((await rowOf(upload.id))?.itemId).toBeNull();
  });

  it("keep the type and size checks, and can't name a comment", async () => {
    const start = (input: Record<string, unknown>) =>
      startUpload(owner, {
        filename: "a.png",
        contentType: "image/png",
        size: PNG.length,
        ...input,
      });
    await expectRefusal(start({ contentType: "image/svg+xml" }), "invalid");
    await expectRefusal(start({ size: 11 * 1024 * 1024 }), "invalid");
    await expectRefusal(
      start({ commentId: "019b0000-0000-7000-8000-000000000000" }),
      "invalid",
    );
    const html = new TextEncoder().encode("<html>".repeat(20));
    const { uploadId } = await start({ size: html.length });
    await expectRefusal(
      putChunk(uploadId, 0, html.length, new Blob([html]).stream()),
      "invalid",
    );
    expect(await openUploads()).toBe(0);
  });

  it("are removed a day after being abandoned, by the next upload", async () => {
    const abandoned = await uploadPending("abandoned.png");
    const recent = await uploadPending("recent.png");
    const attached = await uploadPending("attached.png");
    const { key } = await newItem("Keeps its file", [attached.id]);
    await age(abandoned.id, "25 hours");
    await age(recent.id, "23 hours");
    await age(attached.id, "25 hours");

    await createAttachment(agent("fixer-2"), {
      key,
      filename: "any.png",
      body: PNG,
    });

    expect(await rowOf(abandoned.id)).toBeUndefined();
    const store = objectStore();
    expect(await store?.get(`attachments/${abandoned.id}`)).toBeNull();
    expect(await rowOf(recent.id)).toBeDefined();
    expect(await store?.get(`attachments/${attached.id}`)).toBeTruthy();
    expect((await rowOf(attached.id))?.itemId).toBeTruthy();
    // Too late to use it.
    await expectRefusal(newItem("Late", [abandoned.id]), "invalid");
  });
});
