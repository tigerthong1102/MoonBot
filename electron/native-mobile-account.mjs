import { accountIssuer, inAppSignIn } from "./account-sign-in.mjs";
import { matchesPersonalTurn, submitPersonal } from "./account-openai.mjs";
import { accountTask, accountPlanner } from "./account-actions.mjs";
import { validDeviceGrant } from "./control-plane-client.mjs";
import { randomUUID } from "node:crypto";

const { zaloOrdersCommand, zaloSetupCommand, zaloReportCommand, zaloFinanceCommand, zaloExportTarget } = await import(import.meta.url.includes("/app.asar/")
  ? "../../ui/zalo/zalo-command.mjs" : "../shared/zalo-command.mjs");
export const MAX_MESSAGE_BYTES = 8192;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const invalid = () => {
  throw Error("invalid");
};

export function accountOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.origin === value && !/(^|\.)openmausbot\.com\.?$/i.test(url.hostname))
      return value;
  } catch {}
  return null;
}

// Credentials, the thread scope and idempotency keys never enter the renderer.
export function nativeAccount(origin, changed, http = fetch, openBrowser, trustedIssuer = accountIssuer, confirmHistoryErase, confirmPersonal, verification) {
  if (!accountOrigin(origin)) invalid();
  const lifetime = new AbortController();
  let token,
    owner,
    email,
    device,
    view,
    sending,
    busy = false;
  let stream,
    retry,
    failures = 0;
  const drafts = new Map();
  const direct = verification && trustedIssuer === accountIssuer
    ? inAppSignIn({http, ...verification, signal:lifetime.signal}) : undefined;
  function dispose() {
    lifetime.abort();
    direct?.clear();
    stream?.abort();
    clearTimeout(retry);
    drafts.clear();
    sending = view = token = owner = email = device = undefined;
  }
  const headers = () => ({
    "accept-language": "en",
    "content-type": "application/json",
    "x-startupbot-client": "companion",
    origin,
    ...(token ? { authorization: "Bearer " + token } : {}),
  });
  async function request(path, body, timeout = 15000, method = body ? "POST" : "GET") {
    const sentToken = token;
    const response = await http(origin + path, {
      method,
      redirect: "error",
      credentials: "omit",
      headers: path === "/api/account-usage" ? { ...headers(), "x-startupbot-usage":"models-v1" } : headers(),
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeout)]),
      body: body && JSON.stringify(body),
    });
    lifetime.signal.throwIfAborted();
    if (!response.ok) {
      if (path === "/mobile/device/poll" && (response.status === 401 || response.status === 410)) {
        email = device = undefined;
        throw Error("deviceExpired");
      }
      if (path === "/mobile/device/start" && [401, 404].includes(response.status))
        throw Error("unavailable");
      const failure = await response.json().catch(() => null);
      const detail = failure?.error?.code ?? failure?.error;
      if (path === "/mobile/code" && response.status === 403 && ["browser_required", "not_invited"].includes(detail))
        throw Error("browserRequired");
      if (response.status === 401 && sentToken && sentToken === token) {
        dispose();
        throw Error("expired");
      }
      // Older gateways localize native errors in the error field. Never echo
      // response bodies, which can contain provider diagnostics.
      if (
        response.status === 429 &&
        [
          "managed_budget_exhausted",
          "The shared AI budget has reached its limit.",
          "This request would exceed the shared AI budget.",
        ].includes(detail)
      )
        throw Error("budget");
      if (response.status === 429 && ["account_rate_limit", "Too many requests. Try again later."].includes(detail))
        throw Error("limit");
      if (path.startsWith("/api/reminders/") && response.status === 409) {
        if (detail === "reminders_full" || detail === "This account already has 24 daily reminders. Remove one to add another.") throw Error("reminders_full");
        throw Error("reminders_changed");
      }
      if (detail === "history_full" || detail === "Delete a conversation to make room.") throw Error("historyFull");
      if (detail === "thread_full" || detail === "Start a new conversation to continue.") throw Error("full");
      throw Error(
        { 401: "code", 402: "balance", 403: "denied", 404: "removed", 409: "conflict", 429: "quota" }[
          response.status
        ] ?? "unavailable",
      );
    }
    const data = await response.json();
    lifetime.signal.throwIfAborted();
    return data;
  }

  // The native event stream only invalidates snapshots. Never interpret its
  // content as a message, permission or an instruction to send a new turn.
  async function listen() {
    if (!token || lifetime.signal.aborted || stream) return;
    const active = (stream = new AbortController());
    // The account gateway sends a heartbeat every 15 seconds, even when no chats change.
    const idle = setTimeout(() => active.abort(), 60_000);
    idle.unref?.();
    let recovery;
    function scheduleRefresh(delay) {
      recovery = setTimeout(() => {
        if (active.signal.aborted) return;
        changed("refresh");
        scheduleRefresh(Math.min(delay * 2, 20_000));
      }, delay);
      recovery.unref?.();
    }
    try {
      const response = await http(origin + "/api/events", {
        redirect: "error",
        credentials: "omit",
        headers: headers(),
        signal: active.signal,
      });
      if (!response.ok || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
        await response.body?.cancel();
        if (response.status === 401) {
          dispose();
          changed("expired");
        }
        return;
      }
      // A proxy may deliver the headers but hold the first event indefinitely.
      scheduleRefresh(4_000);
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done || active.signal.aborted) return;
        if (value) idle.refresh();
        buffer += value;
        if (buffer.length > 65536) return;
        const frames = buffer.split("\n\n");
        buffer = frames.pop();
        // Only "hello" means the server has a new snapshot. Token deltas
        // must not cause a full transcript fetch for each partial answer.
        if (frames.some((frame) => frame.startsWith("data:") && JSON.parse(frame.slice(5)).kind === "hello")) {
          clearTimeout(recovery);
          failures = 0;
          changed("refresh");
        }
      }
    } catch {
    } finally {
      clearTimeout(idle);
      clearTimeout(recovery);
      if (stream === active && !lifetime.signal.aborted) {
        active.abort();
        stream = undefined;
        if (++failures <= 5) retry = setTimeout(listen, 1000 * 2 ** failures + Math.random() * 500);
        else changed("offline");
      }
    }
  }
  function bindOwner(account) {
    if (typeof account !== "string" || !account || (owner && account !== owner)) invalid();
    owner = account;
  }
  async function snapshot(threadId, before) {
    if (before && (!view || view.threadId !== threadId || !view.binding.cursors.has(before))) invalid();
    const roster = before ? view : await request("/api/bots?messages=1");
    const ids=Array.isArray(roster.zaloThreads)?roster.zaloThreads.filter(id=>uuid.test(id)):[];
    const shop = roster.zaloShop===true ? {zaloShop:true,zaloThreads:ids,...(ids.length?{zaloThread:ids[0]}:{})} : ids.length ? {zaloThreads:ids} : {};
    const threads = before
      ? view.threads
      : roster.bots.flatMap((bot) =>
          bot.tasks.map((t) => ({
            id: t.threadId,
            bot: bot.id,
            botName: bot.name,
            chief: bot.chiefOfStaff === true,
            selected: t.threadId === bot.threadId,
            personal: t.provider === "openai-direct" && t.payer === "personal" && t.modelSelection?.instanceId === "openai-personal",
            phoneOnly: t.provider === "openai-direct" && (t.modelSelection?.instanceId !== "openai-personal" || t.payer !== "personal"),
            title: t.title || bot.name,
            busy: t.busy === true,
            turnId: t.mobileTurnId,
            pinned: t.pinned === true,
            archived: t.archivedAt != null,
            model: t.modelSelection?.model || "",
            provider: t.provider, instance: t.modelSelection?.instanceId, payer: t.payer,
          })),
        );
    if (!threadId && !threads.length) {
      view = undefined;
      drafts.clear();
      return {empty:true};
    }
    const current = threadId ? threads.find(t => t.id === threadId)
      : threads.find(t => t.id === view?.threadId && t.selected)
        ?? threads.find(t => t.selected && t.chief) ?? threads.find(t => t.selected);
    if (!current || !uuid.test(current.bot) || !uuid.test(current.id)) {
      view = undefined;
      throw Error("removed");
    }
    const result = await request(
      "/api/threads/" + current.id + "/messages?limit=50" + (before ? "&before=" + encodeURIComponent(before) : ""),
    );
    const { account, threadInstance, historyGeneration, messages } = result;
    if (!uuid.test(threadInstance) || !Number.isSafeInteger(historyGeneration) || historyGeneration < 0) invalid();
    bindOwner(account);
    const scope = { account, threadInstance, historyGeneration, threadId: current.id };
    const key = JSON.stringify([scope,current.personal]);
    if (before && view?.key !== key) throw Error("removed");
    if (!before) {
      const active = new Set(threads.map(row => row.id));
      for (const [savedKey, saved] of drafts) {
        const prior = saved.scope;
        if (prior.historyGeneration !== historyGeneration || !active.has(prior.threadId) ||
            (prior.threadId === current.id && prior.threadInstance !== threadInstance)) {
          drafts.delete(savedKey);
        }
      }
    }
    if (!drafts.has(key)) drafts.set(key, { id: randomUUID(), cursors: new Set(), scope });
    const binding = drafts.get(key);
    let delivered = false;
    if (
      binding.pending &&
      messages.some((m) => current.personal ? matchesPersonalTurn(m,binding.pending)
        : m.role === "user" && m.id === binding.pending.sendId && m.text === binding.pending.text)
    ) {
      binding.pending = undefined;
      delivered = true;
    }
    const cursor = result.hasMore ? messages[0]?.id : undefined;
    if (cursor) binding.cursors.add(cursor);
    failures = 0;
    const stop = current.busy && uuid.test(current.turnId) ? {id:current.turnId,handle:randomUUID()} : undefined;
    view = { ...shop,key, scope, threadId: current.id, bot: current.bot, binding, threads, phoneOnly: current.phoneOnly, stop };
    return {
      ...shop,
      id: current.id,
      delivered,
      phoneOnly: current.phoneOnly,
      threads: threads.map(row => ({...row,turnId:row.id === current.id ? stop?.handle : undefined})),
      viewId: binding.id,
      validViews: Array.from(drafts.values(), saved => saved.id),
      before: cursor,
      messages: messages.map(m => ({
        id: m.id, role: m.role, text: m.kind === "text" ? m.text : null,
        ...(m.role === "bot" && {name: m.from?.name || (current.chief ? current.botName : undefined)}),
      })),
    };
  }
  async function run(op, args = {}) {
    if (lifetime.signal.aborted) return { error: "expired" };
    const interrupt = op === "task" && args?.action === "stop";
    if (op === "browserAvailable" && !token) {
      try {
        const { issuer } = await request("/mobile/device/issuer", { client: "companion" }, 5000);
        return { available: !!accountOrigin(issuer) && issuer === trustedIssuer };
      } catch (error) {
        return { available: !["code", "removed"].includes(error.message) };
      }
    }
    const independent = op === "transcript" || op === "planner" || (op === "task" && args?.action === "models") ||
      (sending !== undefined && (op === "progress" || interrupt));
    if (busy && !independent) return { error: "busy" };
    if (!independent) busy = true;
    try {
      if (direct && !token && ["device", "browser", "code"].includes(op)) invalid();
      if (op === "security" && token) {
        const { issuer } = await request("/mobile/device/issuer", { client: "companion" });
        if (!accountOrigin(issuer) || issuer !== trustedIssuer) invalid();
        await openBrowser(issuer + "/account");
      } else if (op === "browser" && device && !token) {
        await openBrowser(device.issuer + "/account#code=" + device.code);
      } else if (direct && op === "cancelLogin" && !token) {
        direct.clear();
        email = device = undefined;
      } else if (direct && op === "beginLogin" && !token) {
        email = device = undefined;
        return await direct.start(args.email,args.method,async address => {
          if (typeof address !== "string" || address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) invalid();
          const grant = await request("/mobile/device/start",{client:"companion",email:address});
          if (!validDeviceGrant(grant) || grant.issuer !== accountIssuer) invalid();
          return grant;
        });
      } else if ((op === "code" || op === "device") && !token) {
        if (
          typeof args.email !== "string" ||
          args.email.length > 254 ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(args.email)
        )
          invalid();
        email = device = undefined;
        if (op === "device") {
          const challenge = await request("/mobile/device/start", { client: "companion", email: args.email });
          if (!validDeviceGrant(challenge) || !accountOrigin(challenge.issuer) || challenge.issuer !== trustedIssuer) invalid();
          email = args.email;
          device = challenge;
          return { code: challenge.code };
        }
        await request("/mobile/code", { client: "companion", email: args.email });
        email = args.email;
      } else if (op === "login" && (direct || email) && !token) {
        if (direct) {
          if (args.save !== true) invalid();
          const result = await direct.confirm(args);
          if (!result) return {step:"factor"};
          email = result.email;
          device = result;
          if (device.recheckAfter !== undefined) {
            const remaining = device.recheckAfter - performance.now();
            if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
            lifetime.signal.throwIfAborted();
          }
        }
        if (args.save !== true || (!device && (typeof args.otp !== "string" || !/^[^\s]{6,128}$/.test(args.otp)))) invalid();
        const answer = await request(device ? "/mobile/device/poll" : "/mobile/login", {
          client: "companion",
          email,
          ...(device ? { code: device.code, secret: device.secret } : { otp: args.otp }),
          desktopDrafts: "deny",
        });
        if (device && answer.pending === true) {
          if (!direct) return { error: "devicePending" };
          if (device.approved) return {step:"pending"};
          if (device.recheckAfter === undefined) {
            device.recheckAfter = performance.now() + 600;
            return {step:"pending"};
          }
          device.recheckAfter = undefined;
          device.poll = false;
          device.factor = false;
          return {step:"reenter"};
        }
        if (
          answer.environment?.environmentId !== "startupbot-mobile:" + origin ||
          !/^sb_mobile_(?:(?:owned|review)1_)?[\w-]{43}$/.test(answer.token)
        )
          invalid();
        direct?.clear();
        token = answer.token;
        email = device = undefined;
        void listen();
      } else if (!token) invalid();
      else if (op === "zaloShop") {
        if (!view?.zaloShop || args.viewId!==view.binding.id || args.threadId!==view.threadId) invalid();
        await openBrowser(origin+"/mobile#zalo");
        return {ok:true};
      } else if (op === "resumeTranscript") {
        if (typeof args.thread !== "string" || !uuid.test(args.thread)) invalid();
        await openBrowser("https://app.startupbot.ai/#conversation=" + args.thread.toLowerCase());
        return {ok:true};
      } else if (op === "transcript") {
        const url = new URL("/api/account-history", origin);
        for (const [key,value] of Object.entries(args)) {
          if (typeof value!=="string" || value.length>64) invalid();
          if (key==="thread" ? !uuid.test(value) :
              key==="before" ? !args.thread || !uuid.test(value.replace(/-answer$/, "")) :
              key==="photo" ? Object.keys(args).length!==1 || !value.endsWith(".jpg") || !uuid.test(value.slice(0,-4)) : true) invalid();
          url.searchParams.set(key,value);
        }
        return await request(url.pathname+url.search);
      } else if (op === "progress") {
        const turn = sending;
        if (!turn || args.viewId !== view.binding.id || args.threadId !== view.threadId) invalid();
        const {bots} = await request("/api/bots?messages=1",undefined,5000);
        if (turn !== sending) return {};
        const row = bots.find(bot => bot.id === view.bot)?.tasks.find(task => task.threadId === view.threadId);
        if (row?.busy !== true || row.mobileTurnId !== turn.id) return {};
        view.stop = turn;
        return {turnId:turn.handle};
      } else if (op === "planner") {
        if (!owner) bindOwner((await request("/api/mobile-history")).account);
        return await accountPlanner(request,owner,args);
      } else if (op === "task") {
        const result = await accountTask(request,view,args);
        if (args.action === "remove") {
          drafts.delete(view.key);
          view = undefined;
        }
        return result;
      } else if (op === "eraseHistory") {
        if (!view || view.binding.id !== args.viewId || view.threadId !== args.threadId || !confirmHistoryErase) invalid();
        if (view.threads.some(row => row.busy) || [...drafts.values()].some(row => row.pending)) throw Error("conflict");
        const {account,historyGeneration} = view.scope;
        const current = await request("/api/mobile-history");
        if (current.account !== account || current.historyGeneration !== historyGeneration) throw Error("conflict");
        if (await confirmHistoryErase() !== true) return {cancelled:true};
        lifetime.signal.throwIfAborted();
        try {
          const result = await request("/api/mobile-history/erase", {account,historyGeneration,confirm:"erase-standalone-history"});
          if (!Number.isSafeInteger(result.historyGeneration) || result.historyGeneration <= historyGeneration) invalid();
        } catch (error) {
          if (lifetime.signal.aborted || ["denied","conflict","limit","quota"].includes(error.message)) throw error;
          drafts.clear();
          view = undefined;
          return {unconfirmed:true};
        }
        drafts.clear();
        view = undefined;
        return {erased:true};
      } else if (op === "usage") {
        if (args.viewId !== undefined && args.viewId !== view?.binding.id) invalid();
        if (!owner) bindOwner((await request("/api/mobile-history")).account);
        const data = await request("/api/account-usage");
        if (data.account !== owner || data.unit !== "microUSD" || !data.byokTodayUTC) invalid();
        const {available,expires,byokPendingBeforeTodayUTC,commercial:plan} = data;
        const {settled,pending} = data.byokTodayUTC;
        const metrics = ({cost,input,output,tokens}) => ({cost,input,output,tokens});
        return {
          available,expires,byokPendingBeforeTodayUTC,byokTodayUTC:{settled,pending},
          commercial: plan && {name:plan.name,active:plan.active,spendable:plan.spendable,remaining:plan.remaining,used:plan.used,pending:plan.pending},
          openaiPending:data.openaiPending?.map(({model,reserved,input,output,tokens}) =>
            ({model,reserved,input,output,tokens})),
          breakdown:data.breakdown?.map(row => ({source:row.source,...metrics(row),
            models:row.models.map(item => ({model:item.model,...metrics(item)}))})),
        };
      } else if (op === "read") {
        if (!stream) {
          clearTimeout(retry);
          failures = 0;
          void listen();
        }
        return await snapshot(args.threadId, args.before);
      } else if (op === "create") {
        if (!view || args.viewId !== view.binding.id) invalid();
        const result = await request("/api/bots/" + view.bot + "/tasks", {});
        if (!uuid.test(result.bot?.threadId)) invalid();
        return { id: result.bot.threadId };
      } else if (op === "send") {
        if (
          !view ||
          view.phoneOnly ||
          args.viewId !== view.binding.id ||
          args.threadId !== view.threadId ||
          args.consent !== true ||
          typeof args.text !== "string" ||
          !args.text.trim()
        )
          invalid();
        // Match the gateway before assigning an idempotency key to a send.
        if (Buffer.byteLength(args.text, "utf8") > MAX_MESSAGE_BYTES) return { error: "tooLong" };
        const binding = view.binding;
        const thread = view.threads.find(item => item.id === view.threadId);
        if (args.model !== undefined && args.model !== thread?.model) invalid();
        if (binding.pending && binding.pending.model !== args.model) throw Error("uncertain");
        if (binding.pending && binding.pending.text !== args.text) throw Error("uncertain");
        const finance=view.zaloShop && !binding.pending && zaloFinanceCommand(args.text);
        if (finance) {
          await openBrowser(origin+"/mobile#zalo-books-"+finance.period+(finance.format?"-export-"+zaloExportTarget(args.text,finance.format):""));
          return {ok:true};
        }
        const report=view.zaloShop && !binding.pending && zaloReportCommand(args.text);
        if (view.zaloShop && !binding.pending && (report || zaloSetupCommand(args.text) || zaloOrdersCommand(args.text))) {
          await openBrowser(origin+"/mobile#zalo"+(report?"-export-"+zaloExportTarget(args.text,report):""));
          return {ok:true};
        }
        if (view.zaloThreads?.includes(view.threadId)) throw Error("conflict");
        const reconciling = binding.pending?.dispatched === true;
        binding.pending ??= { sendId: randomUUID(), text: args.text, ...(args.model ? {model:args.model} : {}) };
        sending = {id:binding.pending.sendId,handle:randomUUID()};
        view.stop = undefined;
        try {
          if (thread?.personal) {
            const scopeKey = view.key;
            const sent = await submitPersonal(request,view,binding.pending,confirmPersonal,
              () => !lifetime.signal.aborted && view?.key === scopeKey);
            if (!sent) {
              if (reconciling) throw Error("uncertain");
              binding.pending = undefined;
              return { cancelled:true };
            }
          } else {
            await request("/api/bots/" + view.bot + "/scoped-messages", { ...view.scope, ...binding.pending }, 90000);
          }
          binding.pending = undefined;
        } catch (error) {
          if (reconciling && !lifetime.signal.aborted) throw Error("uncertain");
          if (thread?.personal && !binding.pending?.dispatched) {
            binding.pending = undefined;
            throw error;
          }
          if (
            [
              "balance",
              "budget",
              "limit",
              "quota",
              "historyFull",
              "full",
              "denied",
              "removed",
              "conflict",
            ].includes(error.message)
          )
            binding.pending = undefined;
          else if (!lifetime.signal.aborted) throw Error("uncertain");
          throw error;
        } finally {
          if (view?.stop === sending && view) view.stop = undefined;
          sending = undefined;
        }
      } else if (op === "logout") {
        await request("/api/auth/logout", {});
        dispose();
      } else invalid();
      return { ok: true };
    } catch (err) {
      if (err.message === "deviceExpired") direct?.clear();
      const safe = [
        "verification", "credentials", "signInLimited",
        "reminders_changed",
        "reminders_full",
        "deviceExpired",
        "expired",
        "balance",
        "budget",
        "quota",
        "historyFull",
        "full",
        "code",
        "browserRequired",
        "limit",
        "denied",
        "conflict",
        "uncertain",
        "phoneOnly",
        "invalid",
        "removed",
      ];
      const error = lifetime.signal.aborted ? "expired" : safe.includes(err.message) ? err.message : "unavailable";
      if (op === "login" && direct && device?.poll && error === "unavailable") return {step:"pending"};
      return { error };
    } finally {
      if (!independent) busy = false;
    }
  }
  return { run, dispose, inApp: Boolean(direct) };
}
