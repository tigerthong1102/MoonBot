import { capitalUSD, company, storage, top, variants } from "./company.mjs";
import { pathToFileURL } from "node:url";
export async function seed(s, generate) {
  if (s.has("seed.json") || s.has("journal.json")) throw Error("Already initialized");
  const ken = company("adaptive-council", s, generate);
  const draft = await ken.setup();
  const { duties, ...mandate } = await ken.ratify(draft);
  const org = { ...draft, ...mandate, desks: draft.desks.map((p, i) => ({ ...p, job: duties[i] })) };
  if (
    org.watch.includes("SPY") ||
    org.watch.length !== new Set(org.watch).size ||
    org.freezePct >= org.drawdownPct ||
    org.drawdownPct > 8 ||
    org.minCashPct < 10
  )
    throw Error("Review mandate before funding");
  const companies = {};
  for (const id of variants) {
    const bind = (p) => ({ ...p, model: id.startsWith("strong-") ? top : p.model });
    companies[id] = {
      ...org,
      desks: org.desks.map(bind),
      board: /-(council|both)$/.test(id) ? org.board.map(bind) : [],
    };
  }
  s.put("seed.json", {
    capitalUSD,
    market: "us",
    created: new Date().toISOString(),
    start: "2026-12-21",
    end: "2027-06-21",
    companies,
  });
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) await seed(storage(process.env.KEN_FUND));
