import { createProject, expect, test, uniqueKey } from "./fixtures";
import { callTool, signInAgent } from "./support/agent";

/** TT-54: the agent's name on a claim links to its Claude session. */
test("the claim links to the agent's Claude session, and never to the last agent's", async ({
  browser,
  page,
}) => {
  const session = "https://claude.ai/code/session_01MadeUpExample";
  const key = uniqueKey("SL");
  await createProject(page, key);
  const agent = await signInAgent(browser, page, `sessions-${key}`);
  const { key: ticket } = await callTool(agent, "create_item", {
    project: key,
    title: "Open the session from the claim",
    type: "feature",
    status: "todo",
  });
  const claim = page.getByRole("region", { name: "Claim" });
  const name = claim.getByTestId("claimed-by");

  // Without an address: plain text.
  await callTool(agent, "claim_item", { key: ticket, agent: "alice" });
  await page.goto(`/${String(ticket)}`);
  await expect(name).toHaveText("alice");
  await expect(claim.getByRole("link")).toHaveCount(0);

  // Anything but a session's address is refused, saying what is allowed.
  await expect(
    callTool(agent, "claim_item", {
      key: ticket,
      agent: "alice",
      sessionUrl: "https://claude.ai.example.com/code/session_01MadeUpExample",
    }),
  ).rejects.toThrow(/https:\/\/claude\.ai\/code\//);

  // Claiming its own ticket again adds it, and the open page picks it up.
  await callTool(agent, "claim_item", {
    key: ticket,
    agent: "alice",
    sessionUrl: session,
  });
  const link = claim.getByRole("link", { name: "alice" });
  await expect(link).toHaveAttribute("href", session);

  // It opens in a new tab.
  await page
    .context()
    .route("https://claude.ai/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<p>The session.</p>" }),
    );
  const opened = page.context().waitForEvent("page");
  await link.click();
  await expect(await opened).toHaveURL(session);
  await expect(page).toHaveURL(new RegExp(`/${String(ticket)}$`));

  // Once released, the next agent's claim has no link.
  await callTool(agent, "release_item", { key: ticket, agent: "alice" });
  await expect(claim).toContainText("Unclaimed");
  await callTool(agent, "claim_item", { key: ticket, agent: "bob" });
  await expect(name).toHaveText("bob");
  await expect(claim.getByRole("link")).toHaveCount(0);
});
