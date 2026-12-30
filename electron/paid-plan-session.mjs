import { accountIssuer } from "./account-sign-in.mjs";
import { normalizeAccountEmail } from "./control-plane-client.mjs";

const storedKey = "startupbotPlanSession";
const sameSession = (a, b) => Boolean(a?.userId && a.userId === b?.userId && a.email === b.email &&
  a.sessionId && a.sessionId === b.sessionId);
const signedBearer = value => typeof value === "string" && /^[^\s,]{8,1500}$/.test(value);

// Only the issuer's native login header is a bearer. The partition stays private, including on upgrades.
export function createPaidPlanSession({ store, readSession, revision, fetchImpl = fetch }) {
  let active, stored, loading, observed;
  function observe(session) {
    observed = session;
    if (!sameSession(active, session)) active = null;
  }
  function current() {
    if (!active || active.revision !== revision() || active.expiresAt <= Date.now()) return null;
    return active;
  }

  async function remember(session, accountToken) {
    active = null;
    stored = session?.sessionId && signedBearer(accountToken)
      ? { issuer: accountIssuer, accountToken, userId: session.userId, sessionId: session.sessionId, email: session.email }
      : null;
    const value = stored;
    try {
      await store.update(credentials => {
        if (value) credentials[storedKey] = value;
        else delete credentials[storedKey];
        return credentials;
      });
    } catch {
      // A locked OS credential store must not prevent ordinary sign-in. Never persist in clear text.
    }
  }

  async function verify(session, saved) {
    if (saved?.issuer !== accountIssuer || !sameSession(session, saved) || !signedBearer(saved.accountToken)) return false;
    const response = await fetchImpl(accountIssuer + "/api/auth/get-session", {
      headers: { Authorization: "Bearer " + saved.accountToken }, signal: AbortSignal.timeout(12000),
      redirect: "error", credentials: "omit", cache: "no-store",
    });
    if (response.status === 401) return false;
    if (!response.ok) throw Error("Account unavailable");
    const data = await response.json();
    return data?.user?.emailVerified === true && data.user.id === session.userId &&
      normalizeAccountEmail(data.user.email) === session.email && data.session?.id === session.sessionId &&
      data.session.userId === session.userId;
  }

  async function load(version) {
    const session = await readSession();
    if (version !== revision()) return;
    if (!session) { active = null; return; }
    const saved = stored === undefined ? store.read()?.[storedKey] : stored;
    const expiresAt = Date.parse(session.expiresAt);
    const verified = Number.isFinite(expiresAt) && expiresAt > Date.now() && await verify(session, saved);
    if (version !== revision() || (session.sessionId && !sameSession(session, observed))) return;
    active = verified ? { userId: session.userId, email: session.email, accountToken: saved.accountToken,
      sessionId: session.sessionId, revision: version, expiresAt } : { requiresSignIn: true, revision: version };
  }

  function restore() {
    const version = revision();
    if (version === null || current()?.accountToken) return;
    if (loading?.version === version) return loading.promise;
    const promise = load(version).finally(() => { if (loading?.promise === promise) loading = null; });
    loading = { version, promise };
    return promise;
  }
  return { remember, current, restore, observe };
}
