import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { uploadLoop } from "../../src/lib/upload-loop";
import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";
import { TINY_PNG } from "./support/attachments";
import { MCP_URL, callTool, signInAgent } from "./support/agent";

const run = promisify(execFile);

/** Bytes that sniff as MP4. */
function mp4(size: number) {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index++) bytes[index] = index % 251;
  bytes.set([0, 0, 0, 0x18, ...new TextEncoder().encode("ftypisom")]);
  return bytes;
}

test("an agent attaches a screenshot and a recording over MCP (TT-13)", async ({
  page,
  browser,
}) => {
  const key = uniqueKey("UP");
  await createProject(page, key);
  const itemKey = await createItem(page, "Show the new flow");
  const client = await signInAgent(browser, page, "uploader");
  try {
    // A screenshot, as base64.
    const shot = await callTool(client, "attach_file", {
      key: itemKey,
      agent: "tt-x",
      filename: "screenshot.png",
      contentType: "image/png",
      data: Buffer.from(TINY_PNG).toString("base64"),
    });
    expect(shot.markdown).toBe(`![screenshot.png](${String(shot.url)})`);

    // A recording over 10 MB, through create_upload and the exact shell
    // loop it returns (dd + curl, 4 MB chunks). Every request stays under
    // the 10 MB body buffer Next.js applies while proxy runs.
    const bytes = mp4(12 * 1024 * 1024 + 123);
    const dir = await mkdtemp(path.join(tmpdir(), "tt13-"));
    await writeFile(path.join(dir, "demo.mp4"), bytes);
    const upload = await callTool(client, "create_upload", {
      key: itemKey,
      agent: "tt-x",
      filename: "demo.mp4",
      contentType: "video/mp4",
      size: bytes.length,
    });
    expect(upload.url).toBe(MCP_URL);
    const header = upload.header as { name: string; value: string };
    const script = uploadLoop({
      file: "demo.mp4",
      url: String(upload.url),
      token: header.value,
      chunkSize: Number(upload.chunkSize),
    });
    const { stdout } = await run("sh", ["-c", script], { cwd: dir });
    await rm(dir, { recursive: true, force: true });
    const lines = stdout.trim().split("\n");
    expect(lines).toHaveLength(4);
    const recording = JSON.parse(lines.at(-1) ?? "{}") as {
      done: boolean;
      url: string;
      size: number;
      markdown: string;
    };
    expect(recording.done).toBe(true);
    expect(recording.size).toBe(bytes.length);
    expect(recording.markdown).toBe(`[demo.mp4](${recording.url})`);

    // Finished: the token is dead.
    const again = await fetch(`${String(upload.url)}?offset=0`, {
      method: "PUT",
      headers: { [header.name]: header.value },
      body: bytes.slice(0, 100),
    });
    expect(again.status).toBe(404);

    // The owner gets the whole file back, byte for byte, and the history
    // says who sent it.
    const served = await page.request.get(recording.url);
    expect(served.status()).toBe(200);
    expect(Buffer.from(await served.body()).equals(Buffer.from(bytes))).toBe(
      true,
    );

    await page.goto(`/${itemKey}`);
    await expect(
      page.getByText(/tt-x\s+via uploader\s+attached screenshot\.png/),
    ).toBeVisible();
  } finally {
    await client.close();
  }
});
