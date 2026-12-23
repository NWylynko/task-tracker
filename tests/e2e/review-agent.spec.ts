import type { Browser } from "@playwright/test";
import postgres from "postgres";
import {
  accessToken,
  createItem,
  createProject,
  expect,
  test,
  uniqueKey,
} from "./fixtures";
import { openConnect, registerAgent } from "./support/agent";
import { seedAttachment, TINY_PNG } from "./support/attachments";
import { callAction, serverActions } from "./support/server-actions";
import {
  BASE_URL,
  DATABASE_URL,
  NO_READER_URL,
  REVIEW_AGENT_CLIENT_ID,
} from "./support/settings";

/**
 * TT-53: the review agent signs in with a Cloudflare service token. It sees
 * the owner's pages and the server refuses everything it tries to change.
 */

const OK = /"ok":true/;
const READ_ONLY = /"ok":false,"error":"This sign-in is read-only/;

/** The actions a reader may call. Anything else must refuse it. */
const OPEN_TO_A_READER = ["quickSearchAction"];

const readerToken = () => accessToken({ service: REVIEW_AGENT_CLIENT_ID });

/** A browser signed in as Cloudflare leaves the review agent. */
async function readerPage(browser: Browser) {
  const context = await browser.newContext({
    extraHTTPHeaders: { "cf-access-jwt-assertion": await readerToken() },
  });
  return context.newPage();
}

/** Every row a change to this project or this connection code would touch. */
async function databaseState(projectKey: string, userCode: string) {
  const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  try {
    const ofItems = (table: string) => sql`
      select t.* from ${sql(table)} t
      join items on items.id = t.item_id
      join projects on projects.id = items.project_id
      where projects.key = ${projectKey} order by t.id`;
    return {
      projects: await sql`select * from projects where key = ${projectKey}`,
      items: await sql`
        select items.* from items join projects on projects.id = items.project_id
        where projects.key = ${projectKey} order by items.number`,
      questions: await ofItems("questions"),
      comments: await ofItems("comments"),
      attachments: await ofItems("attachments"),
      activity: await ofItems("activity"),
      uploads: await sql`
        select * from upload_sessions where item_key like ${`${projectKey}-%`}`,
      approval: await sql`
        select * from agent_approvals where user_code = ${userCode.replace("-", "")}`,
    };
  } finally {
    await sql.end();
  }
}

test("the review agent sees the owner's pages, and none of its changes happen", async ({
  page,
  browser,
  request,
}) => {
  test.slow();
  const owner = await accessToken();
  const reader = await readerToken();

  // The owner has a ticket with a question and a picture, and an agent is
  // waiting for its connection to be approved.
  const project = uniqueKey("RA");
  await createProject(page, project);
  const key = await createItem(page, "Look but don't touch");
  const question = "Which color should it be?";
  expect(
    await callAction(request, owner, "askQuestionsAction", {
      key,
      questions: [question],
    }),
  ).toMatch(OK);
  const { url: picture } = await seedAttachment(key, {
    filename: "seen.png",
    contentType: "image/png",
    bytes: TINY_PNG,
  });
  const agentContext = await browser.newContext();
  const agent = await registerAgent("Hopeful Agent");
  const code = await openConnect(
    await agentContext.newPage(),
    agent.authorizeUrl,
  );
  const before = await databaseState(project, code);
  expect(before.approval).toHaveLength(1);
  expect(before.questions).toHaveLength(1);

  // The pages the owner sees, in a real browser.
  const view = await readerPage(browser);
  await view.goto(`/projects/${project}`);
  await expect(
    view.getByRole("link", { name: "Look but don't touch" }),
  ).toBeVisible();
  await view.goto(`/${key}`);
  await expect(view.getByText(question)).toBeVisible();
  await expect(view.getByText("seen.png").first()).toBeVisible();
  expect((await view.request.get(picture)).status()).toBe(200);
  await view.goto("/inbox");
  await expect(view.getByText(question)).toBeVisible();
  await view.goto("/settings");
  await expect(
    view.getByRole("region", { name: "Projects" }).getByText(project).first(),
  ).toBeVisible();
  // The code that would approve the waiting agent isn't on it.
  expect(await view.content()).not.toContain(code);
  await Promise.all(
    ["/", "/in-progress", "/manual", "/parked", "/canceled"].map(
      async (path) => {
        const other = await view.context().newPage();
        expect((await other.goto(path))?.status(), path).toBe(200);
        await expect(
          other.getByRole("heading", { level: 1 }),
          path,
        ).toBeVisible();
        await expect(other.getByText("Something went wrong")).toHaveCount(0);
        await other.close();
      },
    ),
  );

  // Trying it in the page says why nothing happened.
  await view.goto(`/${key}`);
  await view
    .getByRole("textbox", { name: "Comment", exact: true })
    .fill("Hello from the reviewer");
  await view.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(
    view.getByRole("region", { name: /Notifications/ }),
  ).toContainText("This sign-in is read-only");

  // Straight to the server, with requests that are valid for the owner.
  const changes: [string, unknown][] = [
    ["createItemAction", { project, title: "Not mine", type: "bug" }],
    ["addCommentAction", { key, body: "Hello from the reviewer" }],
    ["answerQuestionAction", { key, question: 1, answer: "Red" }],
    ["moveItemAction", { key, to: "in_progress" }],
    [
      "decideAgentApprovalAction",
      { decision: "approve", code, name: "sneaked-in" },
    ],
  ];
  for (const [action, input] of changes) {
    expect(await callAction(request, reader, action, input), action).toMatch(
      READ_ONLY,
    );
  }

  // Uploading: starting one, and touching one the owner started.
  const upload = (token: string, method: string, path: string, data: unknown) =>
    request.fetch(`/api/uploads${path}`, {
      method,
      headers: {
        "cf-access-jwt-assertion": token,
        origin: BASE_URL,
        "content-type": "application/json",
        ...(method === "PUT"
          ? {
              "content-type": "application/octet-stream",
              "x-chunk-length": String(TINY_PNG.length),
            }
          : {}),
      },
      ...(data === undefined ? {} : { data }),
    });
  const file = {
    key,
    filename: "mine.png",
    contentType: "image/png",
    size: TINY_PNG.length,
  };
  const bytes = Buffer.from(TINY_PNG);
  expect((await upload(reader, "POST", "", file)).status()).toBe(403);
  expect(await databaseState(project, code)).toEqual(before);

  const started = await upload(owner, "POST", "", file);
  expect(started.status()).toBe(200);
  const { uploadId } = (await started.json()) as { uploadId: string };
  const chunk = `/${uploadId}?offset=0`;
  expect((await upload(reader, "PUT", chunk, bytes)).status()).toBe(403);
  expect(
    (await upload(reader, "DELETE", `/${uploadId}`, undefined)).status(),
  ).toBe(403);

  // The owner's same requests all work, so it was the sign-in that refused.
  expect((await upload(owner, "PUT", chunk, bytes)).status()).toBe(200);
  for (const [action, input] of changes) {
    expect(await callAction(request, owner, action, input), action).toMatch(OK);
  }
  const after = await databaseState(project, code);
  expect(after.items).toHaveLength(2);
  expect(after.comments).toHaveLength(1);
  expect(after.attachments).toHaveLength(2);
  expect(after.approval[0]?.status).not.toBe("pending");

  await agentContext.close();
  await view.context().close();
});

test("every server action refuses the review agent, except the ones that only read", async ({
  request,
}) => {
  const reader = await readerToken();
  const actions = [...serverActions().keys()];
  expect(actions).toContain("deleteCommentAction");
  for (const name of actions) {
    expect(await callAction(request, reader, name, ""), name).toMatch(
      OPEN_TO_A_READER.includes(name) ? OK : READ_ONLY,
    );
  }
});

test("any other service token is refused, and so is every one until the setting is filled in", async ({
  request,
}) => {
  const get = async (origin: string, token: string, path: string) =>
    request.get(`${origin}${path}`, {
      headers: { "cf-access-jwt-assertion": token },
    });
  const other = await accessToken({ service: "e2e-another.access" });
  const reader = await readerToken();
  const owner = await accessToken();

  expect((await get(BASE_URL, reader, "/inbox")).status()).toBe(200);
  for (const path of ["/", "/inbox", "/settings", "/api/events"]) {
    expect((await get(BASE_URL, other, path)).status(), path).toBe(403);
    expect((await get(NO_READER_URL, reader, path)).status(), path).toBe(403);
  }
  expect(await callAction(request, other, "quickSearchAction", "")).toMatch(
    /^403 /,
  );
  expect((await get(NO_READER_URL, owner, "/inbox")).status()).toBe(200);
});
