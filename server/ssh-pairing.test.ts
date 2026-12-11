import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { createPairingCode } from "./routes/pairing-code.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { SessionRegistry } from "./sessions.ts";
import { sshSetupPairing } from "./ssh-pairing.ts";

it("pairs through the authenticated setup command once and authorizes the forwarded listener only with the session", async () => {
  const proof = randomBytes(32).toString("base64url");
  const digest = createHash("sha256").update(proof).digest("hex");
  const dir = mkdtempSync(join(tmpdir(), "ssh-pair-test-"));
  writeFileSync(join(dir, ".startupbot-ssh-pair-" + digest), "", { mode: 0o600 });
  vi.stubEnv("OMB_DATA_DIR", dir);
  vi.stubEnv("OMB_INSTALLED_BY", "desktop-ssh");
  vi.stubEnv("OMB_SSH_PAIR_DIGEST", digest);
  vi.resetModules();
  const { resolveRequestAuth, resolveLoopbackTrust } = await import("./request-auth.ts");
  try {
    const sessions = new SessionRegistry({ file: join(dir, "sessions.json") });
    for (const override of [undefined, "owner", "service"]) {
      expect(resolveLoopbackTrust({ env: { OMB_INSTALLED_BY: "desktop-ssh", OMB_LOOPBACK_TRUST: override }, hostedWorkspace: false, desktopManaged: false }).trust).toBe("service");
    }
    const check = (peer: "service" | "forwarded", headers: Record<string, string>, path = "/api/auth/pairing", method = "POST") => {
      const req = { method, headers: { host: "127.0.0.1", ...headers }, socket: peer === "service" ? { remoteAddress: "127.0.0.1" } : {} } as IncomingMessage;
      return resolveRequestAuth(req, { sessions, cookieName: "here", streamPath: "/api/events", url: new URL(path, "http://127.0.0.1"), loopbackTrust: "service" }).auth;
    };
    const authorized = { "x-startupbot-ssh-pair": proof };
    expect(check("service", {})).toBeNull();
    expect(check("service", { "x-startupbot-ssh-pair": digest })).toBeNull();
    expect(check("forwarded", authorized)).toBeNull();
    expect(check("service", authorized, "/api/config")).toBeNull();
    expect(check("service", { ...authorized, "sec-fetch-site": "same-origin" })).toBeNull();
    const auth = check("service", authorized);
    expect(auth).toMatchObject({ sshSetup: true });
    expect(check("service", authorized)).toBeNull();
    expect(sshSetupPairing(process.env)("POST", "/api/auth/pairing", proof)).toBe(false);
    const req = Object.assign(Readable.from(["{}"]), { headers: { host: "127.0.0.1" } }) as IncomingMessage;
    let body = "";
    const res = { writeHead: (code: number) => expect(code).toBe(200), end: (text: string) => { body = text; } } as ServerResponse;
    if (!auth) throw Error("fixture authorization failed");
    await createPairingCode(req, res, auth, { sessions, publicUrl: () => null, serverName: () => "fixture", relay: () => null, phoneSecretsReady: () => false });
    const invitation = JSON.parse(body);
    expect(sessions.exchange({ code: invitation.code, label: "fixture", source: "local" }).ok).toBe(false);
    const result = sessions.exchange({ code: invitation.credential, label: "fixture", source: "local", browser: true });
    if (!result.ok) throw Error("fixture pairing failed");
    expect(check("forwarded", { cookie: "here=" + result.token }, "/api/config", "GET")).toMatchObject({ kind: "session", via: "cookie" });
    expect(check("forwarded", { authorization: "Bearer " + result.token }, "/api/config", "GET")).toBeNull();
    sessions.revoke(result.session.id);
    expect(check("forwarded", { cookie: "here=" + result.token }, "/api/config", "GET")).toBeNull();
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("expires an unused setup proof and ignores verifiers on other installation types", () => {
  const proof = randomBytes(32).toString("base64url");
  const digest = createHash("sha256").update(proof).digest("hex");
  const dir = mkdtempSync(join(tmpdir(), "ssh-expiry-"));
  try {
    const marker = join(dir, ".startupbot-ssh-pair-" + digest);
    writeFileSync(marker, "");
    utimesSync(marker, 1, 1);
    const verifier = sshSetupPairing({ OMB_DATA_DIR: dir, OMB_INSTALLED_BY: "desktop-ssh", OMB_SSH_PAIR_DIGEST: digest }, () => 601_000);
    expect(verifier("POST", "/api/auth/pairing", proof)).toBe(false);
    expect(sshSetupPairing({ OMB_DATA_DIR: dir, OMB_SSH_PAIR_DIGEST: digest })("POST", "/api/auth/pairing", proof)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
