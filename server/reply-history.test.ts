import { join } from "node:path";
import { expect, it } from "vitest";
import { DATA_DIR } from "./config.ts";
import { closeMessageDb, insertMessage, readBoundedThreadTail, readMessageText, readThread } from "./message-db.ts";

it("projects old assistant answers on reopen and incremental sync without migrating the original text", () => {
  const thread = "historical-echo";
  const legacy = join(DATA_DIR, "messages-historical-echo.json");
  const text = "[From user · word request · their own request]\n\nMARIGOLD";
  for (const role of ["user", "bot"] as const) {
    insertMessage(thread, { role, id: role, at: role === "user" ? 1 : 2, kind: "text", text });
  }
  closeMessageDb();
  expect(readThread(thread, legacy).messages.map(m => m.text)).toEqual([text, "MARIGOLD"]);
  expect(readBoundedThreadTail(thread, legacy, 2, 1_024).messages.map(m => m.text)).toEqual([text, "MARIGOLD"]);
  expect(readMessageText(thread, "bot")?.text).toBe(text);
  closeMessageDb();
});
