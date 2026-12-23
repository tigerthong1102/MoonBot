// Keep only a generation and expiry in a separate Durable Object for this login.
// An old cookie must not bring back a signed-out session or a removed credential.
export const browserSeconds = 180 * 86400;
export const renewAfter = 30 * 86400;

export async function exchangeBinding(storage, expected, next, expiry) {
  return storage.transaction(async tx => {
    const binding = await tx.get("binding");
    if (expiry <= Date.now() || (binding && (binding.id !== expected || binding.expiry <= Date.now()))) return false;
    if (!binding || next !== expected || expiry > binding.expiry) {
      const deadline = Math.max(expiry, binding?.expiry ?? 0);
      await tx.put("binding", {id:next, expiry:deadline});
      await tx.setAlarm(deadline);
    }
    return true;
  });
}

export function browserBinding(env, auth, next = auth.id, expiry = auth.exp) {
  const name = "web-session/" + (auth.appsId ?? auth.id);
  return env.WORKSPACES.get(env.WORKSPACES.idFromName(name)).exchange(auth.id, next, expiry);
}
