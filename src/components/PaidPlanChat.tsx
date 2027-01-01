import { autoRoute, modelMatcher, modelSearchHint, popularModels, rankedModels } from "./paid-models";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { ArrowLeftRight, Check, ChevronDown, Loader2, Search, Sparkles } from "lucide-react";
import { activeLocale, t } from "@/lib/i18n";
import { rememberPlanModel, useStartupBotPlan } from "./StartupBotPlanStatus";
import { hasPaidDraft, paidDraftFor, soleDraftMembership, usePaidDraft } from "./paid-draft";
import { usePaidFiles } from "./paid-files";
import type { PaidRecoveryOption } from "./paid-recovery";
import { cn } from "@/lib/cn";

type StreamHandlers = { delta(text: string): void; done(model?: string, historyTruncated?: boolean, truncated?: boolean): void; error(reason: string): void };
type ActiveStream = { streamId: string; threadId: string; accountId: string; membership: string; accountRevision: number; seq: number; handlers: StreamHandlers };
const routes = new Map<string, string | null>();
function savedDraftRoute(scope: string) {
  const membership = soleDraftMembership(scope);
  return membership && JSON.stringify([scope, membership]);
}

function groups(models: string[]) {
  const grouped = new Map<string, string[]>();
  const {top, rest} = rankedModels(models);
  for (const model of rest) {
    const slash = model.indexOf("/");
    const group = slash < 0 ? "Models" : model.slice(0, slash);
    grouped.set(group, [...(grouped.get(group) ?? []), model]);
  }
  if (top.length) return [[t("decider.model.recommended"), top], ...grouped] as [string, string[]][];
  return [...grouped];
}

export function usePaidPlanChat(threadId: string, eligible = true, scope = threadId, ordinaryDraft = false, sharedPlan?: ReturnType<typeof useStartupBotPlan>, awaitingSource = false, newChatRevision?: number) {
  const bridge = window.ogb?.remoteClient?.active ? undefined : window.ogb?.paidPlanChat;
  const localPlan = useStartupBotPlan(eligible && !sharedPlan);
  const {snapshot:status,membership,failed,refresh,busy:checking,accountRevision} = sharedPlan ?? localPlan;
  const [selected, setEnabled] = useState(() => {
    if (!bridge || !eligible || !hasPaidDraft(scope)) return false;
    const savedRoute = savedDraftRoute(scope);
    return !savedRoute || routes.get(savedRoute) !== null;
  });
  const enabled = eligible && selected;
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<ActiveStream | null>(null);

  const owner = status?.accountId;
  const route = membership && JSON.stringify([scope, membership]);
  const [selectedRoute, setSelectedRoute] = useState<string>();
  const pendingPersonal = useRef<string | undefined>(undefined);
  const sourceScope = JSON.stringify([scope, accountRevision, newChatRevision]);
  const draft = usePaidDraft(scope, enabled && route === selectedRoute ? membership : undefined, model);
  const images = status?.images === true && (status.imageModels === undefined ||
    (Array.isArray(status.imageModels) && status.imageModels.includes(model)));
  const files = usePaidFiles(draft, status?.attachments === true, images, checking);
  const exhausted = status?.remaining === 0 &&
    !(status.creditAvailable === true && !status.exhausted && !status.reconciling && !status.receiptReview && !status.settling);
  // A lost connection must never move a paid draft to a different provider.
  const unavailable = enabled && (failed || exhausted || status?.settling === true || (draft.needsConfirmation && checking) || !owner ||
    selectedRoute !== route || !status?.models?.includes(model));
  const prepared = useRef({ key: "", at: 0 });
  const prepare = useCallback((value: string) => {
    if (!bridge || !owner || failed || exhausted || status?.canPrepare === false || status?.settling || !status?.models?.includes(value) || active.current) return;
    const key = JSON.stringify([membership, value]);
    const at = Date.now();
    if (prepared.current.key === key && at - prepared.current.at < 8000) return;
    const ticket = { key, at };
    prepared.current = ticket;
    const missed = () => { if (prepared.current === ticket) ticket.at = at - 6000; };
    void bridge.prepare(value).then(r => {if (r && typeof r === "object" && "prepared" in r && r.prepared === false) missed();}, missed);
  }, [bridge, owner, membership, failed, exhausted, status]);
  const prime = useCallback(() => {
    if (enabled && !unavailable && !document.hidden) prepare(model);
  }, [enabled, unavailable, model, prepare]);
  const timer = useRef<number | undefined>(undefined);
  const edit = (field: HTMLTextAreaElement) => {
    window.clearTimeout(timer.current);
    if (!enabled || unavailable || status?.canPrepare === false || !field.value.trim() || busy) return;
    prime();
    const ticket = prepared.current;
    timer.current = window.setTimeout(() => {
      if (ticket === prepared.current && document.activeElement === field && field.value.trim() &&
          Date.now() - ticket.at < 12000) prime();
    }, Math.max(0, ticket.at + 8200 - Date.now()));
  };
  useEffect(() => () => window.clearTimeout(timer.current), [prime, threadId, busy]);
  const cancel = useCallback((reason = "cancelled") => {
    const current = active.current;
    if (!current) return;
    active.current = null;
    setBusy(false);
    void bridge?.cancel(current.streamId).catch(() => {});
    current.handlers.error(reason);
    if (reason !== "thread_changed" && reason !== "owner_changed") refresh();
  }, [bridge, refresh]);
  useEffect(() => {
    if (!bridge) return;
    return bridge.onStream((frame) => {
      const current = active.current;
      if (!current || current.streamId !== frame.streamId || current.threadId !== frame.threadId || current.accountId !== frame.accountId) return;
      if (frame.seq <= current.seq) return;
      if (frame.seq !== current.seq + 1) return cancel("missing_frame");
      current.seq = frame.seq;
      if (frame.type === "delta" && frame.delta) current.handlers.delta(frame.delta);
      else if (frame.type === "done") {
        active.current = null; setBusy(false);
        if (frame.model) rememberPlanModel(current.membership, frame.model);
        if (frame.historyTruncated || frame.truncated) current.handlers.done(frame.model, frame.historyTruncated, frame.truncated);
        else current.handlers.done(frame.model);
        refresh();
      }
      else if (frame.type === "error") { active.current = null; setBusy(false); current.handlers.error(frame.reason ?? "failed"); refresh(); }
    });
  }, [bridge, refresh, cancel]);

  useEffect(() => {
    const running = active.current;
    if (running && (running.accountRevision !== accountRevision ||
        (!checking && !failed && running.membership !== membership))) cancel("owner_changed");
  }, [accountRevision, cancel, checking, membership, failed]);
  const chooseModel = useCallback((value: string) => {
    if (!owner || !route || failed || exhausted || status?.settling || !status?.models?.includes(value) || active.current) return false;
    pendingPersonal.current = undefined;
    routes.set(route, value);
    setSelectedRoute(route);
    setModel(value);
    setEnabled(true);
    prepare(value);
    return true;
  }, [prepare, status, owner, route, failed, exhausted]);

  useEffect(() => {
    if (pendingPersonal.current !== sourceScope || !eligible) pendingPersonal.current = undefined;
    if (pendingPersonal.current && route && status?.ready) {
      pendingPersonal.current = undefined;
      routes.set(route, null);
      setSelectedRoute(route);
      setEnabled(false);
      return;
    }
    if (awaitingSource || active.current || busy || files.pending) return;
    if (selectedRoute && (selectedRoute === route || (hasPaidDraft(scope) && !(membership && paidDraftFor(scope, membership))))) return;
    if (eligible && owner && membership && route && status?.ready) {
      const saved = paidDraftFor(scope, membership);
      const explicit = routes.get(route);
      const choice = explicit ?? saved?.model ?? autoRoute;
      if (explicit === null || (explicit === undefined && ordinaryDraft && !saved)) {
        setSelectedRoute(route);
        setEnabled(false);
        return;
      }
      if (!explicit && !saved && !status.models?.includes(choice)) return;
      setSelectedRoute(route);
      setModel(choice);
      setEnabled(true);
      prepare(choice);
    }
  }, [eligible, selectedRoute, owner, membership, status, prepare, scope, sourceScope, ordinaryDraft, route, awaitingSource, busy, files.pending]);

  useEffect(() => () => cancel("thread_changed"), [threadId, scope, newChatRevision, eligible, cancel]);
  const leaveEmptyPlan = useCallback(() => {
    if (!active.current && membership && !paidDraftFor(scope, membership)) setEnabled(false);
  }, [scope, membership]);

  const start = useCallback(async (input: { id: string; streamId: string; accountId: string; text: string; history?: Array<{ question: string; answer: string }> }, handlers: StreamHandlers) => {
    if (!enabled || unavailable || !bridge || !status?.ready || !status.accountId || !membership || (status.ends && status.ends <= Date.now()) || input.accountId !== status.accountId || !status.models?.includes(model) || active.current) throw new Error("Startup AI Plan is not ready.");
    const { streamId } = input;
    const entry: ActiveStream = { streamId, threadId, accountId: status.accountId, membership, accountRevision, seq: 0, handlers };
    prepared.current = { key: "", at: 0 };
    active.current = entry;
    setBusy(true);
    try {
      if (files.pending || files.denied) throw new Error("Attachment unavailable.");
      const started = await bridge.start({ ...input, threadId, model, sessionScope: status.sessionScope, plan: status.plan, ends: status.ends,
        ...(files.payload ? { attachments:files.payload } : {}) });
      if (active.current !== entry) { void bridge.cancel(streamId); return; }
      if (started.streamId !== streamId || started.accountId !== status.accountId) cancel("owner_changed");
    } catch (error) {
      if (active.current === entry) {
        active.current = null; setBusy(false);
        handlers.error("failed"); refresh();
      }
      throw error;
    }
  }, [bridge, cancel, model, status, threadId, enabled, unavailable, refresh, accountRevision, membership, files.pending, files.denied, files.payload]);

  return { available: enabled || status?.ready === true, failed, exhausted: exhausted && !status?.settling, settling:status?.settling, receiptReview:status?.receiptReview, prime, edit, draft, files, needsConfirmation: draft.needsConfirmation, takePrompt: draft.takePrompt, accountId: status?.accountId, models: status?.models ?? [],
    model: route === selectedRoute && status?.models?.includes(model) ? model : "", unavailable,
    locked: !!(failed || exhausted || status?.settling || !owner),
    chooseModel, enabled, leaveEmptyPlan, setEnabled: (value:boolean) => {
      if (active.current) return;
      const target = route || savedDraftRoute(scope);
      pendingPersonal.current = !value && !target ? sourceScope : undefined;
      if (!value && target) routes.set(target, null);
      setEnabled(value);
    }, busy, isBusy: () => active.current !== null, start, cancel, refresh };
}

function PaidModelDialog({ children, close }: { children: ReactNode; close(): void }) {
  const dialog = useRef<HTMLDivElement>(null);
  useModalDialog(dialog, close, { cycleTab: true });
  return <div ref={dialog} role="dialog" aria-modal="true" tabIndex={-1} aria-label={t("model.choose")}
    className="absolute bottom-full start-0 z-[85] mb-2 max-h-[min(48dvh,22rem)] w-[min(19rem,80vw)] overflow-y-auto overscroll-contain rounded-xl border border-hairline bg-menu p-1 shadow-xl">
    {children}
  </div>;
}

export function PaidPlanModelPicker({ available, models, model, enabled, busy, locked = false, onDisable, onChoose, ownProvider, backup, recovery }: {
  available: boolean; models: string[]; model: string; enabled: boolean; busy: boolean; locked?: boolean;
  ownProvider?: string; backup?: string; recovery?: PaidRecoveryOption;
  onDisable: () => void; onChoose: (model: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const matches = useMemo(() => modelMatcher(query), [query]);
  const autoAvailable = models.includes(autoRoute) && matches(autoRoute);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!container.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const filtered = useMemo(() =>
    groups(models.filter(item => item !== autoRoute && matches(item))), [models, matches]);
  if (!available) return null;
  const choose = (id: string) => { if (busy || locked) return; onChoose(id); setOpen(false); trigger.current?.focus(); };
  return <div className="pointer-events-auto relative min-w-0 max-w-[min(10.5rem,34vw)]" ref={container} data-paid-plan-picker=""
    onKeyDown={e=>{
      if (!open || e.nativeEvent.isComposing) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="dialog"] button:not(:disabled)'));
        if (!rows.length) return;
        e.preventDefault(); e.stopPropagation();
        const i = rows.indexOf(document.activeElement as HTMLButtonElement);
        rows[e.key === "ArrowDown" ? (i+1)%rows.length : i<=0 ? rows.length-1 : i-1].focus();
      }
    }}>
    <button type="button" ref={trigger} aria-haspopup="dialog"
      title={enabled && model ? model === autoRoute ? "Smart Auto" : popularModels.get(model) ?? model : undefined}
      aria-label={enabled && model === autoRoute ? "Smart Auto, OpenRouter Auto Router" :
        [t("paidChat.chooseModel"),t("paidChat.plans"),enabled && model && (popularModels.get(model) ?? model)].filter(Boolean).join(", ")} aria-expanded={open} disabled={busy} onClick={() => {setQuery("");setOpen((value) => !value)}}
      className={cn("flex max-w-full min-h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium hover:bg-raised-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus",
        enabled ? "bg-accent/10 text-accent-text" : "text-ink-secondary")}>
      <Sparkles size={13} aria-hidden="true" /> <bdi className="truncate" dir="ltr">{enabled ? (model === "openrouter/auto" ? "Smart Auto" : model ? popularModels.get(model) ?? model.split("/").pop() : t("model.choose")) : "Startup AI Plan"}</bdi> <ChevronDown size={12} aria-hidden="true" />
    </button>
    {open && <PaidModelDialog close={() => { setOpen(false); trigger.current?.focus(); }}>
      <label className="sticky top-0 z-10 flex items-center gap-2 rounded-lg bg-card px-2.5"><Search size={13} className="text-ink-tertiary" aria-hidden="true" /><input autoFocus value={query} onKeyDown={event => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.stopPropagation(); event.preventDefault();
        const top = autoAvailable ? "openrouter/auto" : filtered[0]?.[1]?.[0];
        if (top) choose(top);
      }} onChange={(event) => setQuery(event.target.value)} aria-label={t("model.search")} placeholder={modelSearchHint(models,activeLocale(),t("model.search"))} className="min-h-9 min-w-0 flex-1 bg-transparent text-xs text-ink outline-none placeholder:text-ink-tertiary" /></label>
      {recovery && !query && <label className="mt-1 flex cursor-pointer gap-2 border-b border-hairline px-2.5 py-2 text-xs text-ink-secondary">
        <input type="checkbox" data-paid-recovery="" className="mt-0.5 self-start" checked={recovery.checked} disabled={busy}
          onChange={() => { recovery.toggle(); setOpen(false); trigger.current?.focus(); }} />
        <span className="min-w-0 break-words">
          <span className="block font-medium">{t("settings.recovery.title")} · {t("chat.newMessagesAria")}</span>
          {t("limits.atLimit", {engine:"Startup AI Plan"})} → <bdi>{recovery.label}</bdi>
          <span className="mt-1 block text-[11px]">{t("settings.recovery.charges")}</span>
        </span>
      </label>}
      {autoAvailable && <button type="button" disabled={busy || locked} aria-pressed={enabled && model === "openrouter/auto"} onClick={() => choose("openrouter/auto")} className={cn("mt-1 flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs", model === "openrouter/auto" && enabled ? "bg-menu-active text-ink" : "text-ink-secondary hover:bg-menu-hover")}><Sparkles size={13} aria-hidden="true" /><span className="min-w-0 flex-1"><span className="block">Smart Auto</span><span className="block text-[10px] text-ink-tertiary">OpenRouter Auto Router</span></span></button>}
      {filtered.map(([group, rows]) => <div key={group} className="mt-1"><div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-ink-tertiary">{group}</div>{rows.map((item) => <button key={item} type="button" disabled={busy || locked} aria-pressed={enabled && model === item} onClick={() => choose(item)} className={cn("flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-start text-xs", model === item && enabled ? "bg-menu-active text-ink" : "text-ink-secondary hover:bg-menu-hover")}><bdi dir="ltr" className="min-w-0 flex-1 break-words">{popularModels.get(item) ?? item.slice(item.indexOf("/") + 1)}</bdi>{enabled && item===model && <Check aria-hidden size={16}/>}</button>)}</div>)}
      {!filtered.length && !autoAvailable && <p className="px-2.5 py-4 text-center text-xs text-ink-tertiary">{t("model.noMatch",{query})}</p>}
      {enabled && <button type="button" data-paid-use-own="" disabled={busy} onClick={() => { onDisable(); setOpen(false); trigger.current?.focus(); }}
        className="sticky bottom-0 mt-1 flex min-h-10 w-full items-center gap-2 border-t border-hairline bg-menu px-2.5 text-start text-xs text-ink-secondary hover:bg-menu-hover">
        <ArrowLeftRight size={14} aria-hidden="true" /><span className="min-w-0">
          <span className="block truncate">{t("settings.simple.ai.yours")} · Sub / API{ownProvider && <bdi> · {ownProvider}</bdi>}</span>
          {backup && <span className="block truncate text-[11px]">{t("settings.ai.backupModel")} · <bdi>{backup}</bdi></span>}
        </span>
      </button>}
    </PaidModelDialog>}
    {busy && <span role="status" className="sr-only"><Loader2 size={12} aria-hidden="true" /> {t("paidChat.working")}</span>}
  </div>;
}
