// The Worker owns a SQLite-backed Durable Object, never a local database file.
export class DatabaseSync {
  constructor(storage) {
    this.storage=storage;
    this.sql=storage.sql;
    this.isTransaction=false;
  }
  exec(query) {
    if(query==="PRAGMA synchronous=FULL")return; // Replication and fsync are managed by Durable Objects.
    query=query.replace(/PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;/g,'');
    if(query.trim()) this.sql.exec(query).toArray();
  }
  prepare(query) {
    const all=(...args)=>this.sql.exec(query,...args).toArray();
    return {all,get:(...a)=>all(...a)[0],run:(...a)=>{
      all(...a);
      return this.sql.exec("SELECT changes() AS changes,last_insert_rowid() AS lastInsertRowid").one();
    }};
  }
  tx(fn) {
    const outer=this.isTransaction;
    return this.storage.transactionSync(()=>{
      this.isTransaction=true;
      try {return fn()} finally {this.isTransaction=outer}
    });
  }
}
