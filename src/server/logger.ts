import pino from "pino";

/**
 * Structured JSON logs. Never log tokens, secrets or request bodies.
 * LOG_LEVEL is read directly so logging works before config validation.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: { app: "task-tracker" },
  redact: {
    paths: [
      "authorization",
      "*.authorization",
      "headers.authorization",
      "headers.cookie",
      "token",
      "*.token",
    ],
    censor: "[redacted]",
  },
});
