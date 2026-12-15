import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  INSTRUCTION_RULES,
  SKILL_NAME,
  SKILL_VERSION,
  guideVersion,
  readGuide,
} from "@/server/mcp/guide";

const guide = readFileSync(
  path.resolve(import.meta.dirname, "../../skill/SKILL.md"),
  "utf8",
);

describe("SKILL.md", () => {
  it("is what the server serves", () => {
    expect(readGuide()).toBe(guide);
  });

  it("has the version the code declares", () => {
    expect(guideVersion(guide)).toBe(SKILL_VERSION);
  });

  it("is named for the Skills extension", () => {
    expect(guide).toMatch(new RegExp(`^---\\nname: ${SKILL_NAME}\\n`));
    expect(guide).toMatch(/\ndescription: .{40,}\n/);
  });

  it("covers every rule in the server instructions", () => {
    for (const { rule, guide: passage } of INSTRUCTION_RULES) {
      expect(guide, `missing the passage for: ${rule}`).toContain(passage);
    }
  });

  it("names only tools the server has", async () => {
    const { TOOL_NAMES } = await import("@/server/mcp/tools");
    const mentioned = new Set(
      [...guide.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1] ?? ""),
    );
    const notTools = new Set([
      "in_progress",
      "in_pr",
      "in_review",
      "questions_open",
      "not_claimed",
    ]);
    for (const name of mentioned) {
      if (notTools.has(name)) continue;
      expect(TOOL_NAMES, `SKILL.md mentions unknown tool ${name}`).toContain(
        name,
      );
    }
  });

  it("shows the same chunk loop create_upload returns", async () => {
    const { uploadLoop } = await import("@/lib/upload-loop");
    const loop = uploadLoop({
      file: "demo.mp4",
      url: "https://tracker.example.com/mcp",
      token: "…",
      chunkSize: 4194304,
    });
    const indented = loop
      .split("\n")
      .map((line) => `  ${line}`)
      .join("\n");
    expect(guide).toContain(indented);
  });
});
