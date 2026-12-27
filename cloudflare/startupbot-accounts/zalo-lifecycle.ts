type Authority = {DB:D1Database; ZALO?:{retire(account:string):Promise<boolean>}};

export async function registerShopOwner(db:D1Database, account:string) {
  await db.prepare('INSERT OR IGNORE INTO sb_zalo_accounts(owner) SELECT id FROM "user" WHERE id=? AND emailVerified=1')
    .bind(account).run();
  return isShopOwner(db,account);
}

export async function isShopOwner(db:D1Database, account:string) {
  return !!await db.prepare('SELECT 1 FROM sb_zalo_accounts a JOIN "user" u ON a.owner=u.id WHERE a.owner=? AND a.retired=0 AND u.emailVerified=1')
    .bind(account).first();
}

export async function retireShops(env:Authority) {
  const bridge=env.ZALO;
  if(!bridge)return;
  const {results}=await env.DB.prepare("SELECT owner FROM sb_zalo_accounts WHERE retired=1 ORDER BY owner LIMIT 32").all<{owner:string}>();
  for(const {owner} of results) {
    if(await bridge.retire(owner).catch(()=>false))
      await env.DB.prepare("DELETE FROM sb_zalo_accounts WHERE retired=1 AND owner=?").bind(owner).run();
  }
}
