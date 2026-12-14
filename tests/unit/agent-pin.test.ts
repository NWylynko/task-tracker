import { describe, expect, it } from "vitest";
import {
  USER_CODE_ALPHABET,
  formatUserCode,
  generateUserCode,
  normalizeUserCode,
} from "@/server/auth/agents/pin";

describe("connection codes", () => {
  it("uses eight characters from an alphabet without look-alikes", () => {
    expect(USER_CODE_ALPHABET).not.toMatch(/[ILOU01]/);
    for (let i = 0; i < 200; i += 1) {
      expect(generateUserCode()).toMatch(/^[ABCDEFGHJKMNPQRSTVWXYZ2-9]{8}$/);
    }
  });

  it("does not repeat in practice", () => {
    const codes = new Set(Array.from({ length: 2000 }, generateUserCode));
    expect(codes.size).toBe(2000);
  });

  it("shows codes with a dash in the middle", () => {
    expect(formatUserCode("KQ7M3XHP")).toBe("KQ7M-3XHP");
  });

  it("accepts what the owner types in any case, with or without the dash", () => {
    expect(normalizeUserCode("KQ7M-3XHP")).toBe("KQ7M3XHP");
    expect(normalizeUserCode(" kq7m 3xhp ")).toBe("KQ7M3XHP");
    expect(normalizeUserCode("kq7m3xhp")).toBe("KQ7M3XHP");
  });

  it("rejects malformed codes", () => {
    expect(normalizeUserCode("KQ7M-3XH")).toBeNull();
    expect(normalizeUserCode("KQ7M-3XHPP")).toBeNull();
    expect(normalizeUserCode("KQ7M-3XH0")).toBeNull(); // 0 is not in the alphabet
    expect(normalizeUserCode("")).toBeNull();
  });
});
