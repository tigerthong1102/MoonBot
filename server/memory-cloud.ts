import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { byteSize, memoryEntitlements, memoryScopes, type MemoryScope } from "../shared/account-memory.ts";
import { MAX_BUNDLE_BYTES, readMemoryBundle } from "../shared/memory-transfer.ts";

/** Supplied by the account service for the current authenticated session, never
 * by a request body. A gift and a purchase have identical storage semantics. */
export type MemoryCloudAccess = {
  account: string;
  optedIn: boolean;
  grants: readonly {plan:"cloud"; source:"purchase"|"gift"; mb?:number; until?:number}[];
};

export type MemoryCloudPatch = {
  generation: string;
  base: number;
  add?: unknown;
  remove?: readonly string[];
  restore?: readonly string[];
};

export class MemoryCloudConflict extends Error {}

/** Dormant sync storage for a trusted service. No public route, automatic
 * uploads, billing calls or database is created on normal app startup. */
export function memoryCloud(db: DatabaseSync, authorize: () => MemoryCloudAccess | undefined, enabled=false) {
  function access(scope: MemoryScope) {
    if (!enabled || !memoryScopes.includes(scope)) throw Error("disabled");
    const current=authorize();
    if (!current?.account || !current.optedIn) throw Error("disabled");
    const {cloudBytes}=memoryEntitlements(current.grants,Date.now(),true);
    if (!cloudBytes) throw Error("expired");
    return {account:current.account,cloudBytes};
  }

  function transaction<T>(work:()=>T) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS memory_stores(account TEXT PRIMARY KEY, generation TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memory_changes(
        revision INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL, scope TEXT NOT NULL, id TEXT NOT NULL,
        source TEXT, bytes INTEGER NOT NULL, UNIQUE(account,scope,id)
      );
      CREATE INDEX IF NOT EXISTS memory_feed ON memory_changes(account,scope,revision);`);
      const result=work();
      db.exec("COMMIT");
      return result;
    } catch (problem) {
      db.exec("ROLLBACK");
      throw problem;
    }
  }

  function status(account:string,scope:MemoryScope) {
    const {revision}=db.prepare("SELECT COALESCE(MAX(revision),0) AS revision FROM memory_changes WHERE account=? AND scope=?").get(account,scope)!;
    const {used}=db.prepare("SELECT COALESCE(SUM(bytes),0) AS used FROM memory_changes WHERE account=?").get(account)!;
    return {revision:Number(revision),used:Number(used)};
  }

  return {
    // The owner can erase remote data after opting out or after a grant expires.
    eraseAccount() {
      if (!enabled) throw Error("disabled");
      const account=authorize()?.account;
      if (!account) throw Error("disabled");
      return transaction(()=>{
        db.prepare("DELETE FROM memory_stores WHERE account=?").run(account);
        return db.prepare("DELETE FROM memory_changes WHERE account=?").run(account).changes;
      });
    },
    pull(scope:MemoryScope,after=0) {
      const {account,cloudBytes}=access(scope);
      if (!Number.isSafeInteger(after) || after<0) throw Error("cursor");
      return transaction(()=>{
        const head=status(account,scope);
        if (after>head.revision) throw new MemoryCloudConflict();
        let generation=db.prepare("SELECT generation FROM memory_stores WHERE account=?").get(account)?.generation;
        if (typeof generation!=="string") {
          generation=randomUUID();
          db.prepare("INSERT INTO memory_stores(account,generation) VALUES(?,?)").run(account,generation);
        }
        const changes=[];
        let cursor=after;
        // Bounded even if all records contain heavily escaped 512 KiB texts.
        for (const row of db.prepare("SELECT revision,id,source FROM memory_changes WHERE account=? AND scope=? AND revision>? ORDER BY revision LIMIT 32").iterate(account,scope,after)) {
          const source=row.source===null ? null : JSON.parse(String(row.source));
          changes.push({id:String(row.id),source});
          cursor=Number(row.revision);
          if (source) break;
        }
        return {...head,generation,cloudBytes,changes,cursor,more:cursor<head.revision};
      });
    },
    push(scope:MemoryScope,patch:MemoryCloudPatch) {
      const {account,cloudBytes}=access(scope);
      const remove=patch.remove??[];
      const restore=patch.restore??[];
      for (const ids of [remove,restore]) {
        if (!Array.isArray(ids) || ids.length>128 || ids.some(id=>typeof id!=="string" || !/^[0-9a-f]{64}$/u.test(id))) throw Error("invalid");
      }
      if (patch.add!==undefined && byteSize(JSON.stringify(patch.add))>MAX_BUNDLE_BYTES) throw Error("size");
      const sources=patch.add===undefined ? [] : readMemoryBundle(patch.add,scope);
      return transaction(()=>{
        // A pre-erasure upload can also have base zero. Require a pull from
        // the current store before accepting any writes, even the first one.
        const store=db.prepare("SELECT generation FROM memory_stores WHERE account=?").get(account);
        if (!store || patch.generation!==store.generation) throw new MemoryCloudConflict();
        const before=status(account,scope);
        if (patch.base!==before.revision) throw new MemoryCloudConflict();
        // A tombstone prevents an offline device from reviving a deleted source.
        const replace=db.prepare("INSERT OR REPLACE INTO memory_changes(account,scope,id,source,bytes) VALUES(?,?,?,?,?)");
        const find=db.prepare("SELECT bytes FROM memory_changes WHERE account=? AND scope=? AND id=?");
        let used=before.used;
        for (const id of remove) {
          const prior=find.get(account,scope,id);
          if (!prior?.bytes) continue;
          used-=Number(prior.bytes);
          replace.run(account,scope,id,null,0);
        }
        for (const source of sources) {
          const id=createHash("sha256").update(source.kind+"\0"+source.text).digest("hex");
          if (remove.includes(id)) throw Error("conflict");
          const prior=find.get(account,scope,id);
          if (prior?.bytes || (prior && !restore.includes(id))) continue;
          const bytes=byteSize(source.text);
          used+=bytes;
          if (used>cloudBytes) throw Error("full");
          replace.run(account,scope,id,JSON.stringify(source),bytes);
        }
        return {...status(account,scope),cloudBytes};
      });
    },
  };
}
