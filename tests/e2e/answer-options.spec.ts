import { expect, test, uniqueKey } from "./fixtures";
import { callTool, signInAgent } from "./support/agent";

/** TT-27: questions with ready-made answers. */

for (const width of [1280, 390]) {
  test(`an option answers a question in one click at ${String(width)} px`, async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const key = uniqueKey("Q");
    const agent = await signInAgent(
      browser,
      page,
      `options-${key.toLowerCase()}`,
    );
    await callTool(agent, "manage_project", {
      action: "create",
      key,
      name: `Options ${key}`,
    });
    const { key: itemKey } = await callTool(agent, "create_item", {
      project: key,
      title: "Clean up expired invites",
      type: "improvement",
    });
    const options = [
      "Delete them after 30 days",
      "Keep them for good, with a badge that says they expired and a filter in the list that hides them unless you ask",
      "Delete them straight away",
    ];
    await callTool(agent, "ask_questions", {
      key: itemKey,
      questions: [
        { body: "Delete or keep expired invites?", options, recommended: 1 },
        { body: "And used ones?", options, recommended: 3 },
        "Who should hear about it?",
      ],
    });

    await page.goto(`/${String(itemKey)}`);
    const first = page.getByTestId("question-1");
    const buttons = first
      .getByRole("group", { name: "Options for Q1" })
      .getByRole("button");
    await expect(buttons).toHaveCount(3);
    for (const [index, option] of options.entries()) {
      await expect(buttons.nth(index)).toHaveAccessibleName(
        index === 0 ? `Go with recommendation ${option}` : option,
      );
      // Long options wrap instead of widening the page.
      const box = await buttons.nth(index).boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    }
    // Typing an answer is still possible, and a plain question has no options.
    await expect(first.getByLabel("Answer to Q1")).toBeVisible();
    await expect(
      page.getByTestId("question-3").getByRole("group", { name: /^Options/ }),
    ).toHaveCount(0);

    await buttons.first().click();
    await expect(first).toBeHidden();

    // By keyboard, and not the recommended one.
    const second = page.getByTestId("question-2");
    await second.getByRole("button", { name: options[0] }).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(second).toBeHidden();
    await expect(page.getByTestId("question-3")).toBeVisible();

    const item = await callTool(agent, "get_item", { key: itemKey });
    expect(item.questions).toMatchObject([
      { state: "answered", answer: options[0], options, recommended: 1 },
      { state: "answered", answer: options[1], options, recommended: 3 },
      { state: "open", options: [], recommended: null },
    ]);
    await page
      .getByRole("button", { name: /^Answered and withdrawn questions/ })
      .click();
    await expect(
      page
        .getByRole("main")
        .getByText(options[1] ?? "")
        .last(),
    ).toBeVisible();
    await agent.close();
  });
}
