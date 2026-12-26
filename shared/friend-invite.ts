import invitations from "./friend-invites/invitations.json";
import { edition } from "./browser-edition.mjs";

export const inviteLanguages = invitations;
const editions = new Map(invitations.map(row => [row.id, row]));

export function inviteEdition(tag: unknown) {
  return editions.get(typeof tag === "string" ? edition(tag) : "en") ?? invitations[0]!;
}

export function friendAddress(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 254 || /\p{Cc}/u.test(value)) return null;
  const email = value.trim().toLowerCase();
  const [name, host, extra] = email.split("@");
  if (extra !== undefined || !host || !name || name.length > 64 || !/^[a-z0-9_+'-]+(?:\.[a-z0-9_+'-]+)*$/.test(name)) return null;
  const labels = host.split(".");
  if (labels.length < 2 || !/^[a-z]{2,63}$/.test(labels.at(-1)!)) return null;
  return labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? email : null;
}

export function friendDownloadUrl(language: string): string {
  const tag = inviteEdition(language).id;
  return `https://startupbot.ai/${tag === "zh" ? "zh-cn" : tag}/download/`;
}

export function friendLink(code: string): string {
  if (!/^(?:[A-Z][A-Z0-9]{8}[0-9]|[a-f0-9]{24})$/.test(code)) throw new Error("Missing invitation code");
  return "https://app.startupbot.ai/" + (code.length === 10 ? code : "invite/" + code + "/en");
}

export type FriendInviteResult = "accepted" | "invalid" | "limited" | "signedOut" | "unavailable";

export function friendInviteResult(status: number): FriendInviteResult {
  if (status === 202) return "accepted";
  if (status === 400) return "invalid";
  if (status === 429) return "limited";
  if (status === 401 || status === 403) return "signedOut";
  return "unavailable";
}
