import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export function database() {
  const sql = new DatabaseSync(":memory:");
  sql.exec('PRAGMA foreign_keys=ON; CREATE TABLE "user" (id TEXT PRIMARY KEY);');
  sql.exec(readFileSync(new URL("./migrations/0025_discovery.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("./migrations/0026_discovery_metrics.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("./migrations/0027_discovery_pin.sql", import.meta.url), "utf8"));
  return {
    sql,
    account(id) {
      sql.prepare('INSERT OR IGNORE INTO "user" (id) VALUES (?)').run(id);
    },
    prepare(query) {
      const stmt = sql.prepare(query);
      const bind = (...values) => ({
        query: query.startsWith("SELECT "),
        first: async () => stmt.get(...values),
        run: async () => ({ meta: stmt.run(...values) }),
        all: async () => ({ results: stmt.all(...values) }),
      });
      return { ...bind(), bind };
    },
    batch: (items) => Promise.all(items.map((item) => (item.query ? item.all() : item.run()))),
  };
}

export async function feed(lang, region, detected, rank) {
  const listing = (site) =>
    rank(
      ["Latest", "New models", "Robot", "Skills", "Budget", "Video", "Coding", "Funding"].map((title, i) => ({
        title,
        href: "https://" + site + ".startupbot.ai/" + lang + "/" + site + "/test-" + i + "/",
      })),
    );
  return { blog: listing("blog"), news: listing("news"), detected };
}
