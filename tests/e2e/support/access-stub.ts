/**
 * Stands in for Cloudflare Access during end-to-end tests:
 *
 * - resets the e2e database and runs the migrations,
 * - creates the attachments bucket if it doesn't exist,
 * - generates a throwaway RSA key pair (nothing is committed),
 * - serves its public key at /cdn-cgi/access/certs, where the app is pointed
 *   by CF_ACCESS_CERTS_URL,
 * - signs Access-style tokens for the tests: a person's at /token?email=…, a
 *   service token's at /token?service=<client ID>.
 *
 * Started by Playwright as a web server; ready once /healthz answers.
 */
import { createServer } from "node:http";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import postgres from "postgres";
import { runMigrations } from "../../../scripts/migrate";
import { ensureBucket } from "../../support/s3";
import {
  AUDIENCE,
  DATABASE_URL,
  S3_BUCKET,
  S3_ENDPOINT,
  STUB_PORT,
  TEAM_DOMAIN,
} from "./settings";

async function resetDatabase() {
  const target = new URL(DATABASE_URL);
  const name = target.pathname.slice(1);
  if (!/^[a-z0-9_]+$/.test(name) || !name.includes("e2e")) {
    throw new Error(
      `Refusing to reset "${name}": the e2e database name must contain "e2e".`,
    );
  }
  const admin = new URL(DATABASE_URL);
  admin.pathname = "/postgres";
  const sql = postgres(admin.toString(), { max: 1, onnotice: () => undefined });
  await sql.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await sql.unsafe(`CREATE DATABASE ${name}`);
  await sql.end();
  await runMigrations(DATABASE_URL, "drizzle");
}

async function main() {
  await Promise.all([resetDatabase(), ensureBucket(S3_ENDPOINT, S3_BUCKET)]);
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = {
    ...(await exportJWK(publicKey)),
    kid: "e2e",
    alg: "RS256",
    use: "sig",
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://stub");
    if (url.pathname === "/healthz") {
      response.end("ok");
      return;
    }
    if (url.pathname === "/cdn-cgi/access/certs") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    if (url.pathname === "/token") {
      const email = url.searchParams.get("email") ?? "owner@example.com";
      const expiresIn = url.searchParams.get("expired") === "1" ? -60 : 3600;
      const service = url.searchParams.get("service");
      const now = Math.floor(Date.now() / 1000);
      void new SignJWT(
        // As Cloudflare does it: a service token has no email and an empty sub.
        service
          ? { common_name: service, type: "app" }
          : { email, type: "app" },
      )
        .setProtectedHeader({ alg: "RS256", kid: "e2e" })
        .setIssuer(`https://${TEAM_DOMAIN}`)
        .setAudience(AUDIENCE)
        .setSubject(service ? "" : `sub-${email}`)
        .setIssuedAt(now - 120)
        .setExpirationTime(now + expiresIn)
        .sign(privateKey)
        .then((token) => {
          response.end(token);
        });
      return;
    }
    response.statusCode = 404;
    response.end();
  });
  server.listen(STUB_PORT, "127.0.0.1", () => {
    console.log(`access stub listening on ${String(STUB_PORT)}`);
  });
}

await main();
