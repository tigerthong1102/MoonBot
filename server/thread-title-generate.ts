// Modified for StartupBot.
import type { AppConfig } from "./config.ts";
import type { BotRecord } from "./store.ts";
import type { ProviderInstance, TextGenerationOptions } from "./contracts.ts";
import { backgroundTextSlots, type JobSlots } from "./job-slots.ts";
import { titleFromLlm } from "./store.ts";
import { threadTitlePrompt, type ThreadTitleSource } from "./thread-title.ts";

export function llmThreadTitlesEnabled(cfg: Pick<AppConfig, "features">): boolean {
  return cfg.features?.llmThreadTitles === true;
}

export const THREAD_TITLE_TIMEOUT_MS = 30_000;

/** The slot is held until the provider settles, even if the caller has already timed out. */
export async function generateThreadTitle(
  provider: { generateText?: (prompt: string, options?: TextGenerationOptions) => Promise<string> },
  text: string,
  source: ThreadTitleSource = "first-message",
  slots: JobSlots = backgroundTextSlots,
  mayStart: () => boolean = () => true,
): Promise<string | null> {
  const prompt = threadTitlePrompt(text, source);
  const timeoutMs = source === "call" ? 10_000 : THREAD_TITLE_TIMEOUT_MS;
  const expiry = new AbortController();
  const warn = (reason: string) => { if (source !== "call") console.warn(`title generation: ${reason}`); };
  return new Promise<string | null>((answer) => {
    const timer = setTimeout(() => {
      warn(`timeout budgetMs=${timeoutMs}`);
      expiry.abort();
      answer(null);
    }, timeoutMs);
    void slots.run(async () => {
      expiry.signal.throwIfAborted();
      if (!mayStart()) { answer(null); return; }
      const reply = await provider.generateText!(prompt, source === "call" ? { signal: expiry.signal }
        : { signal: expiry.signal, timeoutMs, maxOutputTokens: 512, finalTextOnly: true });
      if (expiry.signal.aborted) return;
      const title = titleFromLlm(reply);
      if (title === null) warn("rejected-output");
      answer(source === "follow-up" && title?.toUpperCase() === "KEEP" ? null : title);
    }, { interactive: true, signal: expiry.signal }).catch((error: unknown) => {
      if (!expiry.signal.aborted) warn(`provider-error ${error instanceof Error ? error.name : "error"}`);
      answer(null);
    }).finally(() => clearTimeout(timer));
  });
}

export function createThreadTitleGate(deps: {
  instanceFor(bot: Pick<BotRecord, "id" | "modelSelection">): ProviderInstance | null | undefined;
  hostedRefusal(bot: Pick<BotRecord, "id" | "modelSelection">): string | null;
  modelRefusal(instance: ProviderInstance): string | null | undefined;
  assertBudget(bot: Pick<BotRecord, "id" | "modelSelection">): void;
}) {
  return (bot: Pick<BotRecord, "id" | "modelSelection">): { ok: true; instance: ProviderInstance } | { ok: false; refusal: string } => {
    const hosted = deps.hostedRefusal(bot);
    if (hosted) return { ok: false, refusal: hosted };
    const instance = deps.instanceFor(bot);
    if (!instance?.generateText) return { ok: false, refusal: "this bot's model can't generate a title — rename the thread instead" };
    const refusal = deps.modelRefusal(instance);
    if (refusal) return { ok: false, refusal };
    try { deps.assertBudget(bot); }
    catch (error) { return { ok: false, refusal: error instanceof Error ? error.message : String(error) }; }
    return { ok: true, instance };
  };
}
