/** Shared settings for the end-to-end run (Playwright config, stub, fixtures). */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);
export const STUB_PORT = Number(process.env.E2E_STUB_PORT ?? 3999);
export const BASE_URL = `http://127.0.0.1:${String(E2E_PORT)}`;
export const STUB_URL = `http://127.0.0.1:${String(STUB_PORT)}`;
export const TEAM_DOMAIN = "e2e.cloudflareaccess.com";
export const AUDIENCE = "e2e-audience";
/** A made-up service token's client ID: the reader the app is told about. */
export const REVIEW_AGENT_CLIENT_ID = "e2e-review-agent.access";
/** A made-up token for the overview (TT-87). */
export const OVERVIEW_TOKEN = "e2e-overview-e2e-overview-e2e-overview";
/** The same app with no reader and no overview token, as every install starts out. */
export const NO_READER_PORT = Number(process.env.E2E_NO_READER_PORT ?? 3101);
export const NO_READER_URL = `http://127.0.0.1:${String(NO_READER_PORT)}`;
/** The server that stop.spec.ts starts, stops and replaces. */
export const STOPPING_PORT = Number(process.env.E2E_STOPPING_PORT ?? 3102);
export const STOPPING_URL = `http://127.0.0.1:${String(STOPPING_PORT)}`;
/** The server that overview.spec.ts starts, with a public https address. */
export const INTERNAL_PORT = Number(process.env.E2E_INTERNAL_PORT ?? 3103);
/** The server that start-agent.spec.ts starts, with a starter. */
export const STARTER_APP_PORT = Number(
  process.env.E2E_STARTER_APP_PORT ?? 3104,
);
export const STARTER_APP_URL = `http://127.0.0.1:${String(STARTER_APP_PORT)}`;
/** The server that owner-ready.spec.ts starts, with a database of its own. */
export const READY_PORT = Number(process.env.E2E_READY_PORT ?? 3105);
export const READY_URL = `http://127.0.0.1:${String(READY_PORT)}`;
export const OWNER_EMAIL = "owner@example.com";
export const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  "postgres://tracker:tracker@localhost:5432/tracker_e2e";
/** The S3-compatible server (versitygw from docker-compose, or a CI service). */
export const S3_ENDPOINT =
  process.env.E2E_S3_ENDPOINT ?? "http://localhost:7070";
export const S3_BUCKET = "tracker-e2e";
