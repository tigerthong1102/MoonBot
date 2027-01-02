import { normalizeAccountEmail } from "./control-plane-client.mjs";

const BILLING_ORIGIN = "https://billing.startupbot.ai";
const TIERS = ["starter", "plus", "pro", "super", "max", "ultra"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isModel = value => typeof value === "string" && value.length <= 256 && /^~?[\w-][\w.-]*\/[\w-][\w.+~-]*(?::[\w-]+)?$/.test(value);
const MAX_BODY_BYTES = 65_536;
const inactivePlan = Object.freeze({ ready: false });

function purchaseTargets(status) {
  if (status.settling || status.reconciling || status.receiptReview)
    return status.resumePlan && !status.receiptReview ? [status.resumePlan] : [];
  const permitted = tiers => status.allowedTiers === undefined
    ? tiers : tiers.filter(id => status.allowedTiers.includes(id));
  if (status.resumePlan) return permitted([status.resumePlan]);
  if (status === inactivePlan) return TIERS;
  if (status.canPrepare === false) {
    if (status.autoRenew === true) return [...permitted(TIERS), "credits"];
    if (status.autoRenew === false) return ["credits"];
  } else if (status.autoRenew === false && ["plus", "pro"].includes(status.plan)) {
    return permitted(TIERS.slice(TIERS.indexOf(status.plan) + 1));
  }
  return [];
}

function boundedText(value, max) {
  return typeof value === "string" && value.length <= max ? value : null;
}

function historyRows(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("Invalid paid chat history.");
  return value.map((row) => {
    if (!row || typeof row !== "object") throw new Error("Invalid paid chat history.");
    const question = boundedText(row.question, 1000), answer = boundedText(row.answer, 100_000);
    if (question === null || answer === null) throw new Error("Invalid paid chat history.");
    return { question, answer };
  });
}

// Only accept the renderer's bounded JPEG bytes. Never resolve a filename or URI.
function validPhoto(uri) {
  const prefix = "data:image/jpeg;base64,";
  if (typeof uri !== "string" || uri.length > 850_000 || !uri.startsWith(prefix + "/9j/")) return false;
  const encoded = uri.slice(prefix.length);
  const data = Buffer.from(encoded, "base64");
  if (data.toString("base64") !== encoded || data.at(-2) !== 0xff || data.at(-1) !== 0xd9) return false;
  for (let at = 2; at + 9 < data.length;) {
    if (data[at++] !== 0xff) return false;
    const marker = data[at++];
    const length = data.readUInt16BE(at);
    if (length < 2 || at + length > data.length || marker === 0xda) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      const h = data.readUInt16BE(at + 3), w = data.readUInt16BE(at + 5);
      return length >= 11 && h > 0 && h <= 1600 && w > 0 && w <= 1600;
    }
    at += length;
  }
  return false;
}

function mediaForDraft(value, verified, model) {
  if (value === undefined) return undefined;
  const documents = value?.documents, images = value?.images;
  if (!Array.isArray(documents) || !Array.isArray(images) || documents.length > 10 || images.length > 10 ||
      !(documents.length || images.length) || (documents.length && !verified?.attachments) ||
      (images.length && (!verified?.images || (verified.imageModels && !verified.imageModels.includes(model)))) ||
      Array.from(documents).some(text => typeof text !== "string" || text.length > 10_000 || text.includes("\0") ||
        !text.includes("\n") || /[\\/\r]/.test(text.slice(0, text.indexOf("\n"))) ||
        !text.slice(0, text.indexOf("\n")).trim() || !text.slice(text.indexOf("\n") + 1).trim()) ||
      Buffer.byteLength(JSON.stringify(documents)) > 10_000 || !Array.from(images).every(validPhoto)) {
    throw new Error("Invalid or unsupported paid chat attachment.");
  }
  return { documents, images };
}

function draftBody(input, verified) {
  if (typeof input?.id !== "string" || !UUID.test(input.id) || typeof input.streamId !== "string" ||
      !UUID.test(input.streamId) || !isModel(input.model)) throw new Error("Invalid paid chat request.");
  const text = boundedText(input.text, 1000);
  if (text === null || !text.trim()) throw new Error("Enter a message up to 1,000 characters.");
  const history = historyRows(input.history);
  const envelope = { id: input.id, model: input.model, text, stream: true, chatScope: verified?.chatScope };
  let bytes = Buffer.byteLength(JSON.stringify({ ...envelope, history: [] }));
  let first = history.length;
  while (first > 0) {
    bytes += Buffer.byteLength(JSON.stringify(history[first - 1])) + Number(first < history.length);
    if (bytes > MAX_BODY_BYTES) break;
    first--;
  }
  const attachments = mediaForDraft(input.attachments, verified, input.model);
  const body = JSON.stringify({ ...envelope, ...(first < history.length ? { history: history.slice(first) } : {}), attachments });
  if (Buffer.byteLength(body) > 9_000_000) throw new Error("Paid chat request is too large.");
  return { body, trimmed: first > 0 };
}

async function jsonResponse(response) {
  if (!response.ok) throw new Error("Paid chat is unavailable.");
  const value = await response.json();
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Paid chat returned an invalid response.");
  return value;
}

async function draftResponse(response, onText = () => {}, signal) {
  if (!response.ok || !response.body) throw new Error("Paid chat is unavailable.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "", text = "", model, finished = false, historyTruncated = false, truncated = false;
  const ndjson = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/x-ndjson";
  let rejectedSize = false;
  const consume = (frame, terminated = false) => {
    // Only a standalone gateway rejection followed by clean EOF proves no model dispatch.
    if (ndjson && terminated && !text && !finished && frame?.error === "too_large" && Object.keys(frame).length === 1) {
      rejectedSize = true;
      finished = true;
      return;
    }
    if (!frame || finished || frame.error || (frame.done === true && frame.text !== undefined)) {
      throw new Error("Paid chat returned an invalid stream.");
    }
    if (frame.done === true) {
      if (!text.trim() && frame.truncated !== true) throw new Error("Paid chat returned an empty response.");
      finished = true;
      historyTruncated = frame.historyTruncated === true;
      truncated = frame.truncated === true;
      if (isModel(frame.model)) model = frame.model;
    } else if (typeof frame.text === "string" && frame.text.length) {
      if (text.length + frame.text.length > 100_000) throw new Error("Paid chat returned an oversized response.");
      text += frame.text;
      onText(frame.text);
    } else throw new Error("Paid chat returned an invalid frame.");
  };
  const cancel = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      if (signal?.aborted) throw signal.reason ?? new Error("Paid chat cancelled.");
      const { value, done } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      let start = 0;
      for (;;) {
        const newline = pending.indexOf("\n", start);
        if ((newline < 0 ? pending.length : newline) - start > 64_000) throw new Error("Paid chat returned an oversized response.");
        if (newline < 0) break;
        const line = pending.slice(start, newline).trim();
        start = newline + 1;
        if (line) consume(JSON.parse(line), true);
      }
      pending = pending.slice(start);
    }
    pending += decoder.decode();
    if (pending.trim()) {
      consume(JSON.parse(pending.trim()));
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally { signal?.removeEventListener("abort", cancel); reader.releaseLock(); }
  if (signal?.aborted) throw signal.reason ?? new Error("Paid chat cancelled.");
  if (!finished) throw new Error("Paid chat ended before completion.");
  if (rejectedSize) return { rejectedSize };
  return { text, historyTruncated, truncated, ...(model ? { model } : {}) };
}

export function createPaidPlanChat({ account, fetchImpl = fetch }) {
  async function request(path, body) {
    const current = account();
    if (!current?.accountToken || current.cleanupPending) return { ready: false };
    const response = await fetchImpl(`${BILLING_ORIGIN}/v1/plan/${path}`, {
      method: "POST",
      signal: AbortSignal.timeout(12_000),
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      headers: { Authorization: `Bearer ${current.accountToken}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    if ((path === "status" || path === "handoff") && (response.status === 401 || response.status === 403)) {
      return response.status === 401 ? { ready: false, requiresSignIn: true } : {};
    }
    return jsonResponse(response);
  }

  async function postDraft(current, {body, trimmed}, { signal, onText }) {
    const response = await fetchImpl(`${BILLING_ORIGIN}/v1/plan/draft`, {
      method: "POST", redirect: "error", credentials: "omit", cache: "no-store", signal,
      headers: { Authorization: `Bearer ${current.accountToken}`, "Content-Type": "application/json", Accept: "application/x-ndjson" },
      body,
    });
    const finished = await draftResponse(response, onText, signal);
    return { ...finished, historyTruncated: trimmed || finished.historyTruncated, accountId: current.userId };
  }

  return {
    async openBilling(owner, target, lang, openExternal, stillAllowed, intent) {
      const value = await request("handoff", { target, lang, intent });
      if (account() !== owner || owner.cleanupPending || value.requiresSignIn) return "sign-in";
      if (!stillAllowed() || typeof value.code !== "string" || !/^[0-9a-f]{64}$/.test(value.code)) return "failed";
      await openExternal("https://app.startupbot.ai/billing/handoff#" + value.code);
      return "opened";
    },
    status: async () => {
      const owner = account();
      if (owner?.requiresSignIn) return { ready: false, requiresSignIn: true };
      if (!owner?.accountToken || owner.cleanupPending) return { ready: false };
      const value = await request("status", {});
      const current = account();
      if (current?.cleanupPending || current?.accountToken !== owner.accountToken || current?.userId !== owner.userId) return { ready: false };
      if (value.ready !== true) {
        if (value.requiresSignIn) return { ready: false, requiresSignIn: true };
        if (value.ready === false && (value.paid || value.pending || value.review || value.settling ||
            value.reconciling || value.receiptReview || value.renewalReview || value.retryAfter)) {
          throw new Error("Paid plan temporarily unavailable.");
        }
        if (value.ready === false && value.resumePlan !== undefined) {
          if (!TIERS.includes(value.resumePlan)) {
            throw new Error("Paid plan temporarily unavailable.");
          }
          return { ready: false, resumePlan: value.resumePlan };
        }
        return value.ready === false ? inactivePlan : { ready: false };
      }
      const email = normalizeAccountEmail(value.email);
      if (!email || email !== normalizeAccountEmail(owner.email) || !owner.userId) return { ready: false, requiresSignIn: true };
      if (!TIERS.includes(value.plan) || !Number.isSafeInteger(value.ends) || value.ends <= Date.now() || !Number.isFinite(value.remaining) || value.remaining < 0 || value.remaining > 100 || !Array.isArray(value.models) || !value.models.every(isModel)) {
        throw new Error("Paid chat returned an invalid plan.");
      }
      if (value.chatScope !== undefined && (typeof value.chatScope !== "string" || !/^[0-9a-f]{64}$/.test(value.chatScope))) {
        throw new Error("Paid chat returned an invalid plan.");
      }
      // Missing capability lists preserve compatibility. Invalid lists never allow an image.
      const imageModels = value.imageModels === undefined ? undefined :
        Array.isArray(value.imageModels) && value.imageModels.every(isModel)
          ? [...new Set(value.imageModels.filter(id => value.models.includes(id)))] : [];
      // A late receipt can reserve part of the allowance after a reply is complete.
      // Only explicit clearance from billing permits another turn during that reservation.
      const reconciling = value.reconciling === true;
      const blocked = ["pending", "settling", "review", "receiptReview"].some(
        flag => value[flag] !== undefined && value[flag] !== false) ||
        (value.reconciling !== undefined && typeof value.reconciling !== "boolean") ||
        (reconciling && (value.settling !== false || value.receiptReview !== false || value.remaining === 0));
      return {
        ready: true,
        ...(value.allowedTiers !== undefined ? {
          allowedTiers: Array.isArray(value.allowedTiers) && value.allowedTiers.length === 1 &&
            TIERS.includes(value.allowedTiers[0]) ? [value.allowedTiers[0]] : [],
        } : {}),
        ...(value.settling === true && reconciling && value.receiptReview === false &&
          !value.pending && !value.review && value.pendingUpgrade === undefined &&
          value.autoRenew === true && value.chatScope && Array.isArray(value.allowedTiers) &&
          value.allowedTiers.length === 1 && value.allowedTiers[0] === value.resumeUpgrade &&
          TIERS.indexOf(value.resumeUpgrade) > TIERS.indexOf(value.plan)
          ? { resumePlan:value.resumeUpgrade } : {}),
        ...(value.allowedTiers === undefined && !blocked && !reconciling && value.autoRenew === false && value.chatScope === undefined &&
          ["plus","pro"].includes(value.plan) && TIERS.indexOf(value.pendingUpgrade) > TIERS.indexOf(value.plan)
          ? { resumePlan:value.pendingUpgrade } : {}),
        ...(value.attachments === true ? { attachments: true } : {}),
        ...(value.images === true ? { images: true, ...(imageModels !== undefined ? { imageModels } : {}) } : {}),
        ...(reconciling ? { reconciling: true } : {}),
        ...(value.receiptReview === true ? { receiptReview: true } : {}),
        ...(blocked ? { settling: true } : {}),
        ...(value.creditAvailable === true && value.chatScope && !value.exhausted && !reconciling && !blocked ? { creditAvailable: true } : {}),
        ...(value.exhausted === true && value.creditAvailable !== true && !reconciling && !blocked && value.remaining === 0 ? { exhausted: true } : {}),
        ...(value.chatScope !== undefined ? { chatScope:value.chatScope } : {}),
        plan: value.plan,
        ...(typeof value.autoRenew === "boolean" ? { autoRenew: value.autoRenew } : {}),
        accountId: owner.userId,
        email,
        remaining: value.remaining,
        ends: value.ends,
        next: Number.isSafeInteger(value.next) ? value.next : null,
        models: [...new Set(value.models)],
        defaultModel: value.models.includes("openrouter/auto") ? "openrouter/auto" : value.models.includes(value.defaultModel) ? value.defaultModel : value.models.find(x => x !== "openrouter/auto"),
      };
    },
    stream: (input, handlers, verified) => {
      const current = account();
      if (!current?.accountToken || current.cleanupPending) throw new Error("Sign in to use Startup AI Plan.");
      if (input?.accountId !== current.userId) throw new Error("StartupBot account changed before send.");
      return postDraft(current, draftBody(input, verified), handlers);
    },
    prepare: async (model) => {
      if (!isModel(model)) throw new Error("Invalid paid chat model.");
      const current = account();
      if (!current?.accountToken || current.cleanupPending) throw new Error("Sign in to use Startup AI Plan.");
      const value = await request("draft", { prepare: true, model });
      const latest = account();
      if (!latest?.accountToken || latest.cleanupPending || latest.userId !== current.userId || latest.accountToken !== current.accountToken) {
        throw new Error("StartupBot account changed during preparation.");
      }
      return { prepared: value.prepared === true };
    },
  };
}

export function installPaidPlanChat({ ipcMain, guard, session, openExternal, account = session?.current ?? (() => null), fetchImpl = fetch, timeoutMs = 180_000, accountPollMs = 250 }) {
  const chat = createPaidPlanChat({ account, fetchImpl });
  let checking, verified, revision = 0;
  const prepared = new Map();
  const matchesPeriod = (owner, input) => owner.sessionId &&
    verified?.sessionId === owner.sessionId && verified.accountId === owner.userId &&
    verified.scope === input.sessionScope && verified.plan === input.plan && verified.ends === input.ends && verified.ends > Date.now();
  function status(owner) {
    if (owner?.accountToken && checking?.owner === owner) return checking.promise;
    const request = ++revision;
    const promise = chat.status().then(value => {
      if (request !== revision) return { ready: false };
      if (!value.ready || !owner?.sessionId || account()?.sessionId !== owner.sessionId) {
        verified = undefined;
        prepared.clear();
        return value.ready ? { ready: false } : value;
      }
      // Rotate the renderer's opaque session label even if the replacement has the same plan and end date.
      const { chatScope, ...display } = value;
      const scope = verified?.sessionId === owner.sessionId && verified.accountId === owner.userId &&
        verified.chatScope === chatScope ? verified.scope : crypto.randomUUID();
      if (verified?.scope !== scope || verified.plan !== value.plan || verified.ends !== value.ends) prepared.clear();
      verified = { scope, chatScope, sessionId:owner.sessionId, accountId:owner.userId, plan:value.plan, ends:value.ends,
        allowedModels:new Set((value.remaining > 0 || value.creditAvailable === true) && !value.settling ? value.models : []),
        attachments:value.attachments === true, images:value.images === true, imageModels:value.imageModels };
      // Only monthly native entitlements carry a chat scope. They do not
      // support speculative preparation. Keep the actual scope in main.
      return { ...display, ...(chatScope && {canPrepare:false}), sessionScope:scope };
    }).catch(error => {
      if (request === revision) {
        billingScopes.delete(owner);
        // Preserve ownership of any in-flight reply, but fence new sends from every window.
        verified?.allowedModels.clear();
        prepared.clear();
      }
      throw error;
    }).finally(() => { if (checking?.promise === promise) checking = null; });
    checking = { owner, promise };
    return promise;
  }

  const billingScopes = new WeakMap();
  ipcMain.handle("paid-plan:status", guard("paid-plan:status", async (_event, billing) => {
    await session?.restore();
    const owner = account();
    const result = await status(owner);
    if (!result.ready && result !== inactivePlan && !result.resumePlan) {
      billingScopes.delete(owner);
      return result;
    }
    const targets = purchaseTargets(result);
    const selection = JSON.stringify([result.sessionScope, result.plan, result.ends, targets]);
    const prior = billingScopes.get(owner);
    if (prior && prior.selection !== selection) billingScopes.delete(owner);
    if (billing !== true || !owner?.accountToken || !owner.sessionId ||
        !owner.userId || !owner.email || owner.cleanupPending || account() !== owner) return result;
    const permit = billingScopes.get(owner) ?? { scope: crypto.randomUUID(), selection, targets, ends: result.ends,
      firstPurchase: result === inactivePlan,
      upgradingFrom: result.canPrepare === false && result.autoRenew === true && !result.resumePlan &&
        !result.allowedTiers && result.plan,
      resumeUpgrade: result.reconciling && result.resumePlan };
    billingScopes.set(owner, permit);
    return { ...result, billingScope: permit.scope, email: owner.email };
  }));
  let opening = false;
  ipcMain.handle("paid-plan:billing", guard("paid-plan:billing", async (_event, input) => {
    if (opening || !openExternal || ![...TIERS, "credits", "billing"].includes(input?.target) ||
        !["vi", "en"].includes(input.lang)) return "failed";
    const owner = account();
    const permit = billingScopes.get(owner);
    if (!owner?.accountToken || owner.cleanupPending || !input.scope || permit?.scope !== input.scope) return "sign-in";
    const stillAllowed = () => billingScopes.get(owner) === permit && (input.target === "billing" ||
      (permit.targets.includes(input.target) && (permit.ends === undefined || permit.ends > Date.now())));
    if (!stillAllowed()) return "failed";
    opening = true;
    try {
      if (permit.resumeUpgrade && input.target !== "billing") {
        const fresh = await status(owner);
        if (!stillAllowed() || account() !== owner || !fresh.ready || !fresh.reconciling ||
            fresh.resumePlan !== input.target || fresh.ends !== permit.ends ||
            JSON.stringify([fresh.sessionScope, fresh.plan, fresh.ends, purchaseTargets(fresh)]) !== permit.selection)
          return "failed";
      }
      const from = permit.upgradingFrom;
      const intent = permit.firstPurchase && TIERS.includes(input.target) ? "buy"
        : from && TIERS.indexOf(input.target) > TIERS.indexOf(from) ? "upgrade:" + from + ":" + permit.ends : undefined;
      return await chat.openBilling(owner, input.target, input.lang, openExternal, stillAllowed, intent);
    } catch {
      // The OS browser error may contain the full URL.
      return "failed";
    } finally { opening = false; }
  }));
  ipcMain.handle("paid-plan:prepare", guard("paid-plan:prepare", async (_event, input) => {
    const owner = account();
    if (!owner?.accountToken || owner.cleanupPending || typeof owner.userId !== "string") throw new Error("Sign in to use Startup AI Plan.");
    if (!isModel(input?.model)) throw new Error("Invalid paid chat model.");
    if (verified?.chatScope && verified.sessionId === owner.sessionId && verified.accountId === owner.userId) {
      return { prepared:false };
    }
    const key = `${owner.userId}\u0000${input.model}`;
    const previous = prepared.get(key);
    if (previous && previous.accountToken === owner.accountToken && previous.until > Date.now()) return previous.promise;
    prepared.clear(); // The server holds one short-lived, single-use preparation.
    const promise = chat.prepare(input.model);
    prepared.set(key, { accountToken: owner.accountToken, until: Date.now() + 8_000, promise });
    try {
      const result = await promise;
      if (result.prepared === false && prepared.get(key)?.promise === promise) prepared.delete(key);
      return result;
    }
    catch (error) { if (prepared.get(key)?.promise === promise) prepared.delete(key); throw error; }
  }));
  const active = new Map();
  ipcMain.handle("paid-plan:cancel", guard("paid-plan:cancel", (event, streamId) => {
    const entry = active.get(streamId);
    if (!entry || entry.sender !== event.sender) return false;
    entry.reason = "cancelled";
    entry.controller.abort(new Error("Paid chat stopped."));
    return true;
  }));
  ipcMain.handle("paid-plan:start", guard("paid-plan:start", (event, input) => {
    if (!input || typeof input !== "object" || typeof input.threadId !== "string" || !input.threadId || input.threadId.length > 256) throw new Error("Invalid paid chat thread.");
    if (active.has(input.streamId) || [...active.values()].some((entry) => entry.sender === event.sender)) throw new Error("A paid chat reply is already running.");
    const owner = account();
    if (!owner?.accountToken || owner.cleanupPending || !owner.userId) throw new Error("Sign in to use Startup AI Plan.");
    if (input.accountId !== owner.userId || !matchesPeriod(owner, input) || !UUID.test(input.streamId)) throw new Error("StartupBot account changed before send.");
    // Another window can refresh permissions without changing the account or period.
    // A pending hold can belong to the current stream.
    if (!verified.allowedModels.has(input.model)) throw new Error("Paid chat model or allowance unavailable.");
    const streamId = input.streamId, controller = new AbortController();
    const entry = { sender: event.sender, streamId, threadId: input.threadId, accountId: owner.userId, accountToken: owner.accountToken,
      controller, reason: "", seq: 0, timeout: null, check: null };
    const detach = () => {
      entry.detached = true;
      controller.abort(new Error("Paid chat closed."));
    };
    const navigating = (_event, details, inPlace, mainFrame) => {
      if ((details?.isMainFrame ?? mainFrame) && !(details?.isSameDocument ?? inPlace)) detach();
    };
    const emit = (frame) => {
      if (entry.detached || entry.sender.isDestroyed?.()) return;
      if (frame.type !== "delta") checking = null;
      entry.sender.send("paid-plan:stream", { streamId, threadId: entry.threadId, accountId: entry.accountId, seq: ++entry.seq, ...frame });
    };
    const sameOwner = () => {
      const latest = account();
      return Boolean(latest?.accountToken && !latest.cleanupPending && latest.userId === entry.accountId && latest.accountToken === entry.accountToken && matchesPeriod(latest, input));
    };
    const ownerChanged = () => {
      entry.reason = "owner_changed";
      controller.abort(new Error("The StartupBot account changed during this reply."));
    };
    const work = chat.stream(input, { signal: controller.signal, onText: (delta) => {
      if (controller.signal.aborted) return;
      if (!sameOwner()) return ownerChanged();
      if (delta) emit({ type: "delta", delta });
    } }, verified);
    prepared.clear();
    checking = null;
    active.set(streamId, entry);
    entry.sender.on?.("did-start-navigation", navigating);
    entry.sender.on?.("destroyed", detach);
    entry.sender.on?.("render-process-gone", detach);
    entry.timeout = setTimeout(() => { entry.reason = "timeout"; controller.abort(new Error("Paid chat timed out.")); }, timeoutMs);
    entry.check = setInterval(() => { if (!sameOwner()) ownerChanged(); }, accountPollMs);
    void work.then((result) => {
      if (controller.signal.aborted) throw controller.signal.reason;
      if (!sameOwner()) { ownerChanged(); throw controller.signal.reason; }
      if (result.rejectedSize) return emit({ type: "error", reason: "too_large" });
      emit({ type: "done", model: result.model ?? input.model,
        ...(result.historyTruncated ? { historyTruncated: true } : {}), ...(result.truncated ? { truncated: true } : {}) });
    })
      .catch(() => emit({ type: "error", reason: entry.reason || "failed", message: "Paid chat could not finish." }))
      .finally(() => {
        clearTimeout(entry.timeout);
        clearInterval(entry.check);
        active.delete(streamId);
        entry.sender.removeListener?.("did-start-navigation", navigating);
        entry.sender.removeListener?.("destroyed", detach);
        entry.sender.removeListener?.("render-process-gone", detach);
      });
    return { streamId, accountId: entry.accountId };
  }));
}
