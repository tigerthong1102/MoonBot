// Only the authenticated SSH command presents the setup proof, over stdin. The forwarded socket never accepts it.
import { NODE_PIN, validFolder, validPort, shellQuote } from "./server-install-plan.mjs";

export function sshPairingScript({ folder, port, environmentId, proof, label }) {
  if (!validFolder(folder) || !validPort(port) || !/^[\w.-]{1,128}$/.test(environmentId) || !/^[A-Za-z0-9_-]{43}$/.test(proof)) throw new Error("Invalid SSH pairing parameters");
  const payload = Buffer.from(JSON.stringify({ port, environmentId, proof, label })).toString("base64");
  return [
    `"$HOME"/${shellQuote(folder)}/node/${NODE_PIN.version}/bin/node --input-type=module - <<'SSH_PAIR_END'`,
    `const input = JSON.parse(Buffer.from("${payload}", "base64").toString());`,
    'const base = "http://127.0.0.1:" + input.port;',
    'const options = { redirect: "error", signal: AbortSignal.timeout(10000) };',
    'try {',
    '  const status = await fetch(base + "/api/auth/session", options);',
    '  const who = await status.json();',
    '  if (!status.ok || who.kind !== "loopback" || who.trust !== "service" || who.environmentId !== input.environmentId) throw Error();',
    '  const response = await fetch(base + "/api/auth/pairing", { ...options, method: "POST", headers: { "content-type": "application/json", "x-startupbot-ssh-pair": input.proof }, body: JSON.stringify({ label: input.label }) });',
    '  const body = await response.json();',
    '  if (!response.ok || typeof body.credential !== "string" || !/^omb_pair_[A-Za-z0-9_-]{43}$/.test(body.credential)) throw Error();',
    '  console.log("@@fact pairing_credential=" + body.credential);',
    '} catch { console.log("@@fail protected"); process.exitCode = 1; }',
    'SSH_PAIR_END', '',
  ].join("\n");
}
