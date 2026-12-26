import { randomInt, randomUUID } from "node:crypto";
import { isIMessageStop, normalizeIMessageAddress, type IMessageChallenge, type IMessageLink } from "../../shared/imessage.ts";
import type { Inbox, Incoming, Target } from "./inbox.ts";

type Challenge = IMessageChallenge & { code: string };
type Proof = {
  bot: string; thread: string; challenge: Challenge; cursor: number; since: number; attempts: number; sendCode: boolean;
  contact?: { key: string; guid: string };
  sentFrom?: string;
};
type Linked = IMessageLink & { key: string; account?: string };
const day = 86_400_000;

export function createMessageLink(inbox: Inbox) {
  let pending: Proof | undefined;
  const linked = new Map<string, Linked[]>();
  const usedStarts = new Map<string, number>();

  function begin(bot: string, thread: string, source: string, recipient: string, sendCode = false) {
    const address = normalizeIMessageAddress(source);
    const destination = normalizeIMessageAddress(recipient);
    if (!address || !destination || address === destination || linked.get(bot)?.some(link => link.destination !== destination)) return;
    const since = Date.now();
    const challenge = { id: randomUUID(), address, destination, expires: since + 300_000,
      code: "SB-" + randomInt(100_000_000, 1_000_000_000) };
    pending = { bot, thread, challenge, since, cursor: sendCode ? 0 : inbox.watermark(), attempts: 0, sendCode };
    return challenge;
  }

  function directProof(grant: Proof) {
    const { address, destination, code } = grant.challenge;
    const now = Date.now();
    const matches: { target: Target; line: Incoming }[] = [];
    for (const target of inbox.direct(address)) {
      if (target.chat.group || normalizeIMessageAddress(target.chat.members[0]!) !== address) continue;
      const lines = inbox.recentLines(target);
      const candidate = lines.find(line => {
        if (!line.from || normalizeIMessageAddress(line.from) !== address || line.destination !== destination ||
            !Number.isFinite(line.at) || line.at > now + 30_000) return false;
        const text = line.text.trim();
        if (grant.sendCode) return line.at >= now - day && (/^START$/i.test(text) || isIMessageStop(text));
        return line.row > grant.cursor && line.at >= grant.since && (text === code || isIMessageStop(text));
      });
      if (!candidate || isIMessageStop(candidate.text)) continue;
      if (grant.sendCode && !grant.contact && (usedStarts.has(candidate.guid) ||
          lines.some(line => line.from === null && line.row > candidate.row && /^(?:StartupBot · )?SB-\d{9} · /.test(line.text)))) continue;
      matches.push({ target: { ...target, account: candidate.account }, line: candidate });
    }
    if (matches.length === 1) return matches[0];
  }

  function outbound(challenge: Challenge) {
    const grant = pending;
    if (!grant?.sendCode || grant.challenge !== challenge || challenge.expires <= Date.now()) return;
    for (const [key, until] of usedStarts) if (until <= Date.now()) usedStarts.delete(key);
    const match = directProof(grant);
    if (!match || (grant.contact && (grant.contact.key !== match.target.chat.key || grant.contact.guid !== match.line.guid))) return;
    grant.contact = { key: match.target.chat.key, guid: match.line.guid };
    return match.target;
  }

  function dispatch(challenge: Challenge, account: string) {
    const grant = pending;
    const target = outbound(challenge);
    if (!grant?.contact || !target || usedStarts.has(grant.contact.guid) || (target.account && target.account !== account)) return false;
    usedStarts.set(grant.contact.guid, Date.now() + day);
    grant.sentFrom = account;
    return true;
  }

  function verify(bot: string, thread: string, id: string, entered?: string) {
    const grant = pending;
    if (!grant || grant.bot !== bot || grant.thread !== thread || grant.challenge.id !== id) return;
    if (Date.now() >= grant.challenge.expires || grant.attempts >= (grant.sendCode ? 5 : 20)) { pending = undefined; return; }
    grant.attempts++;
    if (grant.sendCode ? !grant.sentFrom || entered !== grant.challenge.code : entered !== undefined) return;
    const match = directProof(grant);
    if (!match || (grant.sendCode && (grant.contact?.key !== match.target.chat.key || grant.contact.guid !== match.line.guid ||
        (match.target.account && match.target.account !== grant.sentFrom)))) return;
    const { address, destination } = grant.challenge;
    const { key } = match.target.chat;
    const keep = (linked.get(bot) ?? []).filter(link => link.address.includes("@") !== address.includes("@"));
    linked.set(bot, [...keep, { key, address, destination, account: grant.sentFrom ?? match.line.account }]);
    pending = undefined;
    return key;
  }

  function binding(bot: string, target: Target) {
    return linked.get(bot)?.find(link => target.chat.group
      ? target.chat.members.some(member => normalizeIMessageAddress(member) === link.address)
      : target.chat.key === link.key);
  }
  function cancel(bot: string) { if (pending?.bot === bot) pending = undefined; }
  return {
    begin, outbound, dispatch, verify, cancel,
    unlink(bot: string) { linked.delete(bot); cancel(bot); },
    list: (bot: string) => (linked.get(bot) ?? []).map(({ address, destination }) => ({ address, destination })),
    binding,
    destination: (bot: string, target: Target) => binding(bot, target)?.destination,
  };
}
