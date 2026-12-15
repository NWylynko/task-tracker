import { randomBytes } from "node:crypto";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { revokeConnection } from "@/server/auth/agents/connections";
import { db } from "@/server/db/client";
import { attachmentUploads, attachments } from "@/server/db/schema";
import { listAttachments } from "@/server/domain/attachments";
import { resetEnvCache } from "@/server/env";
import { objectStore } from "@/server/storage/object-store";
import { RESOURCE, call, connectAgent } from "../support/agent-flow";
import { setupTestDatabase } from "../support/db";
import { DEV_S3 } from "../support/s3";

/**
 * TT-13: agents attach screenshots and recordings over MCP, with
 * attach_file (base64) and create_upload + PUT /mcp (upload token).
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
  content: { type: string; text?: string }[];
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

/** PUT to /mcp as an agent would: token in the header unless `url` has it. */
async function put(
  url: string,
  body: Uint8Array | ReadableStream<Uint8Array> | null,
  headers: Record<string, string> = {},
) {
  const response = await call(url, {
    method: "PUT",
    headers: { "cf-connecting-ip": freshIp(), ...headers },
    body,
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit);
  const json = (await response.json()) as Record<string, unknown>;
  return { status: response.status, json };
}

function sendWith(upload: Upload, extra: Record<string, string> = {}) {
  return {
    "x-upload-token": upload.header.value,
    "content-type": upload.contentType,
    ...extra,
  };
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

  it("refuses files over 5 MB with a pointer to create_upload", async () => {
    const big = file("png", 5 * 1024 * 1024 + 1);
    const result = await tool(alice, "attach_file", {
      key: itemKey,
      filename: "huge.png",
      contentType: "image/png",
      data: base64(big),
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/up to 5 MB/);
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

describe("create_upload and PUT /mcp", () => {
  it("uploads a recording with the header token, once", async () => {
    const mp4 = file("mp4", 300_000);
    const upload = await createUpload(alice, {
      agent: "tt-x",
      filename: "demo.mp4",
      contentType: "video/mp4",
      size: mp4.length,
    });
    expect(upload).toMatchObject({
      method: "PUT",
      url: RESOURCE,
      header: { name: "X-Upload-Token" },
      contentType: "video/mp4",
      size: 300_000,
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

    const first = await put(upload.url, chunked(mp4), sendWith(upload));
    expect(first.status).toBe(201);
    expect(first.json).toMatchObject({
      key: itemKey,
      filename: "demo.mp4",
      contentType: "video/mp4",
      kind: "video",
      size: 300_000,
    });
    expect(first.json.markdown).toBe(
      `[demo.mp4](/attachments/${String(first.json.id)})`,
    );
    const listed = await listAttachments(db(), itemKey);
    const saved = listed.find((a) => a.id === first.json.id);
    expect(saved).toMatchObject({
      uploadedBy: { kind: "agent", name: "tt-x" },
    });

    // Reused: refused, and nothing more is stored.
    const again = await put(upload.url, mp4, sendWith(upload));
    expect(again.status).toBe(404);
    expect(again.json.message).toMatch(/invalid, expired or already used/);
    expect((await listAttachments(db(), itemKey)).length).toBe(listed.length);
  });

  it("takes the token from the query string too, with a matching bearer", async () => {
    const png = file("png", 10_000);
    const upload = await createUpload(alice, {
      filename: "shot.png",
      contentType: "image/png",
      size: png.length,
    });
    const result = await put(upload.urlWithToken, png, {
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
    const result = await put(upload.url, png, sendWith(upload));
    expect(result.json).toMatchObject({ commentId: comment.id });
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
    const result = await put(upload.url, png, sendWith(upload));
    expect(result.status).toBe(404);
    expect(result.json.hint).toMatch(/create_upload again/);
  });

  it("refuses unknown and malformed tokens the same way", async () => {
    for (const token of ["x", "A".repeat(43), "../../etc/passwd"]) {
      const result = await put(RESOURCE, file("png", 100), {
        "x-upload-token": token,
      });
      expect(result.status).toBe(404);
    }
  });

  it("refuses another connection's bearer token, and keeps the URL usable", async () => {
    const png = file("png", 1_000);
    const upload = await createUpload(alice, {
      filename: "mine.png",
      contentType: "image/png",
      size: png.length,
    });
    const wrong = await put(
      upload.url,
      png,
      sendWith(upload, { authorization: `Bearer ${bob.accessToken}` }),
    );
    expect(wrong.status).toBe(403);
    expect(wrong.json.error).toBe("wrong_connection");

    const invalid = await put(
      upload.url,
      png,
      sendWith(upload, { authorization: "Bearer not-a-real-token-at-all" }),
    );
    expect(invalid.status).toBe(401);

    const right = await put(
      upload.url,
      png,
      sendWith(upload, { authorization: `Bearer ${alice.accessToken}` }),
    );
    expect(right.status).toBe(201);
  });

  it("stops working when the connection is revoked", async () => {
    const carol = await connect("bot-carol");
    const png = file("png", 1_000);
    const upload = await createUpload(carol, {
      filename: "gone.png",
      contentType: "image/png",
      size: png.length,
    });
    await revokeConnection(carol.connectionId);
    const result = await put(upload.url, png, sendWith(upload));
    expect(result.status).toBe(404);
  });

  it("lets exactly one of two concurrent PUTs use a token", async () => {
    const png = file("png", 50_000);
    const upload = await createUpload(alice, {
      filename: "race.png",
      contentType: "image/png",
      size: png.length,
    });
    const results = await Promise.all([
      put(upload.url, png, sendWith(upload)),
      put(upload.url, png, sendWith(upload)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 404]);
  });

  it("enforces the declared size and the limits", async () => {
    // Over the video limit: refused when asking for the URL.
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

    const png = file("png", 4_000);
    const upload = await createUpload(alice, {
      filename: "sized.png",
      contentType: "image/png",
      size: png.length,
    });

    // A Content-Length over the declared size: refused before reading, and
    // the URL still works.
    const declaredBigger = await put(
      upload.url,
      file("png", 5_000),
      sendWith(upload, { "content-length": "5000" }),
    );
    expect(declaredBigger.status).toBe(413);
    const declaredSmaller = await put(
      upload.url,
      file("png", 3_000),
      sendWith(upload, { "content-length": "3000" }),
    );
    expect(declaredSmaller.status).toBe(400);

    // More bytes than declared, without a Content-Length: cut off while
    // streaming, nothing saved, and the URL is used up.
    const before = (await listAttachments(db(), itemKey)).length;
    const streamedMore = await put(
      upload.url,
      chunked(file("png", 200_000), 1_000),
      sendWith(upload),
    );
    expect(streamedMore.status).toBe(413);
    expect(streamedMore.json.error).toBe("size_mismatch");
    expect((await listAttachments(db(), itemKey)).length).toBe(before);
    expect((await put(upload.url, png, sendWith(upload))).status).toBe(404);

    // Fewer bytes than declared.
    const short = await createUpload(alice, {
      filename: "short.png",
      contentType: "image/png",
      size: 4_000,
    });
    const streamedLess = await put(
      short.url,
      chunked(file("png", 3_000)),
      sendWith(short),
    );
    expect(streamedLess.status).toBe(400);
    expect(streamedLess.json.message).toMatch(/fewer bytes/);
    expect((await listAttachments(db(), itemKey)).length).toBe(before);
  });

  it("enforces the declared type", async () => {
    const html = await tool(alice, "create_upload", {
      key: itemKey,
      filename: "x.html",
      contentType: "text/html",
      size: 100,
    });
    expect(html.isError).toBe(true);
    expect(text(html)).toMatch(/Only PNG, JPEG, GIF and WebP/);

    const png = file("png", 1_000);
    const upload = await createUpload(alice, {
      filename: "t.png",
      contentType: "image/png",
      size: png.length,
    });
    const wrongHeader = await put(
      upload.url,
      png,
      sendWith(upload, { "content-type": "video/mp4" }),
    );
    expect(wrongHeader.status).toBe(415);

    // The bytes must be what was declared.
    const svg = await put(upload.url, file("svg", 1_000), sendWith(upload));
    expect(svg.status).toBe(400);
    expect(svg.json.message).toMatch(/Only PNG, JPEG/);
  });

  it("rate-limits by client address", async () => {
    const headers = {
      "cf-connecting-ip": "198.51.100.7",
      "x-upload-token": "x",
    };
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) {
      const response = await call(RESOURCE, {
        method: "PUT",
        headers,
        body: "x",
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 30).every((s) => s === 404)).toBe(true);
    expect(statuses[30]).toBe(429);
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
    const wrongHost = await call(upload.url, {
      method: "PUT",
      headers: { ...sendWith(upload), host: "evil.test" },
      body: png,
    });
    expect(wrongHost.status).toBe(403);
    const wrongOrigin = await call(upload.url, {
      method: "PUT",
      headers: { ...sendWith(upload), origin: "https://evil.test" },
      body: png,
    });
    expect(wrongOrigin.status).toBe(403);
    // Neither used the token up.
    expect((await put(upload.url, png, sendWith(upload))).status).toBe(201);
  });
});

describe("with storage off", () => {
  it("refuses both tools and pending uploads", async () => {
    const png = file("png", 1_000);
    const upload = await createUpload(alice, {
      filename: "off.png",
      contentType: "image/png",
      size: png.length,
    });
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

      const result = await put(upload.url, png, sendWith(upload));
      expect(result.status).toBe(503);
      expect(result.json.error).toBe("unavailable");
    } finally {
      setEnv(S3_ENV);
    }
  });
});
