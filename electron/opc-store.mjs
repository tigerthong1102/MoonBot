import { localDrafts } from "./opc-ollama.mjs";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { companyStore } from "../apps/ai-pilot/opc.mjs";
import { Fault } from "../apps/ai-pilot/ledger.mjs";

export function openLocalCompany(directory, http = fetch) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, "companies.sqlite"));
  let company;
  try {
    db.exec("PRAGMA secure_delete=ON");
    company = companyStore(db, { localOnly: true });
  } catch (error) {
    db.close();
    throw error;
  }
  const drafts=localDrafts(http,id=>execute({action:"read",id}).data,execute);
  return {
    close() { drafts.close(); db.close(); },
    run(body) {
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.hasOwn(body,"account") || Object.hasOwn(body,"owner")) return { error: "opc_invalid" };
      if (body.action==="localDraft") return drafts.generate(body);
      return execute(body);
    },
  };
  function execute(body,generated) {
    try {
      db.exec("BEGIN IMMEDIATE");
      const data = company("desktop", body, { freshDraft: true, generated });
      db.exec("COMMIT");
      return { data };
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      return { error: error instanceof Fault ? error.message : "error" };
    }
  }
}
