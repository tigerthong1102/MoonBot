// A selected account may be useful to display even when the account list is incomplete.
// It cannot establish that a sibling account is absent after removal.
const ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const TOOLKIT = /^(?!__proto__$)[A-Za-z0-9_][A-Za-z0-9_-]*$/i;

type Account = { id?: string; status?: string; user_id?: string | null; toolkit?: { slug?: string } };
type Toolkit = { slug?: string; is_no_auth?: boolean; connected_account?: { id?: string; status?: string } | null };

function knownStatus(status?: string): status is string {
  return !!status && status.trim() === status && !/^unknown$/i.test(status);
}

// Older project keys may omit user_id. An explicit contradiction invalidates
// the entire filtered response, including a matching ID on a different page.
export function wrongAccountOwner(accounts: Account[], user: string): boolean {
  return accounts.some((account) => account.user_id != null && account.user_id !== user);
}

export function uniqueAccountForUser(accounts: Account[], user: string, id: string): Account | undefined {
  if (wrongAccountOwner(accounts, user)) return;
  const matches = accounts.filter((account) => account.id === id);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Both paged reads must have ended normally before checking their contents. */
export function accountRowsAgree(accounts: Account[], toolkits: Toolkit[], user: string): boolean {
  const byId = new Map<string, { slug: string; status: string }>();
  for (const account of accounts) {
    const slug = account.toolkit?.slug;
    if (!slug || !TOOLKIT.test(slug) || !account.id || !ACCOUNT_ID.test(account.id)
      || byId.has(account.id) || !knownStatus(account.status)
      || (account.user_id != null && account.user_id !== user)) return false;
    byId.set(account.id, { slug: slug.toLowerCase(), status: account.status.toLowerCase() });
  }
  const seen = new Set<string>();
  for (const toolkit of toolkits) {
    const slug = toolkit.slug?.toLowerCase();
    if (!slug || !TOOLKIT.test(slug) || seen.has(slug)) return false;
    seen.add(slug);
    const selected = toolkit.connected_account;
    if (!selected && toolkit.is_no_auth === true) continue;
    if (!selected?.id) return false;
    const raw = byId.get(selected.id);
    if (!raw || raw.slug !== slug || (selected.status != null && raw.status !== selected.status.toLowerCase())) return false;
  }
  return true;
}

/** Check before normalizing aliases or replacing omitted arrays with empty ones. */
export function completeBrokerRows(services: Record<string, {
  pending?: boolean; status?: string; accounts?: { id: string; status: string }[];
}>, canonical: (slug: string) => string): boolean {
  const seen = new Set<string>();
  const ids = new Set<string>();
  for (const [slug, service] of Object.entries(services)) {
    const key = canonical(slug);
    if (!TOOLKIT.test(slug) || seen.has(key) || !service.accounts
      || service.pending === undefined || !knownStatus(service.status)) return false;
    seen.add(key);
    for (const { id, status } of service.accounts) {
      if (!ACCOUNT_ID.test(id) || ids.has(id) || !knownStatus(status)) return false;
      ids.add(id);
    }
  }
  return true;
}
