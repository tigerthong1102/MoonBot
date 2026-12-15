import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createRoutineReviewGate, reviewApplyLevel } from "./routine-review-gate.ts";
import { SKILL_REVIEW_MARKER } from "./skill-review.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function gate(clock: { at: number }) {
  const dir = mkdtempSync(join(tmpdir(), "omb-routine-review-"));
  dirs.push(dir);
  const statePath = join(dir, "skill-review-routines.json");
  return { statePath, gate: createRoutineReviewGate({ statePath, now: () => clock.at }) };
}

describe("routine review gate", () => {
  it("lets each routine have one review per day, spent when it starts, across restarts", () => {
    const clock = { at: new Date(2026, 11, 4, 9, 0).getTime() };
    const first = gate(clock);
    expect(first.gate.open({ routineId: "daily" })).toBe(true);
    expect(first.gate.open({ routineId: "daily" })).toBe(true);
    expect(first.gate.take("daily")).toBe(true);
    expect(first.gate.open({ routineId: "daily" })).toBe(false);
    expect(first.gate.take("daily")).toBe(false);
    expect(first.gate.take("weekly")).toBe(true);

    clock.at = new Date(2026, 11, 4, 23, 59).getTime();
    const restarted = createRoutineReviewGate({ statePath: first.statePath, now: () => clock.at });
    expect(restarted.open({ routineId: "daily" })).toBe(false);
    expect(restarted.take("daily")).toBe(false);

    clock.at = new Date(2026, 11, 5, 0, 1).getTime();
    expect(restarted.open({ routineId: "daily" })).toBe(true);
    expect(restarted.take("daily")).toBe(true);
    expect(restarted.take("daily")).toBe(false);
  });

  describe.sequential("remembers every routine reviewed today across a restart, however many", () => {
    // Keep all 501 durable claims on one live gate. Check recovery in batches so
    // a single test does not have to finish 501 synchronous disk flushes.
    const now = () => new Date(2026, 11, 4, 9, 0).getTime();
    let dir: string;
    let statePath: string;
    let live: ReturnType<typeof createRoutineReviewGate>;
    let claimed = 0;
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "omb-routine-review-"));
      statePath = join(dir, "skill-review-routines.json");
      live = createRoutineReviewGate({ statePath, now });
    });
    afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

    it.each([100, 200, 300, 400, 501])("recovers all %i claims from disk", count => {
      while (claimed < count) {
        expect(live.take(`routine-${claimed}`)).toBe(true);
        claimed++;
      }
      const restarted = createRoutineReviewGate({ statePath, now });
      for (let index = 0; index < count; index++) expect(restarted.take(`routine-${index}`)).toBe(false);
    });
  });

  it("only proposes a skill change from a routine's conversation, for the owner to confirm", () => {
    expect(reviewApplyLevel("full-access", true)).toBe("propose");
    expect(reviewApplyLevel("self", true)).toBe("propose");
    expect(reviewApplyLevel(null, true)).toBeNull();
    expect(reviewApplyLevel("self", false)).toBe("self");
    expect(reviewApplyLevel(null, false)).toBeNull();
  });

  it("starts no review when the day's claim cannot be saved", () => {
    const clock = { at: new Date(2026, 11, 4, 9, 0).getTime() };
    const dir = mkdtempSync(join(tmpdir(), "omb-routine-review-"));
    dirs.push(dir);
    const blocker = join(dir, "not-a-folder");
    writeFileSync(blocker, "");
    const unsaved = createRoutineReviewGate({ statePath: join(blocker, "skill-review-routines.json"), now: () => clock.at });
    expect(unsaved.take("daily")).toBe(false);
    expect(unsaved.open({ routineId: "daily" })).toBe(true);
  });

  it("never counts the review's own runs", () => {
    const clock = { at: new Date(2026, 11, 4, 9, 0).getTime() };
    const { gate: routineGate } = gate(clock);
    expect(routineGate.open({ routineId: "daily", prompt: `${SKILL_REVIEW_MARKER} for an assistant named Ada.` })).toBe(false);
    expect(routineGate.open({ routineId: "daily", turnText: `echo: ${SKILL_REVIEW_MARKER}` })).toBe(false);
    expect(routineGate.open({ routineId: "" })).toBe(false);
    expect(routineGate.take("")).toBe(false);
    expect(routineGate.open({ routineId: "daily", prompt: "Summarise the inbox." })).toBe(true);
  });
});
