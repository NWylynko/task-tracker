import { describe, expect, it } from "vitest";
import { ITEM_STATUSES, type ItemStatus } from "@/server/db/schema";
import type { Actor } from "./actor";
import {
  allowedMoves,
  checkMove,
  claimAfterMove,
  isBeforeTodo,
  type ItemSnapshot,
} from "./pipeline";

const owner: Actor = { kind: "owner", name: "Owner", email: "o@example.com" };
const agent = (name: string): Actor => ({
  kind: "agent",
  name,
  connectionId: null,
  connectionName: null,
});

const snapshot = (overrides: Partial<ItemSnapshot> = {}): ItemSnapshot => ({
  key: "APP-1",
  status: "todo",
  holdKind: null,
  claimedBy: null,
  owner: false,
  openQuestions: 0,
  ...overrides,
});

const pairs = ITEM_STATUSES.flatMap((from) =>
  ITEM_STATUSES.filter((to) => to !== from).map((to) => [from, to] as const),
);

describe("the owner's tickets (TT-35)", () => {
  it("are not claimed by an agent moving them to In Progress", () => {
    const item = snapshot({ owner: true });
    expect(checkMove(item, "in_progress", agent("a"))).toBeNull();
    expect(claimAfterMove(item, "in_progress", agent("a"))).toBe("keep");
  });
});

describe("checkMove", () => {
  it.each(pairs)("allows %s → %s for a free item", (from, to) => {
    expect(checkMove(snapshot({ status: from }), to, owner)).toBeNull();
    expect(checkMove(snapshot({ status: from }), to, agent("a"))).toBeNull();
  });

  it.each(ITEM_STATUSES)(
    "refuses a move to the current stage (%s)",
    (status) => {
      expect(checkMove(snapshot({ status }), status, owner)?.code).toBe(
        "no_change",
      );
    },
  );

  it.each(pairs)("freezes held items: %s → %s", (from, to) => {
    for (const holdKind of ["parked", "canceled"] as const) {
      const refusal = checkMove(
        snapshot({ status: from, holdKind }),
        to,
        owner,
      );
      expect(refusal?.code).toBe("held");
      expect(refusal?.reason).toContain(holdKind);
    }
  });

  it.each(pairs)(
    "blocks agents on another agent's claim: %s → %s",
    (from, to) => {
      const item = snapshot({ status: from, claimedBy: "alice" });
      expect(checkMove(item, to, agent("bob"))?.code).toBe("claimed_by_other");
      expect(checkMove(item, to, agent("alice"))).toBeNull();
      expect(checkMove(item, to, owner)).toBeNull();
    },
  );

  it.each(pairs)("applies the question gate: %s → %s", (from, to) => {
    const item = snapshot({ status: from, openQuestions: 2 });
    const gated = isBeforeTodo(from) && !isBeforeTodo(to);
    for (const actor of [owner, agent("a")]) {
      const refusal = checkMove(item, to, actor);
      if (gated) {
        expect(refusal?.code).toBe("questions_open");
        expect(refusal?.reason).toContain("2 unanswered questions");
      } else {
        expect(refusal).toBeNull();
      }
    }
  });

  it("lets questions asked after Todo block nothing", () => {
    const later: ItemStatus[] = [
      "todo",
      "in_progress",
      "in_pr",
      "in_review",
      "live",
    ];
    for (const from of later) {
      for (const to of ITEM_STATUSES.filter((status) => status !== from)) {
        expect(
          checkMove(snapshot({ status: from, openQuestions: 1 }), to, owner),
        ).toBeNull();
      }
    }
  });

  it("checks the hold before the claim and the claim before questions", () => {
    const item = snapshot({
      status: "triaged",
      holdKind: "parked",
      claimedBy: "alice",
      openQuestions: 1,
    });
    expect(checkMove(item, "todo", agent("bob"))?.code).toBe("held");
    expect(
      checkMove({ ...item, holdKind: null }, "todo", agent("bob"))?.code,
    ).toBe("claimed_by_other");
    expect(
      checkMove({ ...item, holdKind: null }, "todo", agent("alice"))?.code,
    ).toBe("questions_open");
  });
});

describe("allowedMoves", () => {
  it("lists every other stage with a reason when blocked", () => {
    const moves = allowedMoves(
      snapshot({ status: "triaged", openQuestions: 1 }),
      owner,
    );
    expect(moves.map((move) => move.status)).toEqual(
      ITEM_STATUSES.filter((status) => status !== "triaged"),
    );
    expect(moves.find((move) => move.status === "backlog")).toMatchObject({
      ok: true,
    });
    expect(moves.find((move) => move.status === "todo")).toMatchObject({
      ok: false,
      reason: expect.stringContaining("unanswered") as string,
    });
  });
});

describe("claimAfterMove", () => {
  it("leaves the ticket unclaimed when the mover opts out", () => {
    expect(claimAfterMove(snapshot(), "in_progress", agent("a"), false)).toBe(
      "keep",
    );
    expect(claimAfterMove(snapshot(), "in_progress", agent("a"), true)).toBe(
      "claim",
    );
    expect(
      claimAfterMove(
        snapshot({ claimedBy: "a", status: "in_review" }),
        "live",
        agent("a"),
        false,
      ),
    ).toBe("release");
  });

  it("claims for an agent starting unclaimed work", () => {
    expect(claimAfterMove(snapshot(), "in_progress", agent("a"))).toBe("claim");
    expect(claimAfterMove(snapshot(), "in_progress", owner)).toBe("keep");
    expect(
      claimAfterMove(snapshot({ claimedBy: "a" }), "in_progress", agent("a")),
    ).toBe("keep");
  });

  it("releases the claim when work goes live", () => {
    expect(
      claimAfterMove(
        snapshot({ claimedBy: "a", status: "in_review" }),
        "live",
        owner,
      ),
    ).toBe("release");
    expect(
      claimAfterMove(snapshot({ status: "in_review" }), "live", owner),
    ).toBe("keep");
  });

  it("keeps the claim on other moves", () => {
    expect(
      claimAfterMove(
        snapshot({ claimedBy: "a", status: "in_progress" }),
        "in_pr",
        agent("a"),
      ),
    ).toBe("keep");
    expect(
      claimAfterMove(
        snapshot({ claimedBy: "a", status: "in_progress" }),
        "todo",
        agent("a"),
      ),
    ).toBe("keep");
  });
});
