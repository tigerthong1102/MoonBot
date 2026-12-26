import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { messagingOwnerHome } from "./owner-workspace.ts";
import { redactSecretsInText } from "../../shared/redact.ts";
import { validText } from "./session.ts";
import { submitFirstRequest, type FirstRequest } from "./first-message.ts";

const number = z.string().regex(/^\+[1-9]\d{7,14}$/);
const message = z.strictObject({
  from: number, to: number, text: z.string().max(1600).refine(validText).refine(s => redactSecretsInText(s) === s),
}).refine(m => m.from !== m.to);
const review = z.strictObject({ digest: z.string().length(64), expires: z.number().int() });

// Desktop-only transaction. The CLI cannot submit or obtain a send capability.
// A permanent claim survives timeouts and restarts. No text or address is logged.
export async function firstMessage(args: string[], data: unknown, dir: string,
    call: (input: FirstRequest) => Promise<string>) {
  const parsed = message.safeParse(data);
  if (!parsed.success) throw new Error("Invalid direct message");
  const input = parsed.data;
  const sending = args.length === 3 && args[0] === "send" && args[1] === "--review" && z.uuid().safeParse(args[2]).success;
  if (!sending && !(args.length === 1 && args[0] === "review")) throw new Error("Invalid command");
  const token = sending ? args[2]! : randomUUID();
  const path = join(dir, token);
  const prior = sending ? review.parse(JSON.parse(readFileSync(path, "utf8"))) : undefined;
  if (prior && prior.expires <= Date.now()) throw new Error("Expired review");
  const { account } = z.strictObject({ account: z.string().min(1).max(256) }).parse(JSON.parse(await call({ ...input, mode: "review" })));
  const digest = createHash("sha256").update(JSON.stringify([token, account, input])).digest("hex");
  if (!prior) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const expires = Date.now() + 300_000;
    writeFileSync(path, JSON.stringify({ digest, expires }), { mode: 0o600, flag: "wx" });
    return { state: "reviewed", review: token, expires, fromSuffix: input.from.slice(-4), toSuffix: input.to.slice(-4) };
  }
  if (digest !== prior.digest || Date.now() >= prior.expires) throw new Error("Changed review");
  const receipt = path + ".claim";
  // Apple may not expose a new chat yet when a second independent review finishes.
  const destination = createHash("sha256").update(JSON.stringify(["first-contact-v1", account, input.to])).digest("hex");
  writeFileSync(receipt, "claimed", { mode: 0o600, flag: "wx", flush: true });
  writeFileSync(join(dir, destination + ".first"), "claimed", { mode: 0o600, flag: "wx", flush: true });
  try {
    const result = await call({ ...input, mode: "send", account, expires: prior.expires });
    if (result === "submitted") {
      writeFileSync(path + ".submitted", String(Date.now()), { mode: 0o600, flag: "wx" });
      return { state: "submitted", review: token };
    }
  } catch { /* Never replay after touching the transport. */ }
  return { state: "uncertain", review: token };
}

// Called exclusively from the private desktop-owner route. Approval never leaves this process.
export async function desktopFirstMessage(data: unknown, vi: boolean, signal: AbortSignal, allowed: () => boolean,
    dispatch = submitFirstRequest, dir = join(userInfo().homedir, "Library", "Application Support", "StartupBot", "iMessage Reviews")) {
  const input = message.parse(data);
  const call = (request: FirstRequest) => {
    signal.throwIfAborted();
    if (!allowed()) throw new Error("permission_changed");
    return dispatch(request, signal);
  };
  const preview = await firstMessage(["review"], input, dir, call);
  if (await call({ ...input, mode: "confirm", vi }) !== "confirmed") return "cancelled";
  return (await firstMessage(["send", "--review", preview.review], input, dir, call)).state;
}

export function firstMessageRefusal(error: unknown): string {
  if (error instanceof Error && error.message === "mac_route_existing") {
    return "First contact blocked because a conversation already exists. Check Messages for prior delivery. " +
      "In StartupBot on the owner’s Mac, open Settings → Your account, then Texting → iMessage. Review the terms, then choose Show recent chats. " +
      "Verify the existing conversation and recipients before previewing a message. Do not repeat the first-contact command.";
  }
  if (error instanceof Error && error.message === "mac_route_layout") {
    return "Focus the empty iMessage field after the address resolves and leave the iMessage settings window open.";
  }
  return "Message refused. Check the sender, empty iMessage composer, prior claims, permissions and review.";
}

export async function runFirstMessageCli(args: string[]) {
  if (args.length === 1 && args[0] === "--help") {
    console.log("startupbot imessage review\nRead-only check of one JSON message with from, to and text on stdin. Confirm in the desktop app.");
    return 0;
  }
  if (args.length !== 1 || args[0] !== "review") {
    console.error("The CLI cannot send. On the owner’s Mac, use Settings → Your account, then Texting → iMessage → New conversation and confirm in macOS.");
    return 2;
  }
  const home = process.platform === "darwin" && messagingOwnerHome(process.env);
  if (!home || process.stdin.isTTY) {
    console.error("Use a local macOS owner terminal, the default workspace and private JSON input.");
    return 2;
  }
  try {
    let bytes = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      bytes += chunk.length;
      if (bytes > 16_384) throw new Error("Too large");
      chunks.push(chunk);
    }
    const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    const draft = message.parse(input);
    await submitFirstRequest({ ...draft, mode: "review" });
    console.log("Ready for desktop review. In StartupBot, open Settings → Your account, then Texting → iMessage → New conversation. Nothing was sent.");
    return 0;
  } catch (error) {
    console.error(firstMessageRefusal(error));
    return 1;
  }
}
