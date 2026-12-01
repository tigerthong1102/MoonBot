import { z } from "zod";
import type { VerifiedTextTransport } from "../contracts.ts";

const answer = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().max(64_000), tool_calls: z.unknown().optional(), function_call: z.unknown().optional() }) })).length(1),
  usage: z.object({ prompt_tokens: z.number().int().nonnegative(), completion_tokens: z.number().int().nonnegative() }).optional(),
});

export function prepareVerifiedOpenAITransport(input: { url: string; key: string; model: string }): VerifiedTextTransport | null {
  let url: URL;
  try { url = new URL(input.url); } catch { return null; }
  const local = url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
  const direct = url.protocol === "https:" && url.hostname === "api.openai.com" && !url.port;
  if ((!local && !direct) || url.username || url.password || url.search || url.hash || url.pathname.replace(/\/$/, "") !== "/v1" ||
      !input.key || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(input.model)) return null;
  const endpoint = new URL("/v1/chat/completions", url).href;
  const destination = url.origin + "/", key = input.key, model = input.model;
  let used = false;
  return {
    destination,
    async generateText(prompt, options) {
      if (used) throw new Error("Verified transport already used");
      used = true;
      if (options.model && options.model !== model) throw new Error("Verified model changed");
      const timeout = AbortSignal.timeout(Math.min(options.timeoutMs ?? 65_000, 65_000));
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      signal.throwIfAborted();
      options.beforeRequest();
      signal.throwIfAborted();
      const response = await fetch(endpoint, {
        method: "POST", redirect: "error", signal,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], stream: false }),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error("Verified provider request failed");
      }
      let recorded = false;
      try {
        const reader = response.body.getReader();
        let size = 0;
        const chunks: Uint8Array[] = [];
        try {
          while (true) {
            const part = await reader.read();
            if (part.done) break;
            size += part.value.length;
            if (size > 100_000) throw new Error("Verified provider response too large");
            chunks.push(part.value);
          }
        } finally { await reader.cancel().catch(() => {}); }
        signal.throwIfAborted();
        let value: unknown;
        try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
        catch { throw new Error("Invalid verified provider response"); }
        const parsed = answer.safeParse(value);
        const usage = parsed.success ? parsed.data.usage : undefined;
        recorded = true;
        options.onUsage?.({ model, ...(usage && { input: usage.prompt_tokens, output: usage.completion_tokens }) });
        if (!parsed.success || parsed.data.choices[0]!.message.tool_calls || parsed.data.choices[0]!.message.function_call) {
          throw new Error("Invalid verified provider response");
        }
        return parsed.data.choices[0]!.message.content;
      } finally {
        if (!recorded) options.onUsage?.({ model });
      }
    },
  };
}
