import {
  createLoader,
  parseAsArrayOf,
  parseAsBoolean,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs/server";
import { ITEM_PRIORITIES, ITEM_TYPES } from "./enums";

/** Board filters live in the URL, shared by the server page and the filter bar. */
export const boardFilterParsers = {
  q: parseAsString.withDefault(""),
  type: parseAsArrayOf(parseAsStringLiteral(ITEM_TYPES)).withDefault([]),
  priority: parseAsArrayOf(parseAsStringLiteral(ITEM_PRIORITIES)).withDefault(
    [],
  ),
  label: parseAsArrayOf(parseAsString).withDefault([]),
  claim: parseAsStringLiteral(["claimed", "unclaimed"] as const),
  for: parseAsStringLiteral(["owner", "agents"] as const),
  questions: parseAsBoolean.withDefault(false),
  live: parseAsStringLiteral(["all"] as const),
};

export const loadBoardFilters = createLoader(boardFilterParsers);
