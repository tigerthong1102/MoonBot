import { normalizeAccountEmail } from "../../../electron/control-plane-client.mjs";
import { digest } from "../ledger.mjs";
import { requireState as check } from "./periods.mjs";

export function stagingAudience(config) {
  const { admin, owners, invitedEmails } = config;
  check(typeof admin === "string" && admin.trim(), "identities");
  if (invitedEmails === undefined) {
    check(
      Array.isArray(owners) &&
        owners.length === 3 &&
        new Set(owners).size === 3 &&
        owners.every((id) => typeof id === "string" && id.trim() && id !== admin),
      "identities",
    );
    return owners;
  }
  check(owners === undefined && Array.isArray(invitedEmails) && invitedEmails.length === 3, "identities");
  const emails = invitedEmails.map(normalizeAccountEmail);
  check(emails.every(Boolean) && new Set(emails).size === 3, "identities");
  return emails.map((email) => digest("commercial-invite:" + email)).sort();
}

export class SandboxInvitations {
  #store;
  #admin;
  #slots;

  constructor(s, config) {
    check(
      s.environment === "sandbox" && config.environment === "sandbox" && config.invitedEmails,
      "staging_only",
    );
    this.#store = s;
    this.#admin = config.admin;
    this.#slots = stagingAudience(config);
    s.ledger.tx(() => {
      check(s.get("SELECT origin FROM ai_issuer")?.origin === config.accounts, "issuer_changed");
      s.db.exec(`CREATE TABLE IF NOT EXISTS ai_invitations(
        address TEXT PRIMARY KEY NOT NULL, owner TEXT UNIQUE, accepted INTEGER)`);
      const rows = s.all("SELECT address,owner FROM ai_invitations ORDER BY address");
      if (rows.length) {
        check(
          rows.length === 3 && rows.every((r, i) => r.address === this.#slots[i] && r.owner !== config.admin),
          "invitation_changed",
        );
      } else {
        for (const hash of this.#slots) s.run("INSERT INTO ai_invitations(address) VALUES(?)", hash);
      }
    });
  }

  // The issuer ID is permanent. An address can never transfer a paid seat to its next holder.
  accept(user, address) {
    const s = this.#store;
    check(s.db.isTransaction && user.id && user.id !== this.#admin, "staging_only");
    if (this.includes(user.id)) return;
    const email = normalizeAccountEmail(user.email);
    check(email && email === normalizeAccountEmail(address), "staging_only");
    const hash = digest("commercial-invite:" + email);
    check(this.#slots.includes(hash), "staging_only");
    check(
      s.run(
        "UPDATE ai_invitations SET owner=?,accepted=? WHERE address=? AND owner IS NULL",
        user.id,
        Date.now(),
        hash,
      ).changes === 1,
      "staging_only",
    );
  }

  includes(owner) {
    return !!this.#store.get("SELECT 1 FROM ai_invitations WHERE owner=?", owner);
  }

  map(fn) {
    return this.#store
      .all("SELECT owner FROM ai_invitations WHERE owner IS NOT NULL")
      .map((r) => fn(r.owner));
  }
}
