import { randomInt } from "node:crypto";

/**
 * The code an owner types to approve an agent connection, from
 * agentic-dev-machines: eight characters from an alphabet without look-alikes
 * (no I, L, O, U, 0 or 1), shown as KQ7M-3XHP.
 */
export const USER_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
export const USER_CODE_LENGTH = 8;

/** A new random code, stored and compared without the dash. */
export function generateUserCode(): string {
  let code = "";
  for (let i = 0; i < USER_CODE_LENGTH; i += 1) {
    // randomInt rejects biased samples, so every character is equally likely.
    code += USER_CODE_ALPHABET.charAt(randomInt(USER_CODE_ALPHABET.length));
  }
  return code;
}

/** KQ7M3XHP → KQ7M-3XHP. */
export function formatUserCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * What the owner typed, as stored: upper case, dashes and spaces dropped.
 * Returns null unless it is a well-formed code.
 */
export function normalizeUserCode(typed: string): string | null {
  const code = typed.replace(/[\s-]/g, "").toUpperCase();
  if (code.length !== USER_CODE_LENGTH) return null;
  for (const char of code) {
    if (!USER_CODE_ALPHABET.includes(char)) return null;
  }
  return code;
}
