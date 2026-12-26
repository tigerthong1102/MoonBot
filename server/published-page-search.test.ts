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
      write.run("null", 6, raw, JSON.stringify({publishedPage: null}));
      write.run("cut", 7, raw, JSON.stringify({publishedPage: {title:"Q".repeat(254) + "/api/owner-page-files/test"}}));
      write.run("object", 8, raw, JSON.stringify({publishedPage: {title: {hidden: "local-marker"}}}));
      write.run("array", 9, raw, JSON.stringify({publishedPage: {title: ["local-marker"]}}));
      write.run("corrupt", 10, raw, "{");
      const app = db.prepare("INSERT INTO messages VALUES ('t', ?, 11, 'bot', 'app', ?, ?)");
      app.run("app", raw, JSON.stringify({publishedPage: {state:"live", visibility:"owner", title:"Bài viết"}}));
      app.run("no-receipt", raw, "{}");
      app.run("bad-app", raw, "{");
      expect(searchMessagesInDatabase(db, "viết")).toMatchObject([
        { messageId: "app", kind: "app", snippet: "Bài viết", matchStart: 4, matchLength: 4 },
      ]);
      const hits = searchMessagesInDatabase(db, "local-marker", 10, "t");
      expect(hits.map(({messageId, snippet}) => [messageId, snippet])).toEqual([
        ["ordinary","Keep local-marker in an ordinary conversation"],
      ]);
      expect(searchMessagesInDatabase(db, "local-marker", 1, "t")).toEqual(hits);
      expect(searchMessagesInDatabase(db, "omb_page_code")).toEqual([]);
      expect(searchMessagesInDatabase(db, "owner-page-files")).toEqual([]);
      expect(searchMessagesInDatabase(db, "QQQ")).toEqual([]);
      expect(searchMessagesInDatabase(db, "MỚI")).toMatchObject([
        { messageId: "owner", snippet: "Bản mới", matchStart: 4, matchLength: 3 },
      ]);
      const plain = hits[0]!;
      expect(plain.snippet.slice(plain.matchStart, plain.matchStart + plain.matchLength)).toBe("local-marker");
      expect(searchMessagesInDatabase(db, "local-marker", 10, "other")).toEqual([]);
    } finally { db.close(); }
  });
});
