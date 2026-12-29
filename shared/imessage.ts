export const TEXTING_TERMS = "texting-v4";
export const IMESSAGE_TURNS = 20;
export const IMESSAGE_MINUTES = 30;
export const IMESSAGE_LENGTH = 1600;

export type IMessageChat = {
  key: string;
  name: string;
  members: string[];
  group: boolean;
  unread: boolean;
  at: number;
};

export type IMessageLine = {
  from: string | null;
  text: string;
  at: number;
};

export type IMessageSession = {
  lastSubmitted?: boolean;
  key: string;
  members: string[];
  bot: string;
  until: number;
  remaining: number;
  provider: string;
  model: string;
};

export type IMessageState = {
  links?: IMessageLink[];
  session?: IMessageSession;
  stopped?: "uncertain" | "changed" | "ended";
};

export type IMessageReview = {
  chats: IMessageChat[];
  offer?: { token: string; provider: string; model: string };
};

export type IMessagePreview = { token: string; chat: IMessageChat; text: string };

export function responseTimes(lines: readonly IMessageLine[]) {
  const waits: number[] = [];
  let start: number | undefined;
  for (const line of lines) {
    if (line.from !== null) start ??= line.at;
    else if (start !== undefined) {
      if (line.at >= start) waits.push(line.at - start);
      start = undefined;
    }
  }
  return { count: waits.length, minutes: waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length / 60_000) : null };
}

export type IMessageLink = { address: string; destination: string };
export type IMessageChallenge = IMessageLink & { id: string; expires: number; code?: string };

export function containsIMessageCode(text: string): boolean {
  return /SB-\d{9}|(?:^|\D)\d{9}(?!\d)/i.test(text);
}

export function isIMessageStop(text: string): boolean {
  return /^(?:@StartupBot[\s,:]+)?(?:please\s+)?STOP(?:\s+(?:(?:texting|messaging|contacting)\s+me|sending\s+(?:me\s+)?(?:texts|messages|replies)|(?:these\s+)?(?:messages|texts|replies)))?(?:,?\s+please)?[.!]*$/i.test(text.trim());
}

export function isIMessagePhone(value: string | null): boolean {
  return value !== null && /^\+[1-9]\d{5,14}$/.test(value);
}

export function normalizeIMessageAddress(raw: string): string | null {
  const value = raw.trim();
  if (/^\+[0-9 ()-]+$/.test(value)) {
    const phone = value.replace(/[ ()-]/g, "");
    return isIMessagePhone(phone) ? phone : null;
  }
  if (value.length > 254 || value.includes("..")) return null;
  return /^[a-z0-9_%+'-][a-z0-9._%+'-]{0,63}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(value) &&
    !value.includes(".@") && !/(?:@|\.)-|-(?:\.|$)/.test(value) ? value.toLowerCase() : null;
}

export function botContact(destination: string) {
  const value = normalizeIMessageAddress(destination);
  if (!value) return null;
  return ["BEGIN:VCARD", "VERSION:3.0", "N:StartupBot;;;;", "FN:StartupBot",
    (value.includes("@") ? "EMAIL;TYPE=INTERNET:" : "TEL;TYPE=CELL:") + value, "END:VCARD"].join("\r\n");
}
