import { describe, expect, it } from "vitest";
import type { SessionRecord } from "../sessions.ts";
import { createSkillReviewAccess } from "./skill-review-host.ts";

describe("skill review sessions", () => {
  it("retains installation scope limits when checking both visibility and thread ownership", () => {
    const session: SessionRecord = {
      id: "paired", tokenHash: "0".repeat(64), label: "paired", scopes: ["client", "admin"],
      installation: "installation", createdAt: 1, lastSeenAt: 1, expiresAt: 100,
    };
    let shared = true;
    let own = true;
    const access = createSkillReviewAccess({
      team: true, session: id => id === session.id ? session : null,
      visible: auth => shared || auth.scopes.includes("admin"), level: () => "chat",
      threadRefusal: auth => own || (auth.kind === "session" && auth.session.scopes.includes("admin")) ? null : "not your thread",
    });
    expect(access.mayReview("paired", "bot", "thread")).toBe(true);
    shared = false;
    expect(access.mayReview("paired", "bot", "thread")).toBe(false);
    shared = true;
    own = false;
    expect(access.mayReview("paired", "bot", "thread")).toBe(false);
    expect(session.scopes).toEqual(["client", "admin"]);
  });
});
