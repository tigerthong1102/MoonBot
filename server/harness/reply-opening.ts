import type { Message } from "../store.ts";

const PREFIXES = ["[from user · ", "[from the user · "];
const ECHO = /^\[From (?:the )?user · [^\r\n·[\]]{1,400} · their own request\][ \t]{0,16}\r?\n(?:[ \t]{0,16}\r?\n){0,4}/iu;
const MAX_OPENING = 512;

const openingLine = (text: string) => text.replace(/^(?:[ \t]*\r?\n)* {0,3}/u, "");

export function replyText(text: string): string {
  const start = openingLine(text);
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

export class ReplyOpening {
  private held: string | null = "";

  feed(chunk: string): string {
    if (this.held === null) return chunk;
    const raw = this.held + chunk;
    if (!raw.trim() && raw.length <= MAX_OPENING) {
      this.held = raw;
      return "";
    }
    const start = openingLine(raw);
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
