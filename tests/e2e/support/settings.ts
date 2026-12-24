/** Shared settings for the end-to-end run (Playwright config, stub, fixtures). */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);
export const STUB_PORT = Number(process.env.E2E_STUB_PORT ?? 3999);
export const BASE_URL = `http://127.0.0.1:${String(E2E_PORT)}`;
export const STUB_URL = `http://127.0.0.1:${String(STUB_PORT)}`;
export const TEAM_DOMAIN = "e2e.cloudflareaccess.com";
export const AUDIENCE = "e2e-audience";
/** A made-up service token's client ID: the reader the app is told about. */
export const REVIEW_AGENT_CLIENT_ID = "e2e-review-agent.access";
/** The same app with no reader configured, as every install starts out. */
export const NO_READER_PORT = Number(process.env.E2E_NO_READER_PORT ?? 3101);
export const NO_READER_URL = `http://127.0.0.1:${String(NO_READER_PORT)}`;
/** The server that stop.spec.ts starts, stops and replaces. */
export const STOPPING_PORT = Number(process.env.E2E_STOPPING_PORT ?? 3102);
export const STOPPING_URL = `http://127.0.0.1:${String(STOPPING_PORT)}`;
export const OWNER_EMAIL = "owner@example.com";
export const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  "postgres://tracker:tracker@localhost:5432/tracker_e2e";
/** The S3-compatible server (versitygw from docker-compose, or a CI service). */
export const S3_ENDPOINT =
  process.env.E2E_S3_ENDPOINT ?? "http://localhost:7070";
export const S3_BUCKET = "tracker-e2e";
