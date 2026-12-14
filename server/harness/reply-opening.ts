import type { Message } from "../store.ts";

const PREFIXES = ["[from user · ", "[from the user · "];
const ECHO = /^\[From (?:the )?user · [^\r\n·[\]]{1,400} · their own request\][ \t]{0,16}\r?\n(?:[ \t]{0,16}\r?\n){0,4}/iu;
const MAX_OPENING = 512;

/** Only a standalone, model-invented user header before answer text. Real sender labels and quoted examples are data. */
export function replyText(text: string): string {
  const start = text.trimStart();
  const match = ECHO.exec(start);
  if (!match) return text;
  const body = start.slice(match[0].length);
  return body.trim() ? body : text;
}

export function decodeChatMessage(json: string): Message {
  const message = JSON.parse(json) as Message;
  if (message?.role === "bot" && message.kind === "text" && typeof message.text === "string") {
    message.text = replyText(message.text);
  }
  return message;
}

/** Decide only the opening line. A split token must not flash a partial header before the full message replaces it. */
export class ReplyOpening {
  private held: string | null = "";

  feed(chunk: string): string {
    if (this.held === null) return chunk;
    const raw = this.held + chunk;
    const start = raw.trimStart();
    const lower = start.slice(0, 20).toLowerCase();
    const possible = PREFIXES.some(prefix => prefix.startsWith(lower) || lower.startsWith(prefix));
    const close = start.indexOf("]");
    const unfinished = !start.includes("\n") && (close < 0 || /^[ \t]{0,16}\r?$/.test(start.slice(close + 1)));
    if (possible && raw.length <= MAX_OPENING && (unfinished || (ECHO.test(start) && replyText(raw) === raw))) {
      this.held = raw;
      return "";
    }
    this.held = null;
    return possible ? replyText(raw) : raw;
  }
}
