// SSH forwarding puts several independently authenticated servers on the same cookie host.
export async function endSshSession(entry, { cookies, tunnels, fetch, ownEnvironmentId }) {
  const { remotePort, localPort } = entry.ssh;
  const origin = `http://127.0.0.1:${localPort}`;
  const validPort = port => Number.isInteger(port) && port >= 1024 && port <= 65535;
  if (entry.origin !== origin || !validPort(localPort) || !validPort(remotePort)) throw new Error("origin");
  const jar = cookies();
  const prefix = `omb_session_${remotePort}_`;
  const cookieName = environmentId => prefix + environmentId.replace(/[^a-z0-9]/gi, "").slice(0, 12);
  const pinned = entry.ssh.environmentId;
  const filter = pinned ? { url: origin, name: cookieName(pinned) } : { url: origin };
  if (!(await jar.get(filter)).some(cookie => cookie.name.startsWith(prefix))) return false;

  if (!(await tunnels.ready(entry.id, 5000))) throw new Error("tunnel");
  const descriptor = await fetch(origin + "/.well-known/openmausbot/environment", { redirect: "error", signal: AbortSignal.timeout(5000) });
  if (!descriptor.ok) throw new Error("environment");
  const { environmentId } = await descriptor.json();
  if (typeof environmentId !== "string" || !/^[A-Za-z0-9_.-]{1,128}$/.test(environmentId) || environmentId === await ownEnvironmentId()) throw new Error("environment");
  if (pinned && pinned !== environmentId) throw new Error("environment changed");
  const name = cookieName(environmentId);
  if (name === prefix) throw new Error("environment");
  const read = async () => {
    const matching = await jar.get({ url: origin, name });
    if (matching.length > 1) throw new Error("ambiguous cookie");
    return matching[0]?.value;
  };
  const token = await read();
  if (!token) return false;
  const headers = { origin, cookie: `${name}=${token}` };
  const session = async (signal) => {
    const response = await fetch(origin + "/api/auth/session", { headers, signal, redirect: "error", cache: "no-store" });
    if (response.status === 401) return false;
    if (!response.ok) throw new Error("session");
    const current = await response.json();
    if (current.environmentId !== environmentId || !["session", "loopback"].includes(current.kind)) throw new Error("session");
    return current.kind === "session";
  };
  // A lost logout response can be reconciled by checking the same credential on one subsequent attempt.
  let signedOut = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const signal = AbortSignal.timeout(5000);
    try {
      if (await session(signal)) {
        signedOut = true;
        const response = await fetch(origin + "/api/auth/logout", { method: "POST", headers, signal, redirect: "error" });
        if (!response.ok || (await response.json()).ok !== true || await session(signal)) throw new Error("logout");
      }
      break;
    } catch (error) {
      if (attempt === 1) throw error;
    }
  }
  const current = await read();
  if (current !== undefined && current !== token) throw new Error("session changed");
  if (current === token) await jar.remove(origin, name);
  if (await read() !== undefined) throw new Error("cookie not cleared");
  return signedOut;
}

export async function clearForgottenEnvironment({ origin, session, sessionEnded, warn, log }) {
  if (!sessionEnded) {
    try {
      // Revoke the session on the server while the cookie is still here.
      const response = await session.fetch(`${origin}/api/auth/logout`, { method: "POST", credentials: "include", headers: { origin: origin }, signal: AbortSignal.timeout(5_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      log(`forget server: logout skipped (${error?.message ?? error})`);
      await warn();
    }
  }
  try {
    // Not cookies: Chromium's cookie storage is host-wide, not port-scoped, so other saved servers would sign out.
    await session.clearStorageData({ origin: origin, storages: ["localstorage", "indexdb", "serviceworkers", "cachestorage"] });
  } catch (error) {
    log(`forget server: storage clear failed: ${error?.message ?? error}`);
  }
}
