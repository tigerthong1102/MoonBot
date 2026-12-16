import { describe, expect, it } from "vitest";
import type { WireMessage } from "../shared/wire.ts";
import { expandLearnTurnText, lessonSuggestion, prepareLesson } from "./skill-learn.ts";

function session() {
  const history: WireMessage[] = [];
  function turn(text: string, options?: Partial<WireMessage>) {
    const message: WireMessage = { id: String(history.length), role: "user", kind: "text", text, at: 0, ...options };
    history.push(message);
    return prepareLesson(text, message, history);
  }
  return { history, turn };
}
describe("owner-taught procedures", () => {
  it("gives Ken one chance to offer a relevant lesson without repeating earlier tips or prompting automations", () => {
    const { history, turn } = session();
    turn("Tôi phải sửa từng báo cáo tuần vì quy trình của bên tôi khác.");
    const current = history[0]!;
    const hint = lessonSuggestion(current, history);
    expect(hint).toContain("/learn --teach");
    expect(hint).toContain("in their language");
    expect(hint).toContain("urgent work");
    expect(hint).toContain("refusals");
    expect(lessonSuggestion(undefined, history)).toBe("");
    for (const change of [{automated:true}, {relayed:true}, {via:"api" as const}, {text:"/learn --review"}])
      expect(lessonSuggestion({...current,...change},history)).toBe("");
    turn("Thử `/learn --teach Xưởng Bắc · kiểm tra đơn`", {role:"bot"});
    turn("Đừng gợi ý thêm.");
    const restored = JSON.parse(JSON.stringify(history)) as WireMessage[];
    expect(lessonSuggestion(restored.at(-1),restored)).toBe("");
    expect(lessonSuggestion(current,[current])).toBe(hint);
    expect(lessonSuggestion(current,[{...current,text:"/learn --cancel"},current])).toBe("");
  });

  it("reconstructs reviewed owner steps from the active branch and uses the existing skill writer only on save", () => {
    const { history, turn } = session();
    expect(turn("/learn --teach Công ty A · chốt tháng")?.publish).toBe(false);
    turn("/learn --step Lấy sổ cũ");
    turn("/learn --step Đối soát từng chi nhánh");
    expect(turn("/learn --save")?.publish).toBe(false);
    turn("/learn --review");
    turn("/learn --fix 1 Lấy bản xuất đã duyệt");
    expect(turn("/learn --save")?.publish).toBe(false);
    const preview = turn("/learn --review")!;
    expect(preview.text).toContain("Lấy bản xuất đã duyệt");
    expect(preview.text).not.toContain("Lấy sổ cũ");
    const save = turn("/learn --save")!;
    const restored: WireMessage[] = JSON.parse(JSON.stringify(history));
    expect(prepareLesson("/learn --save", restored.at(-1), restored)).toEqual(save);
    expect(save.publish).toBe(true);
    expect(save.text).toContain("skill_manage");
    expect(save.text).not.toContain("Inventory every source");
    expect(save.text).toContain("Save privately");
    expect(prepareLesson("/learn --save", restored.at(-1), restored, false)).toMatchObject({ publish: false });
    expect(expandLearnTurnText("/learn --sav")).not.toContain("skill_manage");
    expect(save.text).toContain('["Lấy bản xuất đã duyệt","Đối soát từng chi nhánh"]');
    expect(turn("/learn --save")?.publish).toBe(false);
  });
  it("leaves ordinary messages alone and isolates authors, branches and lessons", () => {
    const { turn } = session();
    expect(turn("please share a training idea")).toBeUndefined();
    expect(expandLearnTurnText("/learn --save")).not.toContain("skill_manage");
    const sender = { id:"person", name:"Person" };
    turn("/learn --teach First", { sender });
    turn("/learn --step First rule", { sender });
    turn("/learn --cancel", { sender });
    expect(turn("/learn --review", { sender })?.text).not.toContain("First rule");
    turn("/learn --teach New", { sender });
    turn("/learn --step Keep", { sender });
    for (const extra of [{ role: "bot" as const }, { relayed:true }, { automated:true }, { via:"api" as const },
      { sender:{id:"different",name:"Other"} }, { webhookPost:true }]) {
      turn("/learn --step Never include this", { sender, ...extra });
    }
    const preview = turn("/learn --review", { sender })!;
    expect(preview.text).toContain("Keep");
    expect(preview.text).not.toMatch(/First rule|Never include this/);
    expect(turn("/learn --save", { sender, via:"call" })?.publish).toBe(false);
    expect(turn("/learn --save", { sender:{ id:"different", name:"Other" } })?.publish).toBe(false);
  });
  it("rejects partial, malformed, changed or oversized lessons", () => {
    const { turn } = session();
    turn("/learn --teach Orders");
    turn("/learn --review");
    expect(turn("/learn --save")?.publish).toBe(false);
    turn("/learn --step Verify order");
    expect(turn("/learn --fix 9 Unknown")?.text).toContain("Invalid step");
    turn("/learn --review");
    turn("/learn --step " + "x".repeat(12001));
    expect(turn("/learn --save")?.publish).toBe(false);
  });
});
