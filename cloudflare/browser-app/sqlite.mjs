import {DatabaseSync} from "node:sqlite";
import {closeSync, openSync, readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {exportData,restore,store} from "./workspace.mjs";

export function sqlite(filename=":memory:") {
  const db=new DatabaseSync(filename);
  function sql(query,...params) {
    const statement=db.prepare(query);
    if (statement.columns().length) return statement.all(...params).map(row=>({...row}));
    statement.run(...params);
    return [];
  }
  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try { const result=fn(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  return {
    start:(owner,notify=()=>{},...args)=>store(sql,transaction,owner,notify,...args),
    read:()=>exportData(sql), import:(snapshot,owner)=>restore(sql,transaction,snapshot,owner),
    close:()=>db.close(),
  };
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [, ,source,destination,owner]=process.argv;
  if (!source || !destination || !/^[a-f0-9]{64}$/.test(owner)) throw Error("Expected JSON path, new database path and expected owner digest");
  const snapshot=JSON.parse(readFileSync(source,"utf8"));
  closeSync(openSync(destination,"wx",0o600));
  const copy=sqlite(destination);
  try {
    copy.import(snapshot,owner);
    console.log("Restored and verified revision",copy.read().tables.meta[0].revision);
  } finally { copy.close(); }
}
