import { z } from "zod";
import { POINT_LIMITS } from "../shared/app-frame/point.ts";
import type { CliIo } from "./cli.ts";
import { browserPickSchema } from "./pointed-browser.ts";

const snapshot = z.object({
  format: z.literal("startupbot.annotations.v1"),
  notes: z.array(z.object({
    comment: z.string().max(POINT_LIMITS.note),
    untrustedPage: browserPickSchema.refine(pick => {
      if (pick.what !== "element" || pick.picture || pick.references || pick.note) return false;
      const url = new URL(pick.pageUrl);
      return ["http:", "https:"].includes(url.protocol) && url.origin === pick.pageUrl;
    }),
  }).strict()).min(1).max(POINT_LIMITS.perMessage),
}).strict();

/** Only the user's explicit JSON export. Never read the system clipboard, unsubmitted app state or a live browser. */
export async function readAnnotations(io: Pick<CliIo, "log" | "error">,
  input: AsyncIterable<Uint8Array> & { isTTY?: boolean }): Promise<number> {
  if (input.isTTY) {
    io.error("Pipe the selected browser tray JSON to startupbot browser tab annotations.");
    return 1;
  }
  try {
    let length = 0;
    const parts: Buffer[] = [];
    for await (const part of input) {
      length += part.byteLength;
      if (length > 512 * 1024) throw new Error();
      parts.push(Buffer.from(part));
    }
    const data = snapshot.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts))));
    io.log(JSON.stringify(data).replace(/[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu,
      c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")));
    return 0;
  } catch {
    io.error("Expected a valid StartupBot browser annotations export up to 512 KiB.");
    return 1;
  }
}
