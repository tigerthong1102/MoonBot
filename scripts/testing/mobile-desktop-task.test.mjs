import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { needsDesktop } from "../../apps/ai-pilot/mobile-desktop-task.mjs";
it.each([
  "Would you run a word count on my computer",
  "Mở Excel",
  "Nhờ mở Excel",
  "Mở ứng dụng quản lý kho",
  "Please launch the app Acme Books",
  "Mở Microsoft Word",
  "Open /Users/me/Documents/report.pdf",
  "Mở tệp doanh-thu.xlsx",
  "Nhờ bạn mở MISA",
  "Hãy đối chiếu sổ sách trong MISA",
  "Nhập hóa đơn vào MISA",
  "Please open the file on my computer",
  "Update the totals in Excel",
  "Please take a screenshot of my desktop",
  "Find the invoice in my Downloads folder",
  "Install the software on my cloud PC",
  "Could you launch Google Chrome?",
  "Run npm test in my terminal",
  "Move the report from my laptop to my desktop",
])("routes a local operation before inference: %s", (prompt) =>
  expect(needsDesktop(prompt, "text")).toBe(true),
);
it.each([
  "Hướng dẫn tôi mở MISA",
  "Nhờ bạn hướng dẫn tôi mở Excel",
  "Viết công thức Excel tính thuế",
  "Mở rộng bài viết về ứng dụng quản lý kho",
  "Explain how to open Microsoft Word",
  "Explain how QuickBooks works",
  "Run a word count on the following paragraph",
  "Run word count on this text",
  "How do I install Excel on my cloud PC?",
  "Please explain how to take a screenshot of my desktop",
  "Write a script to rename files on my laptop",
  "Compare cloud PCs with laptops",
  "Dịch tài liệu này sang tiếng Anh",
  "Lập kế hoạch chiến dịch",
])("keeps text work in standalone chat: %s", (prompt) => expect(needsDesktop(prompt, "text")).toBe(false));
it("keeps new suggestions out of automatic draft delivery", () => {
  expect(needsDesktop("Find the invoice in my Downloads folder", "text", false)).toBe(false);
  expect(needsDesktop("Open Excel", "text", false)).toBe(true);
});
it("respects explicit routing for other desktop-only tools", () =>
  expect(needsDesktop("Thực hiện trên ứng dụng nội bộ", "desktop")).toBe(true));

it("keeps mobile memory exclusions aligned with the desktop request patterns", () => {
  const rules = readFileSync("apps/ai-pilot/mobile-desktop-task.mjs","utf8");
  const ios = readFileSync("ios/Sources/CompanionCore/DeviceMemory.swift","utf8");
  const android = readFileSync("android/core/src/main/kotlin/com/openmausbot/companion/core/DeviceSource.kt","utf8");
  const patterns = [...rules.matchAll(/const (\w+)\s*=\s*\/(.+?)\/iu;/gu)];
  const web = readFileSync("shared/web-intent.ts","utf8");
  const intents = [...web.matchAll(/\/(.+?)\/iu?\.test\(text\)/gu)].slice(1);
  expect(intents.length).toBe(3);
  for (const [,pattern] of intents) {
    expect(ios).toContain(pattern);
    expect(android).toContain(pattern);
  }
  expect(patterns.length).toBe(10);
  for (const [,name,pattern] of patterns) {
    expect(ios).toContain('let '+name+' = #"'+pattern+'"#');
    expect(android).toContain('val '+name+' = Regex("""'+pattern+'"""');
  }
});
