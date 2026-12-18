import { describe, expect, it } from "vitest";
import type { WireMessage } from "../shared/wire.ts";
import { assertLessonTurn, kenLesson, outsideLessons, privateLessonSettings, type LessonBinding } from "./ken-lesson.ts";
import { allowsTool, canUseMcpServer } from "../shared/tool-scope.ts";
import { TOOL_SCOPE_SUPPORT } from "../shared/tool-scope-support.ts";

it("does not treat MCP restrictions or Ask mode as native isolation in OpenCode", () => {
  expect(() => privateLessonSettings("opencodeGo", false)).toThrow(/tool-free/);
});

it("isolates the lesson from tools and the previous conversation across engine families", () => {
  for (const [engine, support] of Object.entries(TOOL_SCOPE_SUPPORT)) {
    if (support !== "native-and-mcp" && engine !== "claudeAgent") {
      for (const confined of [true, false]) {
        expect(() => privateLessonSettings(engine, confined)).toThrow(/tool-free/);
      }
      continue;
    }
    const settings = privateLessonSettings(engine, true);
    expect(settings).toMatchObject({ noTools: true, noEngineImages: true, mcpFromUserConfig: false,
      guestConfined: true, sessionReset: true, resumeCursor: undefined });
    expect(settings.toolScope.allow).toEqual([]);
    for (const name of ["bash", "read", "edit", "webfetch"]) {
      expect(allowsTool(settings.toolScope, { kind: "native", name })).toBe(false);
    }
    for (const name of ["agents", "phone", "data", "custom", "email", "hooks"]) {
      expect(canUseMcpServer(settings.toolScope, name)).toBe(false);
    }
  }
  expect(() => privateLessonSettings("claudeAgent", false)).toThrow(/tool-free/);
  expect(() => privateLessonSettings("unknown", true)).toThrow(/tool-free/);
  expect(privateLessonSettings("openai-compat", false)).not.toHaveProperty("guestConfined");
});

type Task = { threadId: string; projectId?: string; kenLesson?: LessonBinding; history: WireMessage[] };

function notebook() {
  const tasks: Task[] = [];
  const settings = { enabled: true, botId: "ken", user: "alice", hidden: "" };
  const create = (projectId = "one") => {
    const task: Task = { threadId: String(tasks.length), projectId, history: [] };
    tasks.push(task);
    const send = (text: string, change: Partial<WireMessage> = {}, reply = true) => {
      const history = task.history;
      const current: WireMessage = { role: "user", kind: "text", id: String(history.length), at: 0,
        sender: { id: settings.user, name: "Owner" }, text, ...change };
      history.push(current);
      const result = kenLesson({ ...settings, task, tasks, current, history, allowed: id => settings.hidden !== id,
        path: id => tasks[Number(id)]!.history, save: binding => { task.kenLesson = structuredClone(binding); } }, text);
      if (reply) history.push({ role: "bot", kind: "text", id: String(history.length), at: 0, text: "OK" });
      if (result) expect(result.text).not.toContain("skill_manage");
      return result?.text ?? "";
    };
    const teach = (name: string, step: string) => {
      send("/learn --teach " + name);
      send("/learn --step " + step);
      expect(send("/learn --review")).toContain(step);
      expect(send("/learn --save")).toContain("app saved");
    };
    return { task, send, teach };
  };
  return { create, settings, tasks };
}

describe("private CEO procedures", () => {
  const name = "Xưởng Bắc | Giao hàng";
  const use = "/learn --use " + name;
  const check = "Cấm giao trước 09:41.";
  it("answers the coach with the active draft but only records marked steps", () => {
    const { create } = notebook();
    const a = create(), b = create();
    a.send("/learn --teach " + name);
    a.send("/learn --step " + check);
    a.task.history.at(-1)!.text = "Which parcels are exempt?";
    const answer = a.send("Only sealed cartons.");
    expect(answer).toContain(name);
    expect(answer).toContain(check);
    expect(answer).toContain("Which parcels are exempt?");
    expect(answer).toContain("Only sealed cartons.");
    expect(a.send("Repeat my exception")).toContain("Only sealed cartons.");
    expect(b.send(use)).not.toContain(check);
    expect(a.send("/learn --review")).not.toContain("sealed cartons");
    expect(a.send("/learn --save")).toContain("app saved");
    expect(b.send(use)).toContain(check);
    expect(b.send("Apply")).not.toContain("sealed cartons");
    a.send("/learn --fix 1 Wait for inspection");
    expect(a.send("What do you need?")).toContain("Wait for inspection");
    expect(b.send("Apply")).not.toContain("Wait for inspection");
    a.send("/learn --cancel");
    expect(a.send("Check again")).not.toContain("Wait for inspection");
  });

  it("rejects a draft on a different branch or after ending the lesson", () => {
    const { create } = notebook();
    const a = create();
    a.send("/learn --teach " + name);
    a.send("/learn --step " + check);
    a.task.history[0]!.id = "new-branch";
    expect(a.send("Clarify")).not.toContain(check);
    a.send("/learn --teach " + name);
    a.send("/learn --step " + check);
    a.send("/learn --forget " + name);
    expect(a.send("Clarify again")).not.toContain(check);
  });

  it("separates tasks, companies, users, bots and projects even with identical chat titles", () => {
    const { create, settings, tasks } = notebook();
    const a = create(), b = create(), c = create(), blank = create();
    a.teach(name, check);
    b.teach("Xưởng Nam | Giao hàng", "Giao trước 07:30.");
    c.teach("Xưởng Bắc | Nhập hàng", "Nhập trước 08:05.");
    expect(a.send("Kiểm tra")).toContain(check);
    expect(b.send("Kiểm tra")).not.toContain(check);
    expect(c.send("Kiểm tra")).not.toContain(check);
    expect(blank.send("Kiểm tra")).toBe("");
    expect(tasks.filter(t => outsideLessons(tasks, blank.task.threadId)(t.threadId))).toEqual([blank.task]);
    expect(tasks.filter(t => outsideLessons(tasks, b.task.threadId)(t.threadId))).toEqual([b.task]);
    expect(create("two").send(use)).not.toContain(check);
    settings.user = "another";
    expect(create().send(use)).not.toContain(check);
    expect(() => a.send("/learn --show")).toThrow(/Only the teacher/);
    settings.user = "alice";
    settings.botId = "elsewhere";
    expect(create().send(use)).not.toContain(check);
    settings.botId = "ken";
    expect(blank.send(use.normalize("NFD"))).toContain(check);
    expect(blank.send("Kiểm tra")).not.toMatch(/08:05|07:30/);
    expect(JSON.stringify(a.task.kenLesson)).not.toMatch(/09:41|Xưởng Bắc/);
    a.task.projectId = "two";
    expect(blank.send("Kiểm tra")).not.toContain(check);
  });

  it("keeps the teacher after moving a folder without granting another project the procedure", () => {
    const { create, settings } = notebook();
    const source = create(), linked = create();
    source.teach(name, check);
    expect(linked.send(use)).toContain(check);
    source.task.projectId = "other";
    linked.task.projectId = "other";
    const open = () => assertLessonTurn("ken", source.task, { sender: { id: settings.user } });
    expect(open).not.toThrow();
    expect(source.send("/learn --show")).toContain(check);
    expect(linked.send("Check")).not.toContain(check);
    expect(create("other").send(use)).not.toContain(check);
    settings.user = "ben";
    expect(open).toThrow(/Only the teacher/);
    settings.user = "alice";
    delete source.task.projectId;
    expect(open).not.toThrow();
    expect(source.send("/learn --forget " + name)).toContain("removed");
    expect(source.send("Check")).not.toContain(check);
    const root = create();
    delete root.task.projectId;
    root.send("/learn --teach " + name);
    root.task.projectId = "other";
    expect(root.send("/learn --cancel")).toContain("Draft closed");
  });

  it("requires review of the exact steps, follows corrections and stops on an edited branch or missing source", () => {
    const { create, settings, tasks } = notebook();
    const a = create(), b = create();
    a.teach(name, check);
    expect(b.send(use)).toContain(check);
    const replacement = "Giao sau 10:45.";
    a.send("/learn --fix 1 " + replacement);
    expect(a.send("/learn --save")).not.toContain("app saved");
    expect(b.send("check")).toContain(check);
    a.send("/learn --review");
    expect(a.send("/learn --save")).toContain("app saved");
    expect(b.send("/learn --show")).toContain(replacement);
    expect(b.send("check")).not.toContain(check);
    settings.hidden = a.task.threadId;
    expect(b.send("check")).not.toContain(replacement);
    settings.hidden = "";
    const fix = a.task.history.find(m => m.text?.includes(replacement))!;
    fix.text = "/learn --fix 1 edited";
    expect(b.send("check")).not.toMatch(/edited|10:45/);
    tasks.shift();
    expect(b.send("check")).toContain("No verified procedure");
  });

  it("rejects a stale review, a missing answer, parallel duplicate saves and an unconfirmed deletion", () => {
    const { create } = notebook();
    const a = create(), b = create();
    for (const chat of [a, b]) {
      chat.send("/learn --teach " + name);
      chat.send("/learn --step " + check);
      chat.send("/learn --review", {}, false);
      expect(chat.send("/learn --save")).not.toContain("app saved");
      chat.send("/learn --review");
    }
    const first = a.task.history.find(m => m.text?.includes(check))!;
    first.text = "/learn --step changed";
    expect(a.send("/learn --save")).not.toContain("app saved");
    expect(b.send("/learn --save")).toContain("app saved");
    a.send("/learn --review");
    expect(a.send("/learn --save")).not.toContain("app saved");
    b.send("/learn --forget Xưởng Mới | Giao hàng");
    expect(b.send("check")).toContain(check);
    b.send("/learn --forget " + name);
    expect(b.send("check")).not.toContain(check);
  });

  it("only lets the teacher wake a lesson, including after linking or forgetting", () => {
    const { create } = notebook();
    const source = create(), linked = create(), blank = create();
    const sender = { id: "alice" };
    const peer = { sender, coordination: { resumed: false } };
    expect(() => assertLessonTurn("ken", blank.task, peer)).not.toThrow();
    source.teach(name, check);
    linked.send(use);
    for (const chat of [source, linked]) {
      const task = structuredClone(chat.task);
      expect(() => assertLessonTurn("ken", task, { sender })).not.toThrow();
      for (const request of [peer, undefined, { sender: { id: "ben" } }, { sender, commsDepth: 1 },
        { sender, automationSource: "schedule" }, { sender, cardContinuation: true }, { sender, relayed: true }]) {
        expect(() => assertLessonTurn("ken", task, request)).toThrow(/Only the teacher/);
      }
    }
    source.send("/learn --forget " + name);
    expect(() => assertLessonTurn("ken", source.task, peer)).toThrow(/Only the teacher/);
  });

  it("does not promote ordinary text, disabled training, calls, relays, guest prompts or automated lines", () => {
    const { create, settings } = notebook();
    const a = create();
    expect(a.send("/learn --teach Pick orders")).toContain("company | task");
    expect(a.send("/learn --teach [Tên công ty] | Đóng gói")).toContain("company | task");
    expect(a.task.kenLesson).toBeUndefined();
    a.teach(name, check);
    const before = structuredClone(a.task.kenLesson);
    for (const extra of [{ via: "api" as const }, { relayed: true }, { automated: true }, { webhookPost: true }, { role: "bot" as const }]) {
      expect(() => a.send("check", extra)).toThrow(/Only the teacher/);
      expect(() => a.send("/learn --forget " + name, extra)).toThrow(/Only the teacher/);
    }
    expect(a.task.kenLesson).toEqual(before);
    settings.enabled = false;
    expect(a.send("check")).toBe("");
    expect(create().send(use)).not.toContain(check);
    settings.enabled = true;
    expect(a.send("check")).toContain(check);
    a.send("/learn --teach Different | Task");
    expect(a.send("check")).not.toContain(check);
    expect(a.send(use)).toContain(check);
  });
});
