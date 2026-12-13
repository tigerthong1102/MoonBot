export function outcomeHistory(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS opc_outcomes(
      owner TEXT NOT NULL, company TEXT NOT NULL, task TEXT NOT NULL,
      kind TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, reviewed INTEGER,
      sourceUpdated INTEGER NOT NULL, archived INTEGER NOT NULL, calls INTEGER, providerMicros INTEGER,
      manual INTEGER, spent INTEGER, corrected INTEGER,
      PRIMARY KEY(owner,company,task));
    CREATE TRIGGER IF NOT EXISTS opc_drop_outcomes AFTER DELETE ON opc_companies BEGIN
      DELETE FROM opc_outcomes WHERE owner=OLD.owner AND company=OLD.id;
    END;
  `);
  const save = db.prepare("INSERT INTO opc_outcomes VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  const clear = db.prepare("DELETE FROM opc_outcomes WHERE owner=? AND company=?");
  const totals = db.prepare(`SELECT count(*) AS total, sum(status='accepted') AS accepted,
    sum(status='rejected') AS rejected, sum(status='abandoned') AS abandoned,
    count(spent) AS recorded, sum(corrected) AS corrected,
    CASE WHEN count(spent)=count(*) THEN sum(coalesce(manual,0)-spent) END AS savedMinutes,
    CASE WHEN count(calls)=count(*) THEN sum(calls) END AS modelCalls,
    CASE WHEN count(providerMicros)=count(*) THEN sum(providerMicros) END AS providerCostMicros
    FROM opc_outcomes WHERE owner=? AND company=?`);
  return {
    archive(owner,id,tasks,now) {
      for (const task of tasks) {
        const m = task.measurement;
        save.run(owner,id,task.id,task.kind,task.status==="review" ? "abandoned" : task.status,
          task.createdAt,task.reviewedAt ?? null,task.sourceUpdatedAt,now,
          task.modelCalls ?? null,task.providerCostMicros ?? null,
          m?.manualMinutes ?? null,m?.spentMinutes ?? null,m ? Number(m.corrected) : null);
      }
    },
    clear(owner,id) { clear.run(owner,id); },
    summary(owner,id) {
      const row = totals.get(owner,id);
      return row.total ? {pastOutcomes:row} : {};
    },
  };
}
