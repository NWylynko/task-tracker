import { createHash, randomBytes, randomInt } from "node:crypto";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { expect, type Browser, type Page } from "@playwright/test";
import { BASE_URL } from "./settings";

/**
 * The agent's side of sign-in, as an MCP client does it: dynamic client
 * registration, a PKCE authorization request (opened in a browser by the
 * test) and the code exchange.
 */

export const MCP_URL = `${BASE_URL}/mcp`;
export const CALLBACK = "http://localhost:47011/callback";

/**
 * Each agent signs in from an address of its own, as separate agents do. From
 * one address the suite would pass the limits on registrations and sign-ins.
 */
const freshIp = () =>
  `10.${[256, 256, 256].map((n) => randomInt(n)).join(".")}`;

export async function registerAgent(name = "E2E Agent", baseUrl = BASE_URL) {
  const response = await fetch(`${baseUrl}/api/auth/oauth2/register`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "cf-connecting-ip": freshIp(),
    },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  if (response.status !== 201) {
    throw new Error(`registration failed: ${await response.text()}`);
  }
  const { client_id } = (await response.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const authorizeUrl = new URL(`${baseUrl}/api/auth/oauth2/authorize`);
  authorizeUrl.search = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "e2e-state",
    scope: "offline_access",
    resource: `${baseUrl}/mcp`,
  }).toString();
  return {
    clientId: client_id,
    verifier,
    authorizeUrl: authorizeUrl.toString(),
  };
}

export async function exchangeCode(
  agent: { clientId: string; verifier: string },
  code: string,
) {
  const response = await fetch(`${BASE_URL}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: CALLBACK,
      client_id: agent.clientId,
      code_verifier: agent.verifier,
      resource: MCP_URL,
    }).toString(),
  });
  if (!response.ok) throw new Error(`token: ${await response.text()}`);
  return (await response.json()) as {
    access_token: string;
    refresh_token: string;
  };
}

/**
 * Opens an agent's authorization URL in a browser without Cloudflare Access
 * (the agent's device) and returns the code /connect shows. The agent's
 * loopback callback is answered by the test so the page can settle there.
 */
export async function openConnect(page: Page, authorizeUrl: string) {
  await page.route(`${CALLBACK}**`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>Signed in.</p>" }),
  );
  await page.setExtraHTTPHeaders({ "cf-connecting-ip": freshIp() });
  await page.goto(authorizeUrl);
  await expect(page).toHaveURL(/\/connect\?/);
  const code = page.getByTestId("connect-code");
  await expect(code).toHaveText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  return (await code.textContent()) ?? "";
}

/**
 * The callback URL the agent's page returns to once approved. Checks the
 * page's text, so if signing in failed, the test's error says what it shows.
 */
export async function returnedToAgent(page: Page) {
  await expect(page.locator("body")).toHaveText("Signed in.");
  return new URL(page.url());
}

/** The owner approves a code in Settings → Agents, naming the connection. */
export async function approveInSettings(
  page: Page,
  code: string,
  name: string,
  clientName: string,
) {
  await page.goto("/settings");
  const agents = page.getByRole("region", { name: "Agents" });
  await agents.getByLabel("Connection code").fill(code);
  await agents.getByRole("button", { name: "Continue" }).click();
  const approve = agents.getByRole("form", { name: "Approve connection" });
  await expect(approve).toContainText(clientName);
  await approve.getByLabel("Connection name").fill(name);
  await approve.getByRole("button", { name: "Approve" }).click();
  await expect(
    page.getByText(`Approved ${clientName} as ${name}.`),
  ).toBeVisible();
}

/**
 * Signs an agent in through the real PIN flow (its browser shows the code,
 * the owner approves it on `ownerPage`) and returns a connected MCP client.
 */
export async function signInAgent(
  browser: Browser,
  ownerPage: Page,
  connectionName: string,
) {
  const agent = await registerAgent("E2E Agent");
  const agentContext = await browser.newContext();
  try {
    const agentPage = await agentContext.newPage();
    const code = await openConnect(agentPage, agent.authorizeUrl);
    await approveInSettings(ownerPage, code, connectionName, "E2E Agent");
    const callback = await returnedToAgent(agentPage);
    const tokens = await exchangeCode(
      agent,
      callback.searchParams.get("code") ?? "",
    );
    const client = new Client({ name: "e2e-agent", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(MCP_URL), {
        requestInit: {
          headers: { authorization: `Bearer ${tokens.access_token}` },
        },
      }),
    );
    return client;
  } finally {
    await agentContext.close();
  }
}

/** Calls an MCP tool that must succeed; returns its structured content. */
export async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
) {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { text?: string }[];
    structuredContent?: Record<string, unknown>;
  };
  if (result.isError) {
    throw new Error(`${name}: ${result.content[0]?.text ?? ""}`);
  }
  return result.structuredContent ?? {};
}
