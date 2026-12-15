import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  type OAuthClientProvider,
} from "@modelcontextprotocol/client";
import { createItem, createProject, expect, test, uniqueKey } from "./fixtures";
import {
  CALLBACK,
  MCP_URL,
  approveInSettings,
  openConnect,
} from "./support/agent";

type Stored = {
  client?: Awaited<ReturnType<OAuthClientProvider["clientInformation"]>>;
  tokens?: Awaited<ReturnType<OAuthClientProvider["tokens"]>>;
  verifier?: string;
  authorizationUrl?: URL;
};

/** What an MCP client such as Claude Code keeps for a server, in memory. */
function provider(store: Stored): OAuthClientProvider {
  return {
    get redirectUrl() {
      return CALLBACK;
    },
    get clientMetadata() {
      return {
        client_name: "Journey Agent",
        redirect_uris: [CALLBACK],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      };
    },
    clientInformation: () => store.client,
    saveClientInformation: (info) => {
      store.client = info;
    },
    tokens: () => store.tokens,
    saveTokens: (tokens) => {
      store.tokens = tokens;
    },
    redirectToAuthorization: (url) => {
      store.authorizationUrl = url;
    },
    saveCodeVerifier: (verifier) => {
      store.verifier = verifier;
    },
    codeVerifier: () => store.verifier ?? "",
  };
}

type ToolResult = {
  isError?: boolean;
  content: { text?: string }[];
  structuredContent?: Record<string, unknown>;
};

async function call(client: Client, name: string, args: object) {
  const result = (await client.callTool({
    name,
    arguments: args as Record<string, unknown>,
  })) as ToolResult;
  if (result.isError)
    throw new Error(`${name}: ${result.content[0]?.text ?? ""}`);
  return result.structuredContent ?? {};
}

test("an agent signs in with a PIN, works a ticket, and the open page follows along", async ({
  page,
  context,
  browser,
}) => {
  // The owner has a project with a ticket ready to work.
  const key = uniqueKey("J");
  // Branches are unique per repo, so a retry needs a repo of its own.
  const repo = `acme/${key.toLowerCase()}`;
  await createProject(page, key);
  const base = await createItem(page, "Base change for the stack", {
    start: "Todo",
  });
  const ticket = await createItem(page, "Stacked follow-up", { start: "Todo" });

  // 1. The agent's MCP client discovers the server and starts OAuth.
  const store: Stored = {};
  const authProvider = provider(store);
  const first = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    authProvider,
  });
  await expect(
    new Client({ name: "journey", version: "1.0.0" }).connect(first),
  ).rejects.toThrow(UnauthorizedError);
  expect(store.client).toBeDefined();
  const authorizationUrl = store.authorizationUrl?.toString() ?? "";
  expect(authorizationUrl).toContain("code_challenge_method=S256");

  // 2. Its browser shows a code; the owner approves it in Settings.
  const agentContext = await browser.newContext();
  const agentPage = await agentContext.newPage();
  const code = await openConnect(agentPage, authorizationUrl);
  const owner = await context.newPage();
  await approveInSettings(owner, code, "journey-bot", "Journey Agent");
  await agentPage.waitForURL(new RegExp(`^${CALLBACK}\\?`));
  await first.finishAuth(new URL(agentPage.url()).searchParams);
  await agentContext.close();
  expect(store.tokens?.refresh_token).toBeTruthy();

  // 3. Connected: the owner watches the ticket while the agent works it.
  const client = new Client({ name: "journey", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider }),
  );
  expect(client.getInstructions()).toContain("Claim before you start");

  await page.goto(`/${ticket}`);
  await expect(page.getByTestId("live-status")).toHaveAttribute(
    "data-state",
    "live",
  );

  await call(client, "claim_item", {
    key: base,
    agent: "builder",
    start: true,
  });
  await call(client, "record_work", {
    key: base,
    agent: "builder",
    repo,
    branch: "feat/base",
    pr: { number: 7, url: `https://github.com/${repo}/pull/7` },
  });

  const claimed = await call(client, "claim_item", {
    key: ticket,
    agent: "builder",
    start: true,
  });
  expect(claimed).toMatchObject({ status: "in_progress" });
  await expect(page.getByRole("combobox", { name: "Stage" })).toHaveText(
    /In Progress/,
  );
  await expect(page.getByRole("region", { name: "Claim" })).toContainText(
    "builder",
  );

  await call(client, "record_work", {
    key: ticket,
    agent: "builder",
    repo,
    branch: "feat/follow-up",
    pr: { number: 8, url: `https://github.com/${repo}/pull/8` },
    stackedOn: "#7",
  });
  await call(client, "post_progress", {
    key: ticket,
    agent: "builder",
    repo,
    branch: "feat/follow-up",
    body: "PR open; CI running.",
  });
  await call(client, "move_item", {
    key: ticket,
    agent: "builder",
    to: "in_pr",
  });

  // Every change shows up on the open page without a reload.
  await expect(page.getByRole("combobox", { name: "Stage" })).toHaveText(
    /In PR/,
  );
  await expect(page.getByTestId("latest-progress")).toContainText(
    "PR open; CI running.",
  );
  const work = page.getByRole("region", { name: "Branches and PRs" });
  await expect(work.getByRole("link", { name: `${repo}#8` })).toBeVisible();
  await expect(work).toContainText(`Stacked on ${repo}#7`);
  await expect(page.getByRole("list", { name: "History" })).toContainText(
    `builder via journey-bot recorded ${repo}#8 stacked on ${repo}#7`,
  );

  await client.close();
});
