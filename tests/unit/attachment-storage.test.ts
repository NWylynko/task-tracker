import { describe, expect, it } from "vitest";
import { sanitiseFilename } from "@/server/domain/attachments";
import {
  contentDisposition,
  matchesEtag,
  parseRange,
} from "@/server/storage/http";
import { sniffContentType } from "@/server/storage/sniff";
import {
  TooLargeError,
  limitBytes,
  peek,
  toStream,
} from "@/server/storage/streams";

const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(
    parts.flatMap((part) =>
      typeof part === "string" ? [...new TextEncoder().encode(part)] : part,
    ),
  );

describe("sniffContentType", () => {
  it("recognises the accepted formats by their first bytes", () => {
    expect(
      sniffContentType(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe("image/png");
    expect(sniffContentType(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe(
      "image/jpeg",
    );
    expect(sniffContentType(bytes("GIF89a"))).toBe("image/gif");
    expect(sniffContentType(bytes("GIF87a"))).toBe("image/gif");
    expect(sniffContentType(bytes("RIFF", [1, 2, 3, 4], "WEBPVP8 "))).toBe(
      "image/webp",
    );
    expect(sniffContentType(bytes([0, 0, 0, 0x20], "ftypisom"))).toBe(
      "video/mp4",
    );
    expect(
      sniffContentType(
        bytes(
          [0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01],
          [0x42, 0x82, 0x84],
          "webm",
        ),
      ),
    ).toBe("video/webm");
  });

  it("refuses everything else, including formats that can run script", () => {
    for (const sample of [
      bytes('<svg xmlns="http://www.w3.org/2000/svg">'),
      bytes("<!DOCTYPE html><script>"),
      bytes("%PDF-1.7"),
      bytes("RIFF", [1, 2, 3, 4], "WAVE"),
      bytes([0, 0, 0, 0x14], "ftypqt  "),
      bytes([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x88], "matroska"),
      bytes([0x89, 0x50, 0x4e]),
      new Uint8Array(),
    ]) {
      expect(sniffContentType(sample)).toBeNull();
    }
  });
});

describe("parseRange", () => {
  it("parses one range, clamped to the size", () => {
    expect(parseRange("bytes=0-99", 1000)).toEqual({
      kind: "partial",
      start: 0,
      end: 99,
    });
    expect(parseRange("bytes=900-", 1000)).toEqual({
      kind: "partial",
      start: 900,
      end: 999,
    });
    expect(parseRange("bytes=990-5000", 1000)).toEqual({
      kind: "partial",
      start: 990,
      end: 999,
    });
    expect(parseRange("bytes=-100", 1000)).toEqual({
      kind: "partial",
      start: 900,
      end: 999,
    });
    expect(parseRange("bytes=-5000", 1000)).toEqual({
      kind: "partial",
      start: 0,
      end: 999,
    });
  });

  it("serves the whole file for missing, multiple or malformed ranges", () => {
    for (const header of [
      null,
      "",
      "bytes=0-1,5-6",
      "items=0-1",
      "bytes=abc",
      "bytes=-",
      "bytes=50-10",
    ]) {
      expect(parseRange(header, 1000)).toEqual({ kind: "full" });
    }
  });

  it("flags ranges past the end", () => {
    expect(parseRange("bytes=1000-", 1000)).toEqual({ kind: "unsatisfiable" });
    expect(parseRange("bytes=-0", 1000)).toEqual({ kind: "unsatisfiable" });
  });
});

describe("contentDisposition", () => {
  it("is always inline, with an ASCII fallback and the exact name", () => {
    expect(contentDisposition("shot.png")).toBe(
      "inline; filename=\"shot.png\"; filename*=UTF-8''shot.png",
    );
    expect(contentDisposition('a"b\\c ü (1).png')).toBe(
      "inline; filename=\"a_b_c _ (1).png\"; filename*=UTF-8''a%22b%5Cc%20%C3%BC%20%281%29.png",
    );
  });
});

describe("matchesEtag", () => {
  it("matches exact, weak, listed and wildcard validators", () => {
    expect(matchesEtag('"a"', '"a"')).toBe(true);
    expect(matchesEtag('W/"a"', '"a"')).toBe(true);
    expect(matchesEtag('"b", "a"', '"a"')).toBe(true);
    expect(matchesEtag("*", '"a"')).toBe(true);
    expect(matchesEtag('"b"', '"a"')).toBe(false);
    expect(matchesEtag(null, '"a"')).toBe(false);
  });
});

describe("sanitiseFilename", () => {
  it("strips paths and control characters and fixes the extension", () => {
    expect(sanitiseFilename("shot.png", "image/png")).toBe("shot.png");
    expect(sanitiseFilename("Photo.JPEG", "image/jpeg")).toBe("Photo.JPEG");
    expect(sanitiseFilename("C:\\Users\\me\\a.png", "image/png")).toBe("a.png");
    expect(sanitiseFilename("page.html", "image/png")).toBe("page.html.png");
    expect(sanitiseFilename("...hidden", "image/gif")).toBe("hidden.gif");
    expect(sanitiseFilename("  \u0000 ", "video/webm")).toBe("attachment.webm");
    const long = sanitiseFilename(`${"x".repeat(500)}.mp4`, "video/mp4");
    expect(long).toHaveLength(200);
    expect(long.endsWith(".mp4")).toBe(true);
  });
});

async function collect(stream: ReadableStream<Uint8Array>) {
  const chunks: number[] = [];
  const reader = stream.getReader();
  for (;;) {
    const next = await reader.read();
    if (next.done) return chunks;
    chunks.push(...next.value);
  }
}

describe("stream helpers", () => {
  it("peeks at the head and replays it", async () => {
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3, 4, 5]));
        controller.enqueue(new Uint8Array([6]));
        controller.close();
      },
    });
    const { head, stream } = await peek(source, 4);
    expect([...head]).toEqual([1, 2, 3, 4, 5]);
    expect(await collect(stream)).toEqual([1, 2, 3, 4, 5, 6]);

    const short = await peek(toStream(new Uint8Array([9])), 64);
    expect([...short.head]).toEqual([9]);
    expect(await collect(short.stream)).toEqual([9]);
  });

  it("counts bytes and errors past the limit", async () => {
    const ok = limitBytes(toStream(new Uint8Array(10)), 10);
    expect(await collect(ok.stream)).toHaveLength(10);
    expect(ok.size()).toBe(10);

    const over = limitBytes(toStream(new Uint8Array(11)), 10);
    await expect(collect(over.stream)).rejects.toBeInstanceOf(TooLargeError);
  });
});
