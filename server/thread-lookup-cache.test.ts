import { describe, expect, it } from "vitest";
import { busyThreads, createThreadOwnerIndex, hasThread, taskIn, taskInSnapshot } from "./thread-lookup.ts";

describe("thread membership edits", () => {
  it("returns the first current duplicate, including a replacement before the cached position", () => {
    const tasks = [{ threadId: "first", busy: true }, { threadId: "second", busy: false }];
    expect(hasThread(tasks, "second")).toBe(true);
    expect(taskIn(tasks, "second")).toBe(tasks[1]);
    tasks[0] = { threadId: "second", busy: true };
    expect(taskIn(tasks, "second")).toBe(tasks[0]);
    expect(hasThread(tasks, "first")).toBe(false);
    expect(busyThreads(tasks, new Set(), () => true)).toBe(2);
  });

  it("indexes each Store task-list snapshot and reads current task contents", () => {
    const second = { threadId: "b", busy: false };
    const first = [second];
    expect(taskInSnapshot(first, "b")).toBe(second);
    second.busy = true;
    expect(taskInSnapshot(first, "b")?.busy).toBe(true);
    const replacement = [{ threadId: "b", busy: false }, second];
    expect(taskInSnapshot(replacement, "b")).toBe(replacement[0]);
  });

  for (const membership of ["mutable", "tracked"] as const) {
    it(`finds an additional owner of an existing thread with ${membership} membership`, () => {
      const index = createThreadOwnerIndex<{ threadId: string }>(membership);
      const bots = [{ id: "bot", tasks: [{ threadId: "chat" }] }];
      const groups = [{ id: "room", tasks: [] as { threadId: string }[] }];
      const owners = () => {
        const ids: string[] = [];
        index.visit(bots, groups, "chat", (kind, id) => ids.push(kind + "/" + id));
        return ids;
      };
      expect(owners()).toEqual(["bot/bot"]);
      if (membership === "mutable") groups[0]!.tasks.push({ threadId: "chat" });
      else {
        groups[0]!.tasks = [{ threadId: "chat" }];
        index.invalidate();
      }
      expect(owners()).toEqual(["bot/bot", "group/room"]);
    });
  }
});
