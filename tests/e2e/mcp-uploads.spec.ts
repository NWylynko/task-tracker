import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";
import { TINY_PNG } from "./support/attachments";
import { MCP_URL, callTool, signInAgent } from "./support/agent";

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

    // A recording over 10 MB, through an upload URL. The real server and
    // proxy must pass the whole body through (Next.js truncates bodies it
    // buffers for proxy at 10 MB).
    const bytes = mp4(12 * 1024 * 1024);
    const upload = await callTool(client, "create_upload", {
      key: itemKey,
      agent: "tt-x",
      filename: "demo.mp4",
      contentType: "video/mp4",
      size: bytes.length,
    });
    expect(upload.url).toBe(MCP_URL);
    const header = upload.header as { name: string; value: string };
    const put = await fetch(String(upload.url), {
      method: "PUT",
      headers: { [header.name]: header.value, "content-type": "video/mp4" },
      body: bytes,
    });
    expect(put.status).toBe(201);
    const recording = (await put.json()) as { url: string; size: number };
    expect(recording.size).toBe(bytes.length);

    // Used once: a second PUT is refused.
    const again = await fetch(String(upload.url), {
      method: "PUT",
      headers: { [header.name]: header.value },
      body: bytes.slice(0, 100),
    });
    expect(again.status).toBe(404);

    // The owner gets the whole file back, and the history says who sent it.
    const served = await page.request.get(recording.url);
    expect(served.status()).toBe(200);
    expect((await served.body()).length).toBe(bytes.length);

    await page.goto(`/${itemKey}`);
    await expect(
      page.getByText(/tt-x\s+via uploader\s+attached screenshot\.png/),
    ).toBeVisible();
  } finally {
    await client.close();
  }
});
