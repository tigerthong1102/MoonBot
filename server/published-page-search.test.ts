import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { searchMessagesInDatabase } from "./message-search-query.ts";

describe("published-page search preview", () => {
  it("projects typed receipt titles before slicing and leaves ordinary results and matching offsets unchanged", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE messages(thread_id TEXT, id TEXT, at INTEGER, role TEXT, kind TEXT, text TEXT, json TEXT)");
      const write = db.prepare("INSERT INTO messages VALUES ('t', ?, ?, 'bot', 'text', ?, ?)");
      const raw = "Padding ".repeat(25) + "/api/published-pages/q-fixture/?omb_page_code=local-marker";
      write.run("owner", 5, raw, JSON.stringify({publishedPage: {state:"live", visibility:"owner", title:"Bản mới"}}));
      write.run("bad-title", 4, raw, JSON.stringify({publishedPage: {state:"live", title:"/api/owner-page-files/test"}}));
      write.run("grant-title", 3, raw, JSON.stringify({publishedPage: {title:"?omb_page_code=local-marker"}}));
      write.run("future", 2, raw, JSON.stringify({publishedPage: "unknown-format"}));
      write.run("ordinary", 1, "Keep local-marker in an ordinary conversation", "{}");
      const hits = searchMessagesInDatabase(db, "local-marker", 10, "t");
      expect(hits.map(({messageId, snippet}) => [messageId, snippet])).toEqual([
        ["owner","Bản mới"], ["bad-title",""], ["grant-title",""], ["future",""], ["ordinary","Keep local-marker in an ordinary conversation"],
      ]);
      expect(hits[0]?.matchLength).toBe(0);
      const plain = hits[4]!;
      expect(plain.snippet.slice(plain.matchStart, plain.matchStart + plain.matchLength)).toBe("local-marker");
      expect(searchMessagesInDatabase(db, "local-marker", 10, "other")).toEqual([]);
    } finally { db.close(); }
  });
});
