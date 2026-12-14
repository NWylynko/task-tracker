import { DomainError } from "./errors";

const ITEM_KEY = /^([A-Z][A-Z0-9]{1,9})-(\d{1,9})$/;

export type ParsedKey = { projectKey: string; number: number; key: string };

export function formatKey(projectKey: string, number: number): string {
  return `${projectKey}-${number}`;
}

export function parseItemKey(raw: string): ParsedKey {
  const key = raw.trim().toUpperCase();
  const match = ITEM_KEY.exec(key);
  if (!match?.[1] || !match[2]) {
    throw new DomainError("invalid", `"${raw}" is not an item key.`, {
      hint: "Item keys look like APP-42: the project key, a dash, and the item number.",
    });
  }
  return { projectKey: match[1], number: Number(match[2]), key };
}

export function isItemKey(raw: string): boolean {
  return ITEM_KEY.test(raw.trim().toUpperCase());
}
