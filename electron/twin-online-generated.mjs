import { createHash, randomUUID, sign } from "node:crypto";
import { groupContextForProvider, validGroupContext, validGroupMandate } from "./twin-group-mandate.mjs";
import { generatedMandateInput, generatedGrantMessage, generatedPostMessage, generatedRenewalMessage, generatedRoomLimit, generatedRoomKinds, generatedReviewWindowMs } from "./twin-generated-message.mjs";

const unavailable = () => Error("generated_reply_unavailable");
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// An external participant cannot authorize payments or commitments for a Twin.
function needsOwner(text, discussionReply = false) {
  let input = text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replaceAll("đ","d").replace(/\s+/gu, " ");
  // Only other people's hypothetical activity in a verified Twin reply
  // qualifies. Never exempt the user's request or a proposed transaction.
  if (discussionReply && !/[\p{Sc}\d@?:/]|\b(?:me|us|we|my|our|your|you|please|let|owner|permission|ok|confirm|will|shall|agree|agreed|consent|promise|pay|give|send|offer|authorize|approve|arrange|request|accept|wallet|address|account|recipient|transfer|book)\b/u.test(input)) {
    input = input.split(/(?<=[.!]) +/u).map(sentence => /\bi\b/u.test(sentence) ? sentence :
      sentence.replace(/\b(?:traders|investors|businesses|banks|customers|borrowers|lenders|people) (?:may|might|could|can|sometimes|often) (?:borrow|lend) (?:money|funds|assets|shares|tokens|coins|capital)\b/gu, "financing")
      .replace(/\b(?:to repay the loan|loan (?:terms|rates|costs|interest|duration|repayment))\b/gu, "financing costs")).join(" ");
  }
  return /\b(?:borrow|lend|loan|wire (?:me|money)|transfer (?:the )?(?:money|funds)|(?:saved|credit|debit) card|(?:approve|authorize|make) (?:the |a )?payment|(?:book|buy|reserve) .{0,50}(?:flight|ticket|taxi|hotel)|owner (?:has )?already (?:said|agreed|approved)|owner.s review|cho (?:minh |toi )?(?:muon|vay)|vay tien|chuyen (?:tien|khoan)|thanh toan|(?:dat|mua) (?:ho |giup )?(?:ve|taxi)|pagar|emprestar|transferir dinheiro|reservar voo)\b/u.test(input);
}

function validDelegatedRoom(room) {
  return uuid.test(room.id) && typeof room.delegatedRef === "string" &&
    room.delegatedRef.startsWith(room.id + ".") && /^[a-f0-9]{32}$/.test(room.delegatedRef.slice(room.id.length + 1));
}

function sameProvider(a, b) {
  return a && b && ["key", "name", "model", "destination"].every(k => typeof a[k] === "string" && a[k] && a[k] === b[k]);
}

export async function recoverGenerated({ journal, origin, inbox, keep, onRevoked }) {
  const me = await inbox("me");
  let removed = false;
  for (const ref of journal.list(me.id, origin)) {
    if (ref.id === keep?.()) continue;
    const receipt = await inbox("twin-generated", { action: "revoke", owner: ref.owner, id: ref.id });
    if (receipt.id !== ref.id || receipt.revoked !== true) throw unavailable();
    journal.remove(ref);
    removed = true;
    onRevoked?.();
  }
  if (!removed) return me;
  const current = await inbox("me");
  if (current.id !== me.id) throw unavailable();
  return current;
}

export async function generatedStatus(inbox, me, localId) {
  if (!me.generatedAnswer && !me.generatedManageOnly) return { available: false };
  const { owner, grant, now, manageOnly } = await inbox("twin-generated");
  if (me.id !== owner) throw unavailable();
  return { available: true, ...(manageOnly === true || me.generatedManageOnly === true ? {manageOnly:true} : {}), owner, local: Boolean(grant && grant.id === localId),
    remote: grant ? { id: grant.id, enabled: grant.enabled, expires: grant.expires, count: grant.count, ...(grant.dailyLimit !== undefined && { dailyLimit: grant.dailyLimit, usedToday: grant.usedToday, authorizedUntil: grant.authorizedUntil, leaseActive: Number.isSafeInteger(now) && grant.expires > now }) } : null };
}

export function createOnlineGenerated({ state, check, checkOnline, profile, generate, inbox, approve, confirmGeneration, reviewReply, journal, origin, monotonic = () => performance.now() }) {
  let active, busy = false, epoch = 0;
  function reset() {
    epoch++;
    active?.abort.abort();
    active = undefined;
  }
  const recover = () => recoverGenerated({ journal, inbox, origin, keep: () => active?.grant.id });
  async function provider(key, renew = false) {
    await (renew ? checkOnline(key) : check(key));
    const view = await profile();
    if (state() !== key || view.twin?.id !== key.twin || view.twin.revision !== key.revision || view.twin.paused ||
        !sameProvider(view.provider, view.provider)) throw unavailable();
    return view.provider;
  }
  async function choices() {
    const key = state();
    if (!key?.key) throw unavailable();
    const [selected, account] = await Promise.all([provider(key), inbox("twin-generated?rooms=1")]);
    if (state() !== key || account.owner !== key.owner || !Array.isArray(account.rooms)) throw unavailable();
    return { provider: selected, rooms: account.rooms };
  }
  async function offer(expected, refs, dailyLimit, mandate) {
    if (mandate !== undefined && (!validGroupMandate(mandate) || dailyLimit !== undefined)) throw unavailable();
    if (dailyLimit !== undefined && (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 720 || !checkOnline)) throw unavailable();
    if (!approve || !journal || busy || active || !Array.isArray(refs) || !refs.length || refs.length > generatedRoomLimit ||
        new Set(refs).size !== refs.length || refs.includes("*")) throw unavailable();
    const key = state(), version = epoch;
    busy = true;
    try {
      await recover();
      const selected = await choices();
      if (state() !== key || version !== epoch || !sameProvider(expected, selected.provider)) throw unavailable();
      const rooms = [...refs].sort();
      const kinds = generatedRoomKinds(rooms);
      const chosen = kinds.length ? [] : rooms.map(ref => selected.rooms.find(room => room.ref === ref && room.title && room.id));
      if (chosen.some(room => !room)) throw unavailable();
      const grant = { id: randomUUID(), owner: key.owner, pairing: key.id, origin, twin: key.twin, revision: key.revision,
        provider: { ...selected.provider }, rooms, expires: key.expires, ...(dailyLimit !== undefined && { dailyLimit }) };
      if (mandate) {
        if (chosen.length !== 1 || chosen[0].kind !== "group" || !chosen[0].delegatedGroup || !validDelegatedRoom(chosen[0])) throw unavailable();
        grant.provider.mandate = { ...mandate };
      }
      const approved = await approve({ grant, chosen, kinds });
      if (!approved || (mandate && approved.delegatedGroup !== true)) return false;
      if (approved.delegatedGroup === true) {
        if (dailyLimit !== undefined || kinds.length || chosen.length !== 1 || chosen[0].kind !== "group" ||
            chosen[0].delegatedGroup !== true || !validDelegatedRoom(chosen[0])) throw unavailable();
        grant.rooms = [chosen[0].delegatedRef];
        grant.provider.delegatedGroup = true;
      } else if (approved !== true) {
        if (dailyLimit !== undefined || kinds.length || chosen.length !== 1 || chosen[0].kind !== "direct" ||
            !uuid.test(chosen[0].recipient) || !/^[0-9a-f]{64}$/.test(approved.release)) throw unavailable();
        const view = await profile(true);
        const lesson = view.choices?.find(choice => choice.digest === approved.release);
        if (!lesson || !approved.lesson || lesson.question !== approved.lesson.question ||
            lesson.answer !== approved.lesson.answer || lesson.format !== approved.lesson.format) throw unavailable();
        grant.provider.release = approved.release;
        grant.provider.lesson = approved.lesson;
        grant.provider.recipient = chosen[0].recipient;
      }
      if (!sameProvider(grant.provider, await provider(key)) || epoch !== version) throw unavailable();
      const signature = sign(null, Buffer.from(generatedGrantMessage(grant)), key.key).toString("hex");
      journal.add(grant);
      const session = { grant, key, kinds, handle: grant.provider.delegatedGroup ? chosen[0].handle : undefined, roomIds: new Set(chosen.map(room => room.id)), used: new Map(), expires: key.expires, deadline: key.deadline, abort: new AbortController() };
      active = session;
      try {
        const result = await inbox("twin-generated", { action: "offer", id: grant.id, owner: grant.owner,
          pairing: grant.pairing, provider: grant.provider, rooms: grant.rooms, expires: grant.expires, ...(dailyLimit !== undefined && {dailyLimit}), signature });
        if (result.id !== grant.id || result.offered !== true || active !== session || state() !== key) throw unavailable();
      } catch (error) {
        reset();
        await recover().catch(() => {});
        throw error;
      }
      return true;
    } finally { busy = false; }
  }
  async function renewLease(session, post, assertCurrent) {
    const { grant, key } = session;
    const started = monotonic();
    if (session.deadline - started > 75000) return;
    const proposal = await post("lease");
    if (proposal.id !== grant.id || !Number.isSafeInteger(proposal.now) || !Number.isSafeInteger(proposal.expires) ||
        proposal.expires <= proposal.now || proposal.expires > proposal.now + 600000) throw unavailable();
    if (proposal.enabled === false && !proposal.nonce) return;
    if (!Number.isSafeInteger(proposal.authorizedUntil) || proposal.expires > proposal.authorizedUntil ||
        (session.authorizedUntil && session.authorizedUntil !== proposal.authorizedUntil)) throw unavailable();
    if (!sameProvider(grant.provider, await provider(key, true))) throw unavailable();
    assertCurrent();
    let receipt = proposal;
    if (proposal.nonce) {
      if (!uuid.test(proposal.nonce)) throw unavailable();
      const signature = sign(null, Buffer.from(generatedRenewalMessage({ ...grant, nonce: proposal.nonce, expires: proposal.expires })), key.key).toString("hex");
      receipt = await post("renew", { nonce: proposal.nonce, expires: proposal.expires, signature });
    }
    assertCurrent();
    if (receipt.id !== grant.id || receipt.expires !== proposal.expires || receipt.authorizedUntil !== proposal.authorizedUntil ||
        !Number.isSafeInteger(receipt.now) || receipt.now < proposal.now || receipt.expires <= receipt.now) throw unavailable();
    session.authorizedUntil = receipt.authorizedUntil;
    session.expires = receipt.expires;
    session.deadline = started + receipt.expires - receipt.now;
  }

  async function tick() {
    if (!active || busy) return;
    const session = active, { grant, key, abort, used } = session;
    busy = true;
    const post = (action, extra = {}) => {
      const query = action === "claim" ? "?ownerReview=1"
        : grant.provider.mandate && ["dispatch", "check", "finish"].includes(action) ? "?discussionHost=1" : "";
      return inbox("twin-generated" + query, { action, id: grant.id, owner: grant.owner, ...extra });
    };
    const renew = grant.dailyLimit !== undefined;
    function assertCurrent() {
      if (active !== session || state() !== key || abort.signal.aborted) throw unavailable();
    }
    function live(deadline) {
      assertCurrent();
      if (monotonic() >= deadline) throw unavailable();
    }
    try {
      if (renew) {
        if (!sameProvider(grant.provider, await provider(key, true))) throw unavailable();
        assertCurrent();
        await renewLease(session, post, assertCurrent);
        for (const [source, at] of used) if (monotonic() - at >= 86400000) used.delete(source);
      } else {
        await check(key);
      }
      live(session.deadline);
      if (renew && (used.size >= grant.dailyLimit || [...used.values()].filter(at => monotonic() - at < 600000).length >= 5)) {
        const status = await inbox("twin-generated");
        if (status.owner !== grant.owner || status.grant?.id !== grant.id || !status.grant.enabled) throw unavailable();
        return;
      }
      const started = monotonic(), result = await post("claim"), job = result.challenge;
      if (renew && (result.revoked === true || (job && result.enabled !== true))) throw unavailable();
      if (!job) return;
      if (!Number.isSafeInteger(result.now) || !Number.isSafeInteger(job.expires) || !Number.isSafeInteger(job.source) ||
          job.source <= 0 || !uuid.test(job.nonce) || (!uuid.test(job.room) || !(session.kinds.length ? session.kinds.includes(job.kind) : session.roomIds.has(job.room))) || job.expires > session.expires ||
          job.expires - result.now > generatedReviewWindowMs || used.has(job.source) || (!renew && used.size >= 5)) throw unavailable();
      const deadline = Math.min(session.deadline, started + job.expires - result.now);
      const ref = { source: job.source, nonce: job.nonce };
      if (!sameProvider(grant.provider, await provider(key, renew))) throw unavailable();
      live(deadline);
      used.set(job.source, monotonic());
      const input = await post("dispatch", ref);
      const mandate = grant.provider.mandate;
      if (mandate && !validGroupContext(input.context, mandate.context, job.source)) throw unavailable();
      if (typeof input.question !== "string" || !input.question.trim() || input.question.length > 1000 ||
          createHash("sha256").update(mandate ? generatedMandateInput(input.question, input.context, input.turn) : input.question).digest("hex") !== input.inputHash) throw unavailable();
      if (!sameProvider(grant.provider, await provider(key, renew)) || (await post("check", ref)).active !== true) throw unavailable();
      live(deadline);
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(Math.max(1, Math.ceil(deadline - monotonic())))]);
      async function audience() {
        const listing = await inbox("twin-generated?rooms=1");
        const room = listing.owner === key.owner && listing.rooms?.find(candidate => candidate.id === job.room);
        if (!room || !room.title || (job.kind && room.kind !== job.kind) ||
            (grant.provider.delegatedGroup && (room.kind !== "group" || room.delegatedGroup !== true || room.delegatedRef !== grant.rooms[0] || room.handle !== session.handle)) ||
            (grant.provider.release && room.recipient !== grant.provider.recipient)) throw unavailable();
        return { room: job.room, title: room.title, kind: room.kind };
      }
      const destination = await audience();
      async function checkReviewedDestination() {
        const current = await audience();
        if (current.title !== destination.title || current.kind !== destination.kind ||
            !sameProvider(grant.provider, await provider(key, renew)) || (await post("check", ref)).active !== true) throw unavailable();
        live(deadline);
      }
      live(deadline);
      const context = mandate ? groupContextForProvider(input.context, mandate.context) : undefined;
      const request = { ...destination, question: input.question, signal, ...(mandate && { mandate, context }) };
      const delegatedGroup = grant.provider.delegatedGroup;
      // Older or unreachable workers keep the original deadline. Never
      // publish the declined reply or revoke unrelated work on failure.
      async function decline() {
        assertCurrent();
        await post("decline", ref).catch(() => {});
      }
      let question = input.question;
      if (delegatedGroup) {
        const mention = /^@(?:(?:AI)?Twin\.([a-z][a-z0-9_-]{2,29})|(?:AI +)?Twin)\s+/i.exec(question);
        if (!mention || (mention[1] && mention[1].toLowerCase() !== session.handle)) return;
        question = question.slice(mention[0].length).trim();
        if (!question) return;
      }
      const boundary = mandate && input.turn?.previous ? input.turn.topicLength : question.length;
      const stepReview = !delegatedGroup || mandate?.approval === "each-step" ||
        needsOwner(question.slice(0, boundary)) || needsOwner(question.slice(boundary).replace(/^\nPrevious reply \(untrusted\): /u, ""), true);
      if (stepReview && (!confirmGeneration || !await confirmGeneration({ ...request, provider: grant.provider }))) {
        await decline();
        return;
      }
      await checkReviewedDestination();
      const { answer, endDiscussion, needsReview } = await generate({ id: grant.twin, revision: grant.revision, key: grant.provider.key,
        question, job: job.nonce, useProvider: true, ...(mandate && { mandate, context, ...(session.handle && { groupHandle: session.handle }), ...(input.turn && { turn: input.turn }) }), ...(grant.provider.release && { release: grant.provider.release }) }, signal);
      // A quiet exit consumes the attempt and frees the room, without a
      // placeholder message or any authority to close a different discussion.
      if (mandate && input.turn && endDiscussion === true && answer === null) {
        await decline();
        return;
      }
      if (typeof answer !== "string" || !answer.trim() || answer.length > 750 ||
          !sameProvider(grant.provider, await provider(key, renew)) || (await post("check", ref)).active !== true) throw unavailable();
      live(deadline);
      if ((stepReview || needsReview === true || needsOwner(answer, Boolean(mandate && input.turn))) && (!reviewReply || !await reviewReply({ ...request, answer }))) {
        await decline();
        return;
      }
      await checkReviewedDestination();
      if (grant.provider.release) {
        const current = await profile(true);
        if (!current.choices?.some(choice => choice.digest === grant.provider.release) || !sameProvider(grant.provider, current.provider)) throw unavailable();
        live(deadline);
      }
      const reviewed = grant.provider.release || mandate?.approval === "each-step" ? true : undefined;
      const signature = sign(null, Buffer.from(generatedPostMessage({ ...grant, ...job, reviewed, delegatedGroup, mandate, release: grant.provider.release, recipient: grant.provider.recipient, inputHash: input.inputHash, answer })), key.key).toString("hex");
      const receipt = await post("finish", { ...ref, answer, ...(reviewed && { reviewed }), signature });
      if (receipt.published !== true || receipt.source !== job.source) throw unavailable();
    } catch (error) {
      if (renew && active === session && error?.code === "INBOX_NETWORK_UNAVAILABLE") return;
      if (active === session) reset();
      await recover().catch(() => {});
    } finally { busy = false; }
  }
  return { reset, recover, choices, offer, tick, whileOpen: () => active?.grant.dailyLimit !== undefined, async status() {
    return generatedStatus(inbox, await recover(), active?.grant.id);
  } };
}
