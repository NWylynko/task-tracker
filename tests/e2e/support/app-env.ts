import { DEV_S3 } from "../../support/s3";
import {
  AUDIENCE,
  DATABASE_URL,
  S3_BUCKET,
  S3_ENDPOINT,
  STUB_URL,
  TEAM_DOMAIN,
} from "./settings";

/** Settings every app server in the end-to-end run shares. */
export const appEnv = {
  NODE_ENV: "production" as const,
  HOSTNAME: "127.0.0.1",
  AUTH_DEV_BYPASS: "false",
  DATABASE_URL,
  BETTER_AUTH_SECRET: "e2e-secret-e2e-secret-e2e-secret-e2e",
  CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
  CF_ACCESS_AUD: AUDIENCE,
  CF_ACCESS_CERTS_URL: `${STUB_URL}/cdn-cgi/access/certs`,
  OWNER_NAME: "Owner",
  LOG_LEVEL: "warn",
  S3_ENDPOINT,
  S3_BUCKET,
  S3_ACCESS_KEY_ID: DEV_S3.accessKeyId,
  S3_SECRET_ACCESS_KEY: DEV_S3.secretAccessKey,
};
