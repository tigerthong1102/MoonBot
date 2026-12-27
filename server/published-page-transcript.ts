// Modified for StartupBot.
import { PAGE_ID } from "../shared/published-page.ts";
import type { Message } from "./store.ts";

/** A stored text fallback or an unrecognized receipt can contain a private URL or a one-time grant. */
export function pageTranscriptTitle(value: unknown): string {
  if (typeof value !== "string" || /:\/\/|\/api\/(?:published-pages|owner-page-files)\/|omb_page_code=/iu.test(value)) return "";
  return Array.from(value.trim().slice(0, 512)).slice(0, 256).join("");
}

export function exportTranscriptMessage(message: Message, format: "json" | "markdown"): Message {
  if (!Object.hasOwn(message, "publishedPage")) return message;
  const { id, at, role, publishedPage: page } = message;
  const plain = pageTranscriptTitle(page?.title);
  // GFM autolinks www and email even after Markdown escapes are resolved.
  let title = plain;
  if (format === "markdown" && plain) {
    const fence = "`".repeat(1 + Math.max(0, ...(plain.match(/`+/g) ?? []).map((run) => run.length)));
    title = [fence, plain.replace(/[\r\n\t]+/g, " "), fence].join(" ");
  }
  // Raw fallback text and extra receipt fields may contain private grants.
  const safe: Message = { id, at, role, kind: "text", text: title };
  if (role !== "bot" || (message.kind !== "text" && message.kind !== "app") || page?.state !== "live" ||
      (Object.hasOwn(page, "visibility") && page.visibility !== "public") ||
      (Object.hasOwn(page, "uncertain") && page.uncertain !== false) ||
      typeof page.pageId !== "string" || !PAGE_ID.test(page.pageId)) return safe;
  const origin = `https://${page.pageId}.mausbot.page`;
  if (page.url !== origin && page.url !== origin + "/") return safe;
  return { ...safe, text: [title, origin + "/"].filter(Boolean).join("\n") };
}
