import { ActionIcon } from "@/components/ActionIcon";
import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { localSetupImport } from "@/lib/setup-import";
import { TwinReferenceGrant } from "./TwinReferenceGrant";
import { ForgetBrainPages } from "./ForgetBrainPages";
import { watchBrainPages, withCurrentBrainPage } from "./brain-erasure";
import { ZaloPrivateKnowledge } from "./ZaloPrivateKnowledge";
import { libraryOwner } from "./source-cache";
import { observeLibraryOwner } from "./source-sync";
import {
  approvePage,
  brainOwner,
  evidenceReader,
  newPage,
  pageKinds,
  searchPages,
  sharesSource,
  verifiedPages,
  type BrainEvidence,
  type BrainPage,
  type BrainSelection,
  type VerifiedPage,
} from "./brain";
import { cloudAsleep } from "@/lib/cloud-power";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { Select } from "../Select";
import { ZaloKnowledgeDraft, type ZaloKnowledgeExcerpt } from "./ZaloKnowledgeDraft";
import { SourceCitation } from "./SourceCitation";
import { useStoreDispatch, useStoreSelector, sameFields } from "@/state/store-select";
import { closeConversationDialog } from "../conversation-share/conversation-share";

const field = "my-1 block w-full rounded-lg border border-hairline bg-inset p-2 text-ink";

export default function BrainDialog({ threadId, selection, initialQuery = "", zaloExcerpt, close = closeConversationDialog }: { threadId: string; selection?: BrainSelection; initialQuery?: string; zaloExcerpt?: ZaloKnowledgeExcerpt; close?: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useModalDialog(panel, close);
  const dispatch = useStoreDispatch();
  const state = useStoreSelector(({ bots, config }) => ({ bots, config }), sameFields);
  const [pages, setPages] = useState<VerifiedPage[]>([]);
  const [draft, setDraft] = useState<VerifiedPage | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const [error, setError] = useState(false);
  const [ready, setReady] = useState(false);
  const [shelfOpen, setShelfOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [epoch, refresh] = useState(0);
  const view = useRef<AbortController | null>(null);
  const account = useRef<string | null>(null);
  const proposed = useRef(false);
  const activeDraft = useRef(draft);
  activeDraft.current = draft;
  useEffect(() => {
    let alive = true,
      reading = false;
    function hide() {
      view.current?.abort();
      setReady(false);
      setPages([]);
    }
    async function read(background = false) {
      hide();
      if (document.hidden || (background && cloudAsleep())) return;
      const controller = new AbortController(),
        signal = controller.signal;
      view.current = controller;
      reading = true;
      try {
        const owner = await brainOwner(signal, background);
        if (!owner) throw new Error();
        if (account.current && account.current !== owner) {
          close();
          return;
        }
        account.current = owner;
        const visible = await verifiedPages(owner, signal, background);
        let pending = activeDraft.current;
        if (pending && pending.page.version > 0 && !visible.some(({ page }) =>
          page.id === pending!.page.id && page.version === pending!.page.version)) {
          activeDraft.current = pending = null;
          setDraft(null);
          proposed.current = true;
        }
        const source = pending?.page.source ?? (!proposed.current ? selection : undefined);
        const evidence = source ? await evidenceReader(owner, signal, background)(source) : null;
        if ((source && !evidence) || (await brainOwner(signal, background)) !== owner) throw new Error();
        signal.throwIfAborted();
        if (!alive) return;
        setPages(visible);
        setError(false);
        if (evidence && !pending) {
          proposed.current = true;
          setDraft({ page: newPage(owner, evidence), evidence });
        }
        setReady(true);
      } catch {
        if (alive && !signal.aborted) {
          setPages([]);
          setDraft(null);
          setError(true);
        }
      } finally {
        if (view.current === controller) reading = false;
      }
    }
    const sync = () => { if (!reading) void read(); };
    const backgroundSync = () => { if (!reading) void read(true); };
    const visibility = () => { void read(); };
    const documentSync = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.signal !== view.current?.signal) (detail?.background ? backgroundSync : sync)();
    };
    const unavailable = () => {
      hide();
      setDraft(null);
      setError(true);
    };
    const stop = observeLibraryOwner(
      () => (account.current ? JSON.stringify([account.current, threadId]) : null),
      unavailable,
    );
    const stopWatchingPages = watchBrainPages(() => { void read(true); });
    const timer = window.setInterval(backgroundSync, 60000);
    window.addEventListener("focus", sync);
    window.addEventListener("startupbot-document-sync", documentSync);
    document.addEventListener("visibilitychange", visibility);
    void read();
    return () => {
      alive = false;
      view.current?.abort();
      stop();
      stopWatchingPages();
      window.clearInterval(timer);
      window.removeEventListener("focus", sync);
      window.removeEventListener("startupbot-document-sync", documentSync);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [threadId, selection, epoch, close]);

  async function approve() {
    const signal = view.current?.signal;
    if (!draft || !signal || saving || !ready) return;
    setSaving(true);
    try {
      await approvePage(draft.page, signal);
      signal.throwIfAborted();
      activeDraft.current = null;
      setDraft(null);
      refresh((count) => count + 1);
    } catch {
      if (!signal.aborted) {
        setDraft(null);
        setReady(false);
        setError(true);
      }
    } finally {
      setSaving(false);
    }
  }
  function edit(patch: Partial<Pick<BrainPage, "title" | "body" | "kind">>) {
    setDraft((current) => current && { ...current, page: { ...current.page, ...patch } });
  }
  async function exportPage(item: VerifiedPage) {
    const signal = view.current?.signal;
    if (!ready || !signal) return;
    try {
      if ((await libraryOwner(undefined, true, true)) !== item.page.owner) throw new Error();
      const source = await evidenceReader(item.page.owner, signal)(item.page.source);
      if (!source || (await libraryOwner(undefined, true, true)) !== item.page.owner) throw new Error();
      signal.throwIfAborted();
      await withCurrentBrainPage(item.page, signal, page => {
        const data = [
          "# " + page.title,
          page.body,
          "## " + t("brain.evidence"),
          source.label,
          source.quote,
          ...source.citations.flatMap((c) => [c.label, c.quote]),
          JSON.stringify(source.source),
          new Date(page.approvedAt).toISOString(),
        ].join("\n\n");
        const url = URL.createObjectURL(new Blob([data], { type: "text/markdown;charset=utf-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "brain-" + page.id + ".md";
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    } catch {
      if (!signal.aborted) {
        setReady(false);
        setError(true);
      }
    }
  }
  function forgetAction(page: BrainPage | null) {
    const resolved = account.current, signal = view.current?.signal;
    if (!resolved || !signal || signal.aborted) return null;
    return <ForgetBrainPages owner={resolved} page={page} signal={signal}
      changed={() => { setReady(false); setPages([]); refresh(n => n + 1); }}
      failed={() => { setReady(false); setPages([]); setError(true); }} />;
  }
  function reference(evidence: BrainEvidence) {
    const src = evidence.source;
    return (
      <details className="my-2">
        <summary className="cursor-pointer text-accent-text">{evidence.label}</summary>
        <blockquote className="my-2 max-h-40 overflow-auto whitespace-pre-wrap break-words border-s-2 border-hairline ps-3">
          {evidence.quote}
        </blockquote>
        {src.kind === "document" ? (
          <SourceCitation {...src} signal={view.current?.signal}>{t("brain.openSource")}</SourceCitation>
        ) : (
          <button
            className="ui-button ui-button-sm"
            onClick={() => {
              const bot = state.bots.find(
                (b) => b.threadId === src.threadId || b.tasks?.some((task) => task.threadId === src.threadId),
              );
              if (!bot) return;
              dispatch({ type: "select", id: bot.id });
              if (bot.threadId !== src.threadId)
                dispatch({ type: "switchTask", botId: bot.id, threadId: src.threadId });
              dispatch({ type: "revealThread", threadId: src.threadId });
              dispatch({ type: "focusMessage", threadId: src.threadId, messageId: src.messageId });
              close();
            }}
          >
            {t("brain.openSource")}
          </button>
        )}
        {evidence.citations.map((c, i) => (
          <p className="my-2 whitespace-pre-wrap break-words" key={i}>
            <strong>{c.label}</strong>
            <br />
            {c.quote}
          </p>
        ))}
      </details>
    );
  }
  const visible = searchPages(pages, query);
  return (
    <div className="ui-scrim fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-6">
      <div ref={panel} role="dialog" aria-modal="true" tabIndex={-1} aria-label={t("brain.name")}
        className="ui-modal max-h-[88dvh] w-full max-w-2xl overflow-auto p-5 text-sm text-ink">
      <header className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t("brain.name")}</h2>
        <button className="ui-button ui-button-sm" onClick={close} title={t("reconcile.close")}><ActionIcon label={t("reconcile.close")} name="X" /></button>
      </header>
      {ready && !draft && account.current === "local" && localSetupImport(state.config?.cloudHome === true) && <ZaloPrivateKnowledge query={query} open={shelfOpen} setOpen={setShelfOpen} />}
      {error && (
        <p role="alert">
          {t("brain.unavailable")}{" "}
          <button className="ui-button ui-button-sm" onClick={() => refresh((n) => n + 1)}>
            {t("chat.retry")}
          </button>
        </p>
      )}
      {!ready && !error && <p role="status">{t("knowledge.reading")}</p>}
      {ready &&
        (draft ? (
          <section>
            <h3 className="my-2 font-semibold">{t("brain.review")}</h3>
            <label>
              {t("brain.kind")}{" "}
              <Select value={draft.page.kind} onChange={(e) => edit({ kind: e.target.value as BrainPage["kind"] })}>
                {pageKinds.map((k) => (
                  <option key={k} value={k}>
                    {t(`brain.${k}`)}
                  </option>
                ))}
              </Select>
            </label>
            <label className="block">
              {t("brain.title")}
              <input
                className={field}
                maxLength={180}
                value={draft.page.title}
                onChange={(e) => edit({ title: e.target.value })}
              />
            </label>
            {draft.page.version > 0 && (
              <blockquote className="my-2 whitespace-pre-wrap text-ink-secondary">
                {pages.find((p) => p.page.id === draft.page.id)?.page.body}
              </blockquote>
            )}
            <label>
              {t("brain.claim")}
              <textarea
                className={field}
                rows={4}
                maxLength={4000}
                value={draft.page.body}
                onChange={(e) => edit({ body: e.target.value })}
              />
            </label>
            <h4 className="font-medium">{t("brain.evidence")}</h4>
            <p className="line-clamp-3 whitespace-pre-wrap break-words">{draft.evidence.quote}</p>
            {reference(draft.evidence)}
            <button
              className="ui-button ui-button-primary"
              disabled={saving || !draft.page.title.trim() || !draft.page.body.trim()}
              onClick={() => void approve()}
            >
              {t("brain.approve")}
            </button>
            <button className="ui-button ms-2" disabled={saving} onClick={() => setDraft(null)}>
              {t("common.cancel")}
            </button>
          </section>
        ) : (
          <section>
            <label className="my-3 block">
              {t("brain.search")}
              <input className={field} type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
            {!visible.length && <p>{t("brain.empty")}</p>}
            {visible.map((item) => (
              <article className="my-3 border-t border-hairline pt-3" key={item.page.id}>
                <h3 className="break-words font-semibold">{item.page.title}</h3>
                <p className="text-xs text-ink-secondary">
                  {t(`brain.${item.page.kind}`)} · v{item.page.version} ·{" "}
                  {new Date(item.page.approvedAt).toLocaleDateString()}
                </p>
                <p className="my-2 whitespace-pre-wrap break-words">{item.page.body}</p>
                {reference(item.evidence)}
                {zaloExcerpt && view.current && item.page.approvedAt > 0 && item.page.source.kind === "document" && item.page.source.threadId === threadId &&
                  <ZaloKnowledgeDraft key={item.page.id + ":" + item.page.version} item={item} excerpt={zaloExcerpt} viewSignal={view.current.signal} />}
                {pages.some((p) => p.page.id !== item.page.id && sharesSource(p.page.source, item.page.source)) && (
                  <details>
                    <summary>{t("brain.related")}</summary>
                    <ul>
                      {pages
                        .filter((p) => p.page.id !== item.page.id && sharesSource(p.page.source, item.page.source))
                        .map((p) => (
                          <li key={p.page.id}>
                            <button className="text-accent-text" onClick={() => setQuery(p.page.title)}>
                              {p.page.title}
                            </button>
                          </li>
                        ))}
                    </ul>
                  </details>
                )}
                <button className="ui-button ui-button-sm" onClick={() => setDraft(item)}>
                  {t("brain.review")}
                </button>
                <button className="ui-button ui-button-sm ms-2" onClick={() => void exportPage(item)}>
                  {t("brain.export")}
                </button>
                {item.page.owner === "local" && view.current && localSetupImport(state.config?.cloudHome === true) &&
                  <TwinReferenceGrant key={item.page.id + ":" + item.page.version} page={item.page} quote={item.evidence.quote} signal={view.current.signal} />}
                {forgetAction(item.page)}
              </article>
            ))}
          </section>
        ))}
      {!draft && (ready || error) && forgetAction(null)}
      </div>
    </div>
  );
}
