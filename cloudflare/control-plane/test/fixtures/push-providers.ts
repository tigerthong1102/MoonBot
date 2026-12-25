import { env } from "cloudflare:workers";

interface Call { url: string; headers: Record<string, string>; text: string }

export function fakeProviders() {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const headers: Record<string, string> = {};
    request.headers.forEach((value, name) => {
      headers[name] = value;
    });
    calls.push({ url: request.url, headers, text: new TextDecoder().decode(await request.arrayBuffer()) });
    const host = new URL(request.url).host;
    if (host === "oauth2.googleapis.com") return Response.json({ access_token: "ya29.test", expires_in: 3599 });
    return new Response(host === "fcm.googleapis.com" ? "{}" : null, { status: 200 });
  }) as typeof fetch;
  const apns = () => calls.filter((call) => call.url.includes("push.apple.com"));
  const fcm = () => calls.filter((call) => call.url.includes("fcm.googleapis.com"));
  return { calls, fetch: fetchImpl, apns, fcm };
}

function pem(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return `-----BEGIN PRIVATE KEY-----\n${btoa(binary).match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----`;
}

export async function pushEnv(): Promise<Env> {
  const ec = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const rsa = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  return {
    ...env,
    APNS_KEY_ID: "KEY1234567",
    APNS_TEAM_ID: "TEAM123456",
    APNS_BUNDLE_ID: "com.example.mausbot",
    APNS_PRIVATE_KEY: pem(await crypto.subtle.exportKey("pkcs8", ec.privateKey) as ArrayBuffer),
    FCM_SERVICE_ACCOUNT: JSON.stringify({ project_id: "mausbot-test-1", client_email: "push@mausbot-test-1.iam.gserviceaccount.com", private_key: pem(await crypto.subtle.exportKey("pkcs8", rsa.privateKey) as ArrayBuffer) }),
  } as unknown as Env;
}
