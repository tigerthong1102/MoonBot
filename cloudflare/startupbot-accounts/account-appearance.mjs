import homes from "../../ios/App/RegionalHomeCatalog.json" with { type:"json" };
import catalog from "../../public/animals/catalog.json" with { type:"json" };

const choices = {
  home: new Set(["", ...homes.designs.map(d => d.region + ":" + d.variant)]),
  mascot: new Set(["", ...catalog.animals
    .filter(({id,key}) => id === "animal-" + key)
    .flatMap(({id}) => [id, id + "-2", id + "-3"])]),
};
const reply = (data,status=200) => Response.json(data, {status,headers:{"cache-control":"private, no-store"}});

// The session chooses the owner. A device may update exactly one previously
// read field. Independent edits to the other field commute.
export async function accountAppearance(db, owner, input) {
  if (!owner) return reply({error:"account_required"},403);
  if (input.action === "appearance.save") {
    const {field, value, revision} = input;
    if (input.owner !== owner) return reply({error:"refresh_required"},409);
    if ((field !== "home" && field !== "mascot") || !choices[field].has(value) ||
        typeof revision !== "string" || revision.length > 36) return reply({error:"invalid_choice"},400);
    const next = crypto.randomUUID();
    const result = revision
      ? await db.prepare(`UPDATE account_appearance SET ${field}=?, ${field}_revision=? WHERE owner=? AND ${field}_revision=?`)
          .bind(value,next,owner,revision).run()
      : await db.prepare(`INSERT INTO account_appearance(owner,${field},${field}_revision) VALUES(?,?,?)
          ON CONFLICT(owner) DO UPDATE SET ${field}=excluded.${field}, ${field}_revision=excluded.${field}_revision
          WHERE account_appearance.${field}_revision=''`).bind(owner,value,next).run();
    if (result.meta.changes !== 1) return reply({error:"refresh_required"},409);
  } else if (input.action !== "appearance.read") return reply({error:"invalid_request"},400);
  const row = await db.prepare("SELECT home,mascot,home_revision,mascot_revision FROM account_appearance WHERE owner=?").bind(owner).first();
  return reply({owner,home:row?.home ?? "",mascot:row?.mascot ?? "",
    homeRevision:row?.home_revision ?? "",mascotRevision:row?.mascot_revision ?? ""});
}
