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

export function browserSession(env, auth) {
  const name = "web-session/" + (auth.appsId ?? auth.id);
  return env.WORKSPACES.get(env.WORKSPACES.idFromName(name));
}

export function browserBinding(env, auth, next = auth.id, expiry = auth.exp) {
  return browserSession(env,auth).exchange(auth.id, next, expiry);
}

// Run in the session object so logout is observed locally, without a network
// round trip per token. Never persist chat data or forward an account bearer.
export function sessionReply(storage, expected, expiry, response) {
  const reader = response.body.getReader();
  const stream = new ReadableStream({
    type:"bytes",
    async pull(controller) {
      try {
        const {done,value} = await reader.read();
        if (done) return controller.close();
        const current = await storage.get("binding");
        if (!current || current.id !== expected || current.expiry <= Date.now() || expiry <= Date.now()) {
          controller.close();
          await reader.cancel();
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
        await reader.cancel().catch(()=>{});
      }
    },
    cancel:()=>reader.cancel(),
  });
  return new Response(stream, {status:response.status,headers:{
    "content-type":"application/x-ndjson", "cache-control":"private, no-store", "x-content-type-options":"nosniff",
  }});
}
