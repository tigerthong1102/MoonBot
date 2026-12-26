import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { encryptBrowserState, decryptBrowserState } from "../browser-sites.ts";
import { writeFileAtomic } from "../atomic.ts";

const api = "https://api.agentmail.to/v0";
const blocked = () => new Error("Starter inbox unavailable. Check the original receipt before proceeding.");
const result = z.object({ organization_id: z.string().min(1), inbox_id: z.string().min(1), api_key: z.string().regex(/^[!-~]{1,4096}$/) });
const receipt = z.object({ bot: z.string(), expected: z.string(), issued: result.optional() });

function privateFile(path: string, folder = false) {
  const stat = lstatSync(path);
  if (stat.uid !== process.getuid?.() || (stat.mode & 0o077) || !(folder ? stat.isDirectory() : stat.isFile() && stat.nlink === 1)) throw blocked();
}
async function json(response: Response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw blocked();
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body!) {
    length += chunk.byteLength;
    if (length > 131072) throw blocked();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// One first-time organization per installation. A second bot must use the verified operator's mailbox API.
// Even a crash before the provider replies leaves a permanent local reservation; never repeat anonymous signup.
export async function starterInbox(root: string, bot: string, create: boolean, request: typeof fetch = fetch) {
  try {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(bot)) throw blocked();
    const dir = join(root, "starter-inbox"), file = join(dir, "claim.enc"), keyFile = join(dir, "key");
    if (existsSync(root)) privateFile(root, true);
    if (!existsSync(dir)) {
      if (!create) throw blocked();
      mkdirSync(root, { recursive: true, mode: 0o700 });
      mkdirSync(dir, { mode: 0o700 });
      const key = randomBytes(32).toString("hex");
      writeFileSync(keyFile, key, { mode: 0o600, flag: "wx", flush: true });
      const username = "startupbot-" + randomBytes(8).toString("hex");
      const expected = username + "@agentmail.to";
      writeFileAtomic(file, encryptBrowserState(JSON.stringify({ bot, expected }), key), { mode: 0o600 });
      const raw = await json(await request(api + "/agent/sign-up", {
        method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, source: "StartupBot" }), signal: AbortSignal.timeout(60000),
      }));
      const issued = result.parse(raw);
      writeFileAtomic(file, encryptBrowserState(JSON.stringify({ bot, expected, issued }), key), { mode: 0o600 });
    }
    privateFile(dir, true); privateFile(file); privateFile(keyFile);
    const key = readFileSync(keyFile, "utf8");
    const data = receipt.parse(JSON.parse(decryptBrowserState(readFileSync(file), key)));
    if (data.bot !== bot || !data.issued || data.issued.inbox_id !== data.expected) throw blocked();
    const address = data.expected;
    const checked = await json(await request(api + "/inboxes/" + encodeURIComponent(address), {
      redirect: "error", headers: { Authorization: "Bearer " + data.issued.api_key }, signal: AbortSignal.timeout(45000),
    }));
    if (checked.inbox_id !== address || (checked.email && checked.email !== address) || checked.status === "deactivated") throw blocked();
    return { address, verified: true, sendingEnabled: false };
  } catch { throw blocked(); }
}
