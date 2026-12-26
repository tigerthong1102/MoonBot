// Modified for StartupBot.
import { rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { fromMarkdown } from "mdast-util-from-markdown";

import { WIDGET_SAMPLES } from "../../shared/widget-samples.ts";
import { createAgentCard, prepareWidgetPress } from "../chat-widgets.ts";
import { DATA_DIR } from "../config.ts";
import type { ModelSelection } from "../contracts.ts";
import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { Store } from "../store.ts";
import { dispatchRoutes } from "./table.ts";
import { createThreadRoutes, type ThreadRouteDeps } from "./threads.ts";

const sonnet: ModelSelection = { instanceId: "claude", model: "claude-sonnet-5" };
const servers: Server[] = [];

beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function serve(store: Store): Promise<string> {
  const deps = {
    store,
    userName: () => "Minh",
    viewerFor: () => ({}),
    visibleTo: () => ({ bot: () => true, group: () => true }),
    workspaceAccess: () => null,
    desktopMutationToken: () => undefined,
    companionMutationToken: () => undefined,
    cliOwnerToken: () => undefined,
  } as unknown as ThreadRouteDeps;
  const routes = [createThreadRoutes(deps)];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      const auth = { kind: "loopback", scopes: ["admin"] } as RequestAuth;
      const handled = await dispatchRoutes(routes, { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody });
      if (!handled) json(res, 404, { from: "inline routes" });
    } catch (error) {
      json(res, 500, { error: String(error) });
    }
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("GET /api/threads/:id/export", () => {
  it.each(["```js\nconst answer = 42;", "~~~js\nconst answer = 42;"])("keeps a follow-up outside an unfinished code block: %s", async (text) => {
    const store = new Store(() => sonnet);
    const bot = store.createBot({ name: "Coder" }, { seedMessages: false });
    store.appendMessage(bot.threadId, { role: "bot", kind: "text", text });
    store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "Please use Python instead." });
    const base = await serve(store);

    const response = await fetch(`${base}/api/threads/${bot.threadId}/export`);
    expect(response.status).toBe(200);
    const nodes = fromMarkdown(await response.text()).children;
    expect(nodes.filter((node) => node.type === "code").map((node) => node.value)).toEqual(["const answer = 42;"]);
    expect(nodes.some((node) => node.type === "paragraph" && node.children.some((child) => child.type === "text" && child.value === "Please use Python instead."))).toBe(true);
    const json = await (await fetch(`${base}/api/threads/${bot.threadId}/export?format=json`)).json() as { messages: Array<{ text: string }> };
    expect(json.messages.map((message) => message.text)).toEqual([text, "Please use Python instead."]);
  });

  it("exports a widget as its text fallback, between the lines around it", async () => {
    const store = new Store(() => sonnet);
    const bot = store.createBot({ name: "Scout" }, { seedMessages: false });
    store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "What is open?" });
    const shown = createAgentCard({ store, bot, threadId: bot.threadId, input: { tool: "show_widget", widget: WIDGET_SAMPLES.pullRequests } });
    if (!shown.ok) throw new Error(shown.error);
    const press = prepareWidgetPress(store, bot.threadId, { messageId: shown.messageId, ref: "confirm" }, undefined);
    if (!press.ok) throw new Error(press.error);
    store.appendMessage(bot.threadId, { role: "user", kind: "text", text: press.text, replyToId: press.messageId });
    press.settle();
    const base = await serve(store);

    const markdown = await fetch(`${base}/api/threads/${bot.threadId}/export`);
    expect(markdown.status).toBe(200);
    expect(markdown.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect((await markdown.text()).split("\n").slice(2)).toEqual([
      "**Minh:**", "", "What is open?", "",
      "**Scout:**", "",
      "**Pull requests** · mausbot-mobile · 3 open",
      "- iOS: mid-turn steer · #750 · 4 files · passed 2h ago · Ready",
      "- Android: thread pin parity · #739 · 2 files · passed 5h ago · Ready",
      "- iOS: file links, send, attach · #719 · 9 files · 1 test failing · Failing",
      "[Merge the two ready] [Fix #719 first]",
      "",
      "**Minh:**", "", "Merge the two ready", "",
    ]);

    const exported = await (await fetch(`${base}/api/threads/${bot.threadId}/export?format=json`)).json() as { messages: Array<Record<string, any>> };
    expect(exported.messages.map((message) => message.kind)).toEqual(["text", "widget", "text"]);
    expect(exported.messages[1]).toMatchObject({ id: shown.messageId, widget: { v: 1, root: { type: "ListView", title: "Pull requests" }, settled: { ref: "confirm", label: "Merge the two ready", tone: "confirm" } } });
    expect(exported.messages[2]).toMatchObject({ replyToId: shown.messageId });
  });
});

describe("portable published page receipts", () => {
  it.each(["json", "markdown"])("exports only verified public addresses in %s", async (format) => {
    const store = new Store(() => sonnet);
    const bot = store.createBot({ name: "Writer" }, { seedMessages: false });
    const pageId = "abcdefghijklmnopqrst";
    const url = `https://${pageId}.mausbot.page`;
    const secret = "/api/published-pages/private-test/?omb_page_code=never-export";
    const page = { state: "live", title: "Bản tin", pageId, url, message: secret };
    for (const card of [
      page, { ...page, visibility: "public", uncertain: false, url: url + "/" },
      { ...page, visibility: "owner" }, { ...page, visibility: "unknown" }, { ...page, visibility: null },
      { ...page, uncertain: true }, { ...page, uncertain: "false" }, { ...page, state: "unpublished" },
      { ...page, pageId: pageId + "x" }, { ...page, url: url + "?q=never-export" },
      { ...page, visibility: "owner", title: "[label](//example.invalid/test)\n<img src=x>" },
      { ...page, visibility: "owner", title: "``` www.invalid.com and qa@example.invalid ``" },
      { ...page, state: "future", title: secret }, "unknown", null,
    ]) {
      store.appendMessage(bot.threadId, { role: "bot", kind: "text", text: secret, publishedPage: card as never });
    }
    const appId = "zzzzzzzzzzzzzzzzzzzz";
    const appUrl = `https://${appId}.mausbot.page/`;
    const appReceipt = { ...page, pageId: appId, url: appUrl, visibility: "public" };
    store.appendMessage(bot.threadId, { role: "bot", kind: "app", text: secret, publishedPage: appReceipt as never });
    store.appendMessage(bot.threadId, { role: "user", kind: "app", text: secret, publishedPage: appReceipt as never });
    store.appendMessage(bot.threadId, { role: "bot", kind: "app", text: secret, publishedPage: { ...appReceipt, visibility: "owner" } as never });
    store.appendMessage(bot.threadId, { role: "bot", kind: "activity", text: secret, publishedPage: appReceipt as never });
    store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "Ordinary question" });
    const base = await serve(store);
    const response = await fetch(`${base}/api/threads/${bot.threadId}/export?format=${format}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-startupbot-transcript")).toBe("published-page-v1");
    expect(response.headers.get("cache-control")).toContain("no-store");
    const result = await response.text();
    expect(result).toContain("Ordinary question");
    expect(result).toContain("Bản tin");
    expect(result).not.toMatch(/never-export|private-test|omb_page_code|publishedPage/);
    expect(result.split(url + "/")).toHaveLength(3);
    expect(result.split(pageId)).toHaveLength(3);
    expect(result.split(appUrl)).toHaveLength(2);
    if (format === "markdown") {
      const html = renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm], children: result }));
      expect(html).not.toMatch(/<img|mailto:|href="[^"]*invalid/);
      expect(Array.from(html.matchAll(/href="([^"]+)"/g), (item) => item[1])).toEqual([url + "/", url + "/", appUrl]);
      const ast = JSON.stringify(fromMarkdown(result));
      expect(ast).not.toMatch(/"type":"(?:link|image|html|definition)"/);
    }
    expect(store.activePath(bot.threadId)[0]?.text).toBe(secret);
  });
});
