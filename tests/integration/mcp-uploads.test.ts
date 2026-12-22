import { randomBytes } from "node:crypto";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  inject,
  it,
} from "vitest";
import { UPLOAD_CHUNK_BYTES } from "@/lib/uploads";
import { revokeConnection } from "@/server/auth/agents/connections";
import { db } from "@/server/db/client";
import { attachmentUploads, attachments } from "@/server/db/schema";
import { listAttachments } from "@/server/domain/attachments";
import { resetEnvCache } from "@/server/env";
import {
  ATTACH_FILE_MAX_BYTES,
  INLINE_IMAGE_MAX_BYTES,
} from "@/server/mcp/tools";
import { objectStore } from "@/server/storage/object-store";
import { cancelUpload, openUploads } from "@/server/storage/upload-sessions";
import { RESOURCE, call, connectAgent } from "../support/agent-flow";
import { setupTestDatabase } from "../support/db";
import { DEV_S3 } from "../support/s3";

/**
 * TT-13: agents attach screenshots and recordings over MCP, with
 * attach_file (base64) and create_upload + chunked PUT /mcp (upload
 * token, fed into the upload sessions TT-12 added). TT-29: they read them
 * back with get_attachment, and get_item lists them.
 */

setupTestDatabase();

const S3_ENV = {
  S3_ENDPOINT: inject("s3Endpoint"),
  S3_BUCKET: "tracker-test",
  S3_ACCESS_KEY_ID: DEV_S3.accessKeyId,
  S3_SECRET_ACCESS_KEY: DEV_S3.secretAccessKey,
  S3_FORCE_PATH_STYLE: "true",
};
const S3_OFF = Object.fromEntries(
  Object.keys(S3_ENV).map((name) => [name, undefined]),
);

function setEnv(values: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
  resetEnvCache();
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Bytes that sniff as the given type. */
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

function base64(bytes: Uint8Array) {
  return Buffer.from(bytes).toString("base64");
}

/** A stream of small chunks, without a Content-Length. */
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

type ToolResult = {
  isError?: boolean;
  content: { type: string; text?: string; data?: string; mimeType?: string }[];
  structuredContent?: Record<string, unknown>;
};

type Agent = { client: Client; accessToken: string; connectionId: string };

const clients: Client[] = [];

async function connect(name: string): Promise<Agent> {
  const { accessToken } = await connectAgent(name);
  const client = new Client({ name: "upload-agent", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    fetch: (url, init) => call(url, init),
    requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
  });
  await client.connect(transport);
  // As real agents do: the client then validates structured content
  // against the listed output schemas (TT-5).
  await client.listTools();
  clients.push(client);
  const [row] = await db()
    .select({ id: sql<string>`id` })
    .from(sql`agent_connections`)
    .where(sql`name = ${name}`);
  return { client, accessToken, connectionId: row?.id ?? "" };
}

async function tool(
  agent: Agent,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  return (await agent.client.callTool({
    name,
    arguments: args,
  })) as ToolResult;
}

async function ok(
  agent: Agent,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = await tool(agent, name, args);
  if (result.isError) {
    throw new Error(`${name} failed: ${result.content[0]?.text ?? ""}`);
  }
  return result.structuredContent ?? {};
}

function text(result: ToolResult) {
  return result.content.map((part) => part.text ?? "").join("\n");
}

type Upload = {
  method: string;
  url: string;
  header: { name: string; value: string };
  urlWithToken: string;
  chunkSize: number;
  contentType: string;
  size: number;
  expiresAt: string;
  key: string;
  commentId: string | null;
  filename: string;
};

async function createUpload(agent: Agent, args: Record<string, unknown>) {
  return (await ok(agent, "create_upload", {
    key: itemKey,
    ...args,
  })) as Upload;
}

/** A distinct client address per call, so the rate limit stays out of it. */
function freshIp() {
  return `203.0.113.${String(randomBytes(1)[0] ?? 1)}-${randomBytes(4).toString("hex")}`;
}

type Put = { status: number; json: Record<string, unknown> };

/** One PUT to /mcp, as an agent sends a chunk. */
async function put(
  url: string,
  body: Uint8Array | ReadableStream<Uint8Array> | null,
  headers: Record<string, string> = {},
): Promise<Put> {
  const response = await call(url, {
    method: "PUT",
    headers: { "cf-connecting-ip": freshIp(), ...headers },
    body,
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit);
  const json = (await response.json()) as Record<string, unknown>;
  return { status: response.status, json };
}

/** Headers for one chunk: the token and the chunk's length. */
function chunkHeaders(
  upload: Upload,
  length: number,
  extra: Record<string, string> = {},
) {
  return {
    "x-upload-token": upload.header.value,
    "x-chunk-length": String(length),
    "content-type": "application/octet-stream",
    ...extra,
  };
}

/** PUTs one chunk of `bytes` at `offset`. */
function putChunkOf(
  upload: Upload,
  bytes: Uint8Array,
  offset: number,
  extra: Record<string, string> = {},
) {
  const part = bytes.subarray(offset, offset + upload.chunkSize);
  return put(
    `${upload.url}?offset=${String(offset)}`,
    part,
    chunkHeaders(upload, part.length, extra),
  );
}

/** Sends a whole file in chunks, in order; returns every response. */
async function sendFile(upload: Upload, bytes: Uint8Array) {
  const responses: Put[] = [];
  for (let offset = 0; offset < bytes.length; offset += upload.chunkSize) {
    const response = await putChunkOf(upload, bytes, offset);
    responses.push(response);
    if (response.status >= 300) break;
  }
  return responses;
}

/** Ends every upload session the tests left open (they're shared). */
async function closeSessions() {
  const rows = await db()
    .select({ sessionId: attachmentUploads.sessionId })
    .from(attachmentUploads);
  for (const row of rows) await cancelUpload(row.sessionId);
}

let itemKey = "";
let alice: Agent;
let bob: Agent;

beforeAll(async () => {
  setEnv(S3_ENV);
  alice = await connect("bot-alice");
  bob = await connect("bot-bob");
  await ok(alice, "manage_project", {
    action: "create",
    key: "UPL",
    name: "Uploads",
  });
  const item = await ok(alice, "create_item", {
    project: "UPL",
    title: "Show the new board",
    type: "feature",
  });
  itemKey = String(item.key);
});

afterAll(async () => {
  await Promise.all(clients.map((client) => client.close()));
  setEnv(S3_OFF);
});

describe("attach_file", () => {
  it("attaches a base64 screenshot and returns markdown to embed", async () => {
    const png = file("png", 2_000);
    const out = await ok(alice, "attach_file", {
      key: itemKey,
      agent: "tt-x",
      filename: "screenshot.png",
      contentType: "image/png",
      data: base64(png),
    });
    expect(out).toMatchObject({
      key: itemKey,
      commentId: null,
      filename: "screenshot.png",
      contentType: "image/png",
      kind: "image",
      size: 2_000,
    });
    expect(out.url).toBe(`/attachments/${String(out.id)}`);
    expect(out.markdown).toBe(
      `![screenshot.png](/attachments/${String(out.id)})`,
    );

    const [row] = await db()
      .select()
      .from(attachments)
      .where(eq(attachments.id, String(out.id)));
    expect(row).toMatchObject({
      uploaderKind: "agent",
      uploaderName: "tt-x",
      uploaderConnectionId: alice.connectionId,
    });
    const stored = await objectStore()?.get(row?.storageKey ?? "");
    expect(stored).toBeTruthy();

    // History: "tt-x via bot-alice attached screenshot.png".
    const history = await ok(alice, "get_history", {
      key: itemKey,
      include: ["activity"],
    });
    const entry = (
      history.entries as {
        kind?: string;
        actor?: string;
        via?: string | null;
        data?: { filename?: string };
      }[]
    ).find((e) => e.kind === "attachment_added");
    expect(entry).toMatchObject({
      actor: "tt-x",
      via: "bot-alice",
      data: { filename: "screenshot.png" },
    });
    const historyText = text(
      await tool(alice, "get_history", { key: itemKey, include: ["activity"] }),
    );
    expect(historyText).toMatch(
      /tt-x via bot-alice attachment_added .*screenshot\.png/,
    );
  });

  it("attaches to a discussion comment, sniffing the type when none is declared", async () => {
    const comment = await ok(alice, "add_comment", {
      key: itemKey,
      body: "Before and after:",
    });
    const out = await ok(alice, "attach_file", {
      key: itemKey,
      commentId: comment.id,
      filename: "after",
      data: `data:image/png;base64,${base64(file("png", 500))}`,
    });
    expect(out).toMatchObject({
      commentId: comment.id,
      filename: "after.png",
      contentType: "image/png",
    });
  });

  it("takes files up to ~2.9 MB and points larger ones at create_upload", async () => {
    expect(ATTACH_FILE_MAX_BYTES).toBe(3_047_424);
    const largest = await ok(alice, "attach_file", {
      key: itemKey,
      filename: "largest.png",
      data: base64(file("png", ATTACH_FILE_MAX_BYTES)),
    });
    expect(largest.size).toBe(ATTACH_FILE_MAX_BYTES);

    const big = file("png", ATTACH_FILE_MAX_BYTES + 1);
    const result = await tool(alice, "attach_file", {
      key: itemKey,
      filename: "huge.png",
      contentType: "image/png",
      data: base64(big),
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/up to 2\.9 MB/);
    expect(text(result)).toContain("create_upload");
  });

  it("refuses bad base64, unsupported types and lying content types", async () => {
    const garbage = await tool(alice, "attach_file", {
      key: itemKey,
      filename: "x.png",
      data: "not base64!",
    });
    expect(text(garbage)).toMatch(/not valid base64/);

    const svg = await tool(alice, "attach_file", {
      key: itemKey,
      filename: "x.svg",
      data: base64(file("svg", 200)),
    });
    expect(svg.isError).toBe(true);
    expect(text(svg)).toMatch(/Only PNG, JPEG, GIF and WebP/);

    const lying = await tool(alice, "attach_file", {
      key: itemKey,
      filename: "x.webp",
      contentType: "image/webp",
      data: base64(file("png", 200)),
    });
    expect(text(lying)).toMatch(/says it is image\/webp/);
  });

  it("enforces the image limit", async () => {
    setEnv({ ATTACHMENT_MAX_IMAGE_MB: "0.001" });
    try {
      const result = await tool(alice, "attach_file", {
        key: itemKey,
        filename: "x.png",
        data: base64(file("png", 2_000)),
      });
      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(/larger than the 1 KB limit for images/);
    } finally {
      setEnv({ ATTACHMENT_MAX_IMAGE_MB: undefined });
    }
  });
});

describe("create_upload and chunked PUT /mcp", () => {
  afterEach(closeSessions);

  it("uploads a recording in chunks with the header token, once", async () => {
    const video = file("mp4", 9 * 1024 * 1024);
    const upload = await createUpload(alice, {
      agent: "tt-x",
      filename: "demo.mp4",
      contentType: "video/mp4",
      size: video.length,
    });
    expect(upload).toMatchObject({
      method: "PUT",
      url: RESOURCE,
      header: { name: "X-Upload-Token" },
      chunkSize: UPLOAD_CHUNK_BYTES,
      contentType: "video/mp4",
      size: video.length,
      key: itemKey,
    });
    expect(upload.header.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(upload.urlWithToken).toBe(
      `${RESOURCE}?upload=${upload.header.value}`,
    );
    const ttl = Date.parse(upload.expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(9 * 60_000);
    expect(ttl).toBeLessThanOrEqual(10 * 60_000);

    // Only the hash is stored.
    const rows = await db().select().from(attachmentUploads);
    expect(JSON.stringify(rows)).not.toContain(upload.header.value);

    const responses = await sendFile(upload, video);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 201]);
    expect(responses[0]?.json).toEqual({
      done: false,
      received: UPLOAD_CHUNK_BYTES,
      nextOffset: UPLOAD_CHUNK_BYTES,
      size: video.length,
    });
    const last = responses[2]?.json ?? {};
    expect(last).toMatchObject({
      done: true,
      key: itemKey,
      filename: "demo.mp4",
      contentType: "video/mp4",
      kind: "video",
      size: video.length,
    });
    expect(last.markdown).toBe(`[demo.mp4](/attachments/${String(last.id)})`);
    const listed = await listAttachments(db(), itemKey);
    expect(listed.find((a) => a.id === last.id)).toMatchObject({
      uploadedBy: { kind: "agent", name: "tt-x" },
      size: video.length,
    });

    // Finished: the token is dead.
    const again = await putChunkOf(upload, video, 0);
    expect(again.status).toBe(404);
    expect(again.json.message).toMatch(/invalid, expired or finished/);
  });

  it("takes the token from the query string too, with a matching bearer", async () => {
    const png = file("png", 10_000);
    const upload = await createUpload(alice, {
      filename: "shot.png",
      contentType: "image/png",
      size: png.length,
    });
    const result = await put(`${upload.urlWithToken}&offset=0`, png, {
      authorization: `Bearer ${alice.accessToken}`,
      "content-length": String(png.length),
    });
    expect(result.status).toBe(201);
    expect(result.json.contentType).toBe("image/png");
  });

  it("attaches to a comment when asked", async () => {
    const comment = await ok(alice, "add_comment", {
      key: itemKey,
      body: "Recording:",
    });
    const png = file("png", 1_000);
    const upload = await createUpload(alice, {
      commentId: comment.id,
      filename: "c.png",
      contentType: "image/png",
      size: png.length,
    });
    expect(upload.commentId).toBe(comment.id);
    const [result] = await sendFile(upload, png);
    expect(result?.json).toMatchObject({ commentId: comment.id });
  });

  it("refuses expired tokens", async () => {
    const png = file("png", 1_000);
    const upload = await createUpload(alice, {
      filename: "late.png",
      contentType: "image/png",
      size: png.length,
    });
    await db()
      .update(attachmentUploads)
      .set({ expiresAt: sql`now() - interval '1 second'` });
    const result = await putChunkOf(upload, png, 0);
    expect(result.status).toBe(404);
    expect(result.json.hint).toMatch(/create_upload again/);
  });

  it("refuses unknown and malformed tokens the same way", async () => {
    for (const token of ["x", "A".repeat(43), "../../etc/passwd"]) {
      const result = await put(`${RESOURCE}?offset=0`, file("png", 100), {
        "x-upload-token": token,
        "x-chunk-length": "100",
      });
      expect(result.status).toBe(404);
    }
  });

  it("refuses another connection's bearer token, and keeps the upload usable", async () => {
    const png = file("png", 1_000);
    const upload = await createUpload(alice, {
      filename: "mine.png",
      contentType: "image/png",
      size: png.length,
    });
    const wrong = await putChunkOf(upload, png, 0, {
      authorization: `Bearer ${bob.accessToken}`,
    });
    expect(wrong.status).toBe(403);
    expect(wrong.json.error).toBe("wrong_connection");

    const invalid = await putChunkOf(upload, png, 0, {
      authorization: "Bearer not-a-real-token-at-all",
    });
    expect(invalid.status).toBe(401);

    const right = await putChunkOf(upload, png, 0, {
      authorization: `Bearer ${alice.accessToken}`,
    });
    expect(right.status).toBe(201);
  });

  it("stops working, and ends the upload, when the connection is revoked", async () => {
    const carol = await connect("bot-carol");
    const png = file("png", 1_000);
    const upload = await createUpload(carol, {
      filename: "gone.png",
      contentType: "image/png",
      size: png.length,
    });
    const open = await openUploads();
    await revokeConnection(carol.connectionId);
    const result = await putChunkOf(upload, png, 0);
    expect(result.status).toBe(404);
    expect(await openUploads()).toBe(open - 1);
  });

  it("ends the upload on out-of-order or damaged chunks", async () => {
    const video = file("mp4", 6 * 1024 * 1024);
    const upload = await createUpload(alice, {
      filename: "order.mp4",
      contentType: "video/mp4",
      size: video.length,
    });
    expect((await putChunkOf(upload, video, 0)).status).toBe(200);
    const skipped = await putChunkOf(upload, video, 0);
    expect(skipped.status).toBe(400);
    expect(skipped.json.message).toMatch(/out of order/);
    expect(skipped.json.hint).toMatch(/create_upload again/);
    expect((await putChunkOf(upload, video, UPLOAD_CHUNK_BYTES)).status).toBe(
      404,
    );

    // A chunk shorter than its X-Chunk-Length (cut off on the way).
    const short = await createUpload(alice, {
      filename: "short.mp4",
      contentType: "video/mp4",
      size: video.length,
    });
    const cut = await put(
      `${short.url}?offset=0`,
      chunked(video.subarray(0, 1_000_000)),
      chunkHeaders(short, UPLOAD_CHUNK_BYTES),
    );
    expect(cut.status).toBe(400);
    expect((await putChunkOf(short, video, 0)).status).toBe(404);
    const stored = await db()
      .select()
      .from(attachments)
      .where(eq(attachments.filename, "short.mp4"));
    expect(stored).toEqual([]);
  });

  it("refuses bad chunk framing before reading, keeping the upload", async () => {
    const video = file("mp4", 5 * 1024 * 1024);
    const upload = await createUpload(alice, {
      filename: "framing.mp4",
      contentType: "video/mp4",
      size: video.length,
    });
    const headers = chunkHeaders(upload, 10);
    const noOffset = await put(upload.url, video.subarray(0, 10), headers);
    expect(noOffset.status).toBe(400);
    const noLength = await put(`${upload.url}?offset=0`, null, {
      "x-upload-token": upload.header.value,
    });
    expect(noLength.status).toBe(411);
    const disagree = await put(
      `${upload.url}?offset=0`,
      video.subarray(0, 10),
      {
        ...headers,
        "content-length": "11",
      },
    );
    expect(disagree.status).toBe(400);
    const tooBig = await put(
      `${upload.url}?offset=0`,
      video.subarray(0, UPLOAD_CHUNK_BYTES + 1),
      chunkHeaders(upload, UPLOAD_CHUNK_BYTES + 1),
    );
    expect(tooBig.status).toBe(413);
    const pastEnd = await put(
      `${upload.url}?offset=${String(video.length - 5)}`,
      video.subarray(0, 10),
      headers,
    );
    expect(pastEnd.status).toBe(413);
    const wrongType = await putChunkOf(upload, video, 0, {
      "content-type": "image/png",
    });
    expect(wrongType.status).toBe(415);

    // None of that ended the upload.
    expect((await sendFile(upload, video)).map((r) => r.status)).toEqual([
      200, 201,
    ]);
  });

  it("refuses a second chunk while one is in flight, without ending the upload", async () => {
    const video = file("mp4", 5 * 1024 * 1024);
    const upload = await createUpload(alice, {
      filename: "busy.mp4",
      contentType: "video/mp4",
      size: video.length,
    });
    const first = video.subarray(0, UPLOAD_CHUNK_BYTES);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sent = false;
    const slow = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(first.subarray(0, 1_000));
          return;
        }
        await gate;
        controller.enqueue(first.subarray(1_000));
        controller.close();
      },
    });
    const inFlight = put(
      `${upload.url}?offset=0`,
      slow,
      chunkHeaders(upload, first.length),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const second = await putChunkOf(upload, video, 0);
    expect(second.status).toBe(409);
    release();
    expect((await inFlight).status).toBe(200);
    const rest = await putChunkOf(upload, video, UPLOAD_CHUNK_BYTES);
    expect(rest.status).toBe(201);
  });

  it("enforces the limits and the type", async () => {
    const tooBig = await tool(alice, "create_upload", {
      key: itemKey,
      filename: "long.mp4",
      contentType: "video/mp4",
      size: 100 * 1024 * 1024 + 1,
    });
    expect(tooBig.isError).toBe(true);
    expect(text(tooBig)).toMatch(/larger than the 100 MB limit for videos/);

    const imageTooBig = await tool(alice, "create_upload", {
      key: itemKey,
      filename: "big.png",
      contentType: "image/png",
      size: 10 * 1024 * 1024 + 1,
    });
    expect(text(imageTooBig)).toMatch(/limit for images/);

    const html = await tool(alice, "create_upload", {
      key: itemKey,
      filename: "x.html",
      contentType: "text/html",
      size: 100,
    });
    expect(html.isError).toBe(true);
    expect(text(html)).toMatch(/Only PNG, JPEG, GIF and WebP/);

    // The bytes must be what was declared.
    const svg = file("svg", 1_000);
    const upload = await createUpload(alice, {
      filename: "t.png",
      contentType: "image/png",
      size: svg.length,
    });
    const [refused] = await sendFile(upload, svg);
    expect(refused?.status).toBe(400);
    expect(refused?.json.message).toMatch(/Only PNG, JPEG/);
  });

  it("says when too many uploads are running", async () => {
    const opened: Upload[] = [];
    while ((await openUploads()) < 6) {
      opened.push(
        await createUpload(alice, {
          filename: "wait.mp4",
          contentType: "video/mp4",
          size: 1_000,
        }),
      );
    }
    const refused = await tool(alice, "create_upload", {
      key: itemKey,
      filename: "one-more.mp4",
      contentType: "video/mp4",
      size: 1_000,
    });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatch(/Too many uploads/);
    expect(text(refused)).toMatch(/call create_upload again/);
  });

  it("rate-limits by client address", async () => {
    const headers = {
      "cf-connecting-ip": "198.51.100.7",
      "x-upload-token": "x",
    };
    const statuses: number[] = [];
    for (let i = 0; i < 121; i++) {
      const response = await call(`${RESOURCE}?offset=0`, {
        method: "PUT",
        headers,
        body: "x",
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 120).every((s) => s === 404)).toBe(true);
    expect(statuses[120]).toBe(429);
  });
});

describe("the /mcp route", () => {
  it("only skips the bearer gate for PUT with an upload token", async () => {
    const post = await call(`${RESOURCE}?upload=x`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(post.status).toBe(401);
    const get = await call(`${RESOURCE}?upload=x`, { method: "GET" });
    expect(get.status).toBe(401);
    const del = await call(`${RESOURCE}?upload=x`, {
      method: "DELETE",
      headers: { "x-upload-token": "x" },
    });
    expect(del.status).toBe(401);

    const bare = await call(RESOURCE, { method: "PUT", body: "x" });
    expect(bare.status).toBe(405);
  });

  it("checks Host and Origin before anything else", async () => {
    const png = file("png", 1_000);
    const upload = await createUpload(alice, {
      filename: "host.png",
      contentType: "image/png",
      size: png.length,
    });
    const url = `${upload.url}?offset=0`;
    const wrongHost = await call(url, {
      method: "PUT",
      headers: { ...chunkHeaders(upload, png.length), host: "evil.test" },
      body: png,
    });
    expect(wrongHost.status).toBe(403);
    const wrongOrigin = await call(url, {
      method: "PUT",
      headers: {
        ...chunkHeaders(upload, png.length),
        origin: "https://evil.test",
      },
      body: png,
    });
    expect(wrongOrigin.status).toBe(403);
    // Neither ended the upload.
    expect((await putChunkOf(upload, png, 0)).status).toBe(201);
  });
});

describe("get_attachment", () => {
  afterEach(closeSessions);

  it("returns an image as image content with identical bytes and type", async () => {
    const png = file("png", 5_000);
    const attached = await ok(alice, "attach_file", {
      key: itemKey,
      filename: "board.png",
      data: base64(png),
    });
    const id = String(attached.id);

    const result = await tool(bob, "get_attachment", { id });
    expect(result.isError).toBeFalsy();
    const images = result.content.filter((part) => part.type === "image");
    expect(images).toEqual([
      { type: "image", data: base64(png), mimeType: "image/png" },
    ]);
    expect(Buffer.from(images[0]?.data ?? "", "base64").equals(png)).toBe(true);
    expect(result.structuredContent).toEqual({
      id,
      key: itemKey,
      commentId: null,
      filename: "board.png",
      contentType: "image/png",
      kind: "image",
      size: 5_000,
      url: `/attachments/${id}`,
      markdown: `![board.png](/attachments/${id})`,
      shown: true,
      note: null,
    });
    expect(text(result)).toContain("board.png");

    // The path from an embed works too, as agents find it in markdown.
    const byPath = await tool(bob, "get_attachment", {
      id: `/attachments/${id}`,
    });
    expect(byPath.content.find((part) => part.type === "image")?.data).toBe(
      base64(png),
    );
  });

  it("lists every attachment on get_item, including comments'", async () => {
    const comment = await ok(alice, "add_comment", {
      key: itemKey,
      body: "Here:",
    });
    const onComment = await ok(alice, "attach_file", {
      key: itemKey,
      commentId: comment.id,
      filename: "here.png",
      data: base64(file("png", 1_234)),
    });

    const result = await tool(bob, "get_item", { key: itemKey });
    const listed = (
      result.structuredContent?.attachments as Record<string, unknown>[]
    ).find((a) => a.id === onComment.id);
    expect(listed).toEqual({
      id: onComment.id,
      commentId: comment.id,
      filename: "here.png",
      contentType: "image/png",
      kind: "image",
      size: 1_234,
      uploadedBy: "bot-alice",
      createdAt: expect.any(String) as unknown,
    });
    expect(text(result)).toContain("## Attachments");
    expect(text(result)).toContain(
      `- \`${String(onComment.id)}\` here.png (image/png, 1 KB) on comment ${String(comment.id)}`,
    );
    expect(text(result)).toContain("get_attachment");
  });

  it("describes a video without streaming it", async () => {
    const video = file("mp4", 300_000);
    const upload = await createUpload(alice, {
      filename: "flow.mp4",
      contentType: "video/mp4",
      size: video.length,
    });
    const done = (await sendFile(upload, video)).at(-1)?.json ?? {};
    const result = await tool(bob, "get_attachment", { id: done.id });
    expect(result.isError).toBeFalsy();
    expect(result.content.map((part) => part.type)).toEqual(["text"]);
    expect(result.structuredContent).toMatchObject({
      id: done.id,
      kind: "video",
      contentType: "video/mp4",
      filename: "flow.mp4",
      size: video.length,
      shown: false,
    });
    expect(text(result)).toMatch(/flow\.mp4.*video\/mp4.*293 KB/);
    expect(text(result)).toMatch(/Videos can't be shown inline/);
  });

  it("describes an image over the inline cap instead of returning it", async () => {
    expect(INLINE_IMAGE_MAX_BYTES).toBe(3_932_160);
    const big = file("png", INLINE_IMAGE_MAX_BYTES + 1);
    const upload = await createUpload(alice, {
      filename: "huge.png",
      contentType: "image/png",
      size: big.length,
    });
    const done = (await sendFile(upload, big)).at(-1)?.json ?? {};
    const result = await tool(bob, "get_attachment", { id: done.id });
    expect(result.content.map((part) => part.type)).toEqual(["text"]);
    expect(result.structuredContent).toMatchObject({
      id: done.id,
      kind: "image",
      size: big.length,
      shown: false,
    });
    expect(text(result)).toMatch(/too large to show inline/);
    expect(text(result)).toMatch(/3\.8 MB limit/);

    // Exactly at the cap is shown.
    const largest = file("png", INLINE_IMAGE_MAX_BYTES);
    const atCap = await createUpload(alice, {
      filename: "largest.png",
      contentType: "image/png",
      size: largest.length,
    });
    const stored = (await sendFile(atCap, largest)).at(-1)?.json ?? {};
    const shown = await tool(bob, "get_attachment", { id: stored.id });
    expect(shown.content.find((part) => part.type === "image")?.data).toBe(
      base64(largest),
    );
  });

  it("says when there is no such attachment", async () => {
    for (const id of [
      "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
      "not-an-id",
      "/attachments/nope",
    ]) {
      const result = await tool(bob, "get_attachment", { id });
      expect(result.isError, id).toBe(true);
      expect(text(result)).toMatch(/Attachment was not found/);
      expect(text(result)).toContain("(not_found)");
    }
  });
});

describe("with storage off", () => {
  it("refuses both tools", async () => {
    const png = file("png", 1_000);
    setEnv(S3_OFF);
    try {
      const attach = await tool(alice, "attach_file", {
        key: itemKey,
        filename: "x.png",
        data: base64(png),
      });
      expect(attach.isError).toBe(true);
      expect(text(attach)).toMatch(/turned off/);
      expect(text(attach)).toContain("(unavailable)");

      const create = await tool(alice, "create_upload", {
        key: itemKey,
        filename: "x.png",
        contentType: "image/png",
        size: 100,
      });
      expect(text(create)).toMatch(/turned off/);
      expect(text(create)).toContain("(unavailable)");

      const read = await tool(alice, "get_attachment", {
        id: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
      });
      expect(text(read)).toMatch(/turned off/);
      expect(text(read)).toContain("(unavailable)");
    } finally {
      setEnv(S3_ENV);
    }
  });
});
