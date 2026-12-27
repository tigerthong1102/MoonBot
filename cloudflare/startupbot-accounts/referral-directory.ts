import { json } from "../control-plane/src/http";
import { referralTotalsQuery } from "./referral-access";

export const pageSize = 20;

type Entry = {code:string; email:string; visits:number; joins:number; mail:number; position:number|null};

export async function directory(db:D1Database, offset:number, role:"owner"|"admin", edition:object, query:string) {
  // Rank the complete population before searching. Equal signup counts tie.
  const active = `WITH active AS (
    SELECT c.code, u.email, coalesce(a.visits,0) visits,
      (SELECT count(*) FROM sb_friend_joins j WHERE j.code=c.code) joins,
      (SELECT count(*) FROM sb_friend_mail m WHERE m.code=c.code) mail
    FROM sb_friend_codes c JOIN "user" u ON u.id=c.owner
    LEFT JOIN sb_friend_activity a ON a.code=c.code
    WHERE a.visits>0 OR joins>0 OR mail>0
  )`;
  const source = `, ranked AS (
      SELECT *, CASE WHEN joins>0 THEN rank() OVER (ORDER BY joins DESC) END position FROM active
    ) SELECT * FROM ranked WHERE instr(lower(code),?1)>0 OR instr(lower(email),?1)>0`;
  const sql = active + source + " ORDER BY joins DESC, visits DESC, code LIMIT ? OFFSET ?";
  const page = db.prepare(sql).bind(query,pageSize+1,offset);
  // The directory, global totals and country shares must see the same signups.
  const queries = [page,referralTotalsQuery(db)];
  if (!offset) queries.push(db.prepare(`SELECT j.country,count(*) AS joins
    FROM sb_friend_joins j JOIN sb_friend_codes c ON j.code=c.code WHERE c.owner IS NOT NULL
    GROUP BY j.country ORDER BY j.country IS NULL, joins DESC, j.country`));
  const [records,summary,countries] = await db.batch<Record<string,string|number|null>>(queries);
  const rows=(records.results as Entry[]).slice(0,pageSize).map(({email,code,visits,joins,mail,position})=>({
    code,visits,joins,mail,email,position,
  }));
  return json({ ...edition, totals:summary.results[0], role, rows, more:records.results.length>pageSize,
    ...(countries && {countries:countries.results}) });
}
