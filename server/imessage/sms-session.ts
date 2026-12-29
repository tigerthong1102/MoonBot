import { randomBytes } from "node:crypto";
import { isIMessageStop } from "../../shared/imessage.ts";
import { smsNumber, type SmsState } from "../../shared/sms.ts";
import { redactSecretsInText } from "../../shared/redact.ts";
import { forwardedSms, type SmsSource } from "./sms-inbox.ts";

function safeText(s: string) {
  const compact = s.normalize("NFKC");
  return s.trim() && !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069\ufffc]/u.test(s.replace(/[\n\r]/g, "")) &&
    !/(?:\p{Nd}[\s.-]*){4}|\b(?:otp|pin|verification|passcode|password|join|2fa|one.time code)\b/iu.test(compact) &&
    redactSecretsInText(s) === s;
}

export function smsReceivers(source: SmsSource = forwardedSms()) {
  const active = new Map<string, { state: SmsState; stop(): void; poll(): void }>();
  function close(bot: string) { active.get(bot)?.stop(); }
  function open(bot: string, destination: string, senders: string[], valid: () => boolean) {
    if (!valid() || !bot || active.has(bot) || active.size >= 12 || destination !== smsNumber(destination) ||
        !senders.length || senders.length > 12 || new Set(senders).size !== senders.length ||
        senders.some(s => s === destination || smsNumber(s) !== s)) throw new Error("invalid_sms_scope");
    for (const { state } of active.values()) {
      if (destination === state.destination && state.peers.some(p => senders.includes(p.number))) throw new Error("sms_conflict");
    }
    const started = Date.now();
    const state: SmsState = { destination, until: started + 30 * 60_000, joinUntil: started + 5 * 60_000,
      peers: senders.map(number => ({ number, phrase: "JOIN " + randomBytes(7).toString("hex").toUpperCase() })), messages: [] };
    const controller = new AbortController(), seen = new Set<string>(), joined = new Map<string, number>();
    let cursor = source.watermark();
    let debounce: ReturnType<typeof setTimeout> | undefined;
    const timer = setInterval(poll, 4000);
    timer.unref();
    function stop() {
      if (controller.signal.aborted) return;
      clearInterval(timer); clearTimeout(debounce);
      controller.abort(); seen.clear(); joined.clear();
      state.peers = []; state.messages = [];
      active.delete(bot);
    }
    function poll() {
      if (controller.signal.aborted) return;
      try {
        const now = Date.now();
        if (now >= state.until || !valid()) return stop();
        state.peers = state.peers.filter(p => !p.phrase || now < state.joinUntil);
        if (!state.peers.length) return stop();
        const page = source.read(destination, state.peers.map(p => p.number), cursor);
        if (page.cursor < cursor || page.lines.length > 256) return stop();
        cursor = page.cursor;
        for (const item of page.lines) {
          if (!item.id || !Number.isFinite(item.at) || item.at < started || item.at > now + 30_000 || seen.has(item.id)) continue;
          const peer = state.peers.find(p => p.number === item.from);
          if (!peer) continue;
          seen.add(item.id);
          if (seen.size > 2000) return stop();
          if (isIMessageStop(item.text)) {
            state.peers = state.peers.filter(p => p !== peer);
            state.messages = state.messages.filter(m => m.from !== peer.number);
            joined.delete(peer.number);
            if (!state.peers.length) return stop();
          } else if (peer.phrase) {
            if (item.at < state.joinUntil && item.text.trim() === peer.phrase) {
              joined.set(peer.number, item.at);
              delete peer.phrase;
            }
          } else if (item.at >= (joined.get(peer.number) ?? Infinity) && item.text.length <= 1600 && safeText(item.text)) {
            state.messages.push({ from: item.from, at: item.at, text: item.text });
            if (state.messages.length > 50) state.messages.shift();
          }
        }
      } catch { stop(); }
    }
    active.set(bot, { state, stop, poll });
    try {
      source.listen(() => {
        if (!debounce && !controller.signal.aborted) {
          debounce = setTimeout(() => { debounce = undefined; poll(); }, 100);
          debounce.unref();
        }
      }, controller.signal);
      poll();
      if (!active.has(bot)) throw new Error("sms_unavailable");
      return structuredClone(state);
    } catch (e) { stop(); throw e; }
  }
  function check(bot: string) {
    const item = active.get(bot);
    if (!item) return null;
    item.poll();
    return active.has(bot) ? structuredClone(item.state) : null;
  }
  return { open, check, close, access: () => source.access?.() ?? "unavailable" };
}
