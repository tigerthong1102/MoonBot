import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, type Bot, type ConfigStatus, type InstanceInfo, type ModelSelection } from "@/state/store";
import type { PaidTranscript } from "./paid-transcript";

type Plan = PaidTranscript["plan"];
type Status = NonNullable<Plan["snapshot"]>;
export type PaidRecoveryOption = { label:string; checked:boolean; toggle():void };
const apiSlots = {
  claudeApi:"anthropic", xaiApi:"xai", openai:"openai", openrouter:"openrouter", openaiCompat:"openaiCompat",
  mistral:"mistral", minimax:"minimax", cerebras:"cerebras", groq:"groq", greenference:"greenference",
  modelgo:"modelgo", deepseek:"deepseek", meta:"meta", opencodeGo:"opencodeGo",
} as const;

function destination(selection:ModelSelection, instances:InstanceInfo[], config:ConfigStatus, email:string) {
  const engine = instances.find(item => item.instanceId === selection.instanceId);
  const state = engine?.snapshot;
  if (!engine || !state || state.state !== "available" || state.authenticated !== true || state.unverified ||
      state.busy || state.freeFallback || state.installing || state.missing || state.paidPlanRequired ||
      state.authenticationUnavailableReason || engine.policy || engine.managed || engine.modelsUnconfirmed ||
      engine.modelsUnreadable || engine.access === "custom") return;
  const model = engine.models?.options.find(item => item.id === selection.model);
  if (!model || model.orgBlocked || model.needsCliUpdate || model.unavailableInChat || model.custom) return;
  const owner = state.account?.email?.trim().toLowerCase();
  if (owner && owner !== email) return;
  const ends = state.account?.signInEndsAt;
  if (ends && !(Date.parse(ends) > Date.now())) return;
  const metered = engine.access === "api" || state.billing === "metered" || state.account?.method === "api-key";
  let suffix: string | undefined;
  if (metered) {
    // A CLI key with no identifiable saved key slot is available only by hand.
    if (!Object.hasOwn(apiSlots, selection.instanceId)) return;
    const saved = config[apiSlots[selection.instanceId as keyof typeof apiSlots]];
    if (!saved?.configured || !saved.last4 || saved.last4.length !== 4) return;
    suffix = saved.last4;
  } else if (!owner || (engine.access !== "subscription" && state.billing !== "subscription")) return;
  const label = [metered ? "API" : "Sub", engine.displayName, selection.model].join(" · ");
  const identity = [selection, engine.driverKind, engine.access, engine.url, label, state.billing, owner,
    state.account?.organization, state.account?.method, suffix];
  return { label, identity };
}

export function recoveryRoute(bot:Bot, instances:InstanceInfo[], config:ConfigStatus | null, email?:string) {
  const account = email?.trim().toLowerCase();
  if (!account || !config || config.team || config.cloudHome || !bot.modelSelection) return;
  const main = destination(bot.modelSelection, instances, config, account);
  if (!main) return;
  const recovery = config.automaticRecovery;
  if (!bot.fallback?.length && recovery?.enabled && !recovery.backup) return;
  const backups = bot.fallback?.length ? bot.fallback : recovery?.enabled && recovery.backup ? [recovery.backup] : [];
  const chain = backups.map(item => destination(item, instances, config, account));
  if (chain.some(item => !item)) return;
  // The normal composer retains its bot-specific chain, or its configured ACP backup.
  // Consent to one chain cannot silently authorize another chargeable destination.
  return { label:main.label, id:JSON.stringify([account, main.identity, !!bot.fallback?.length, chain.map(item=>item?.identity)]) };
}

export function confirmedLimit(status?:Status) {
  if (status && ["review","pending","receiptReview","reconciling"].some(flag => flag in status && Reflect.get(status,flag) !== false)) return false;
  return status?.ready === true && status.exhausted === true && status.remaining === 0 && !status.settling &&
    !!status.ends && status.ends > Date.now() && (!status.next || status.next > Date.now());
}

const choices = new Map<string,string>();
const listeners = new Set<() => void>();
const subscribe = (listener:() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
function setChoice(bot:string, value?:string) {
  if (value) choices.set(bot, value); else choices.delete(bot);
  for (const listener of listeners) listener();
}

// Only change the source selector of an empty chat. There is deliberately no send,
// prompt, attachment, draft, settings write or provider inference in this path.
export function usePaidRecovery({bot, instances, config, transcript, empty, leave}: {
  bot?:Bot; instances:InstanceInfo[]; config:ConfigStatus | null; transcript?:PaidTranscript;
  empty:boolean; leave():void;
}) {
  const plan = transcript?.plan, status = plan?.snapshot;
  const id = bot?.id, scope = transcript?.scope;
  const saved = useSyncExternalStore(subscribe, () => id ? choices.get(id) : undefined, () => undefined);
  const [switched, setSwitched] = useState<string>();
  const ready = !!plan?.membership && !!status?.ready && !plan.failed && !plan.busy && !status.settling;
  const route = bot && ready ? recoveryRoute(bot, instances, config, status?.email) : undefined;
  const binding = route && JSON.stringify([plan?.membership, route.id]);
  const checked = !!binding && binding === saved;
  const handoff = JSON.stringify([binding,scope]);
  const attempt = checked && switched !== handoff && empty && transcript?.paidMode && confirmedLimit(status);
  const revision = plan?.accountRevision, refresh = plan?.refresh;
  const previous = useRef(revision);
  useLayoutEffect(() => {
    const changed = previous.current !== revision;
    previous.current = revision;
    if (id && saved && choices.get(id) === saved &&
        (changed || (plan && !plan.busy && (status || plan.failed || plan.requiresSignIn) && !status?.settling && saved !== binding)))
      setChoice(id);
  }, [id, saved, binding, plan, status, revision]);
  useLayoutEffect(() => {
    if (!attempt || !bot || !id || !scope || !binding || document.hidden || choices.get(id) !== binding) return;
    // ChatView can retain a snapshot while the person opens another conversation.
    if (!status?.checkedAt || Date.now() - status.checkedAt > 5000) { refresh?.(); return; }
    const ctl = new AbortController();
    const init = {signal:ctl.signal, cache:"no-store" as const, timeoutMs:15_000};
    const invalidate = () => { if (!ctl.signal.aborted && choices.get(id) === binding) setChoice(id); };
    void Promise.all([api<{instances:InstanceInfo[]}>("/api/instances?fresh=1", init), api<ConfigStatus>("/api/config", init)])
      .then(([fresh, settings]) => {
        if (ctl.signal.aborted || document.hidden || choices.get(id) !== binding || !confirmedLimit(status)) return;
        if (recoveryRoute(bot, fresh.instances, settings, status?.email)?.id !== route?.id) return invalidate();
        setSwitched(handoff);
        leave();
      }).catch(invalidate);
    return () => ctl.abort();
  }, [attempt, binding, id, scope, route?.id, status, revision, leave, handoff, refresh]);
  const option:PaidRecoveryOption | undefined = route && id && binding && plan ? {
    checked, label:route.label, toggle() {
      setSwitched(undefined);
      setChoice(id, checked ? undefined : binding);
      if (!checked) plan.refresh();
    },
  } : undefined;
  return {option, switched:checked && !transcript?.paidMode && switched === handoff && confirmedLimit(status)};
}
