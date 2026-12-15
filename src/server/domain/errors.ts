/**
 * A refusal the caller can act on. `message` says what happened and why;
 * `hint` says what to do next. Both reach the owner (toast) and agents (MCP
 * error result) verbatim, so write them for a reader without context.
 */
export type DomainErrorCode =
  | "not_found"
  | "invalid"
  | "conflict"
  | "no_change"
  | "held"
  | "claimed_by_other"
  | "not_claimed"
  | "questions_open"
  | "revision_mismatch"
  | "forbidden"
  | "unavailable";

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly hint: string | undefined;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: DomainErrorCode,
    message: string,
    options: { hint?: string; details?: Record<string, unknown> } = {},
  ) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.hint = options.hint;
    this.details = options.details;
  }

  /** Message and hint as one paragraph. */
  describe(): string {
    return this.hint ? `${this.message} ${this.hint}` : this.message;
  }
}

export function notFound(what: string, hint?: string): DomainError {
  return new DomainError("not_found", `${what} was not found.`, {
    ...(hint ? { hint } : {}),
  });
}
