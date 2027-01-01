import type { Snapshot } from "../../shared/ken-cycle.ts";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../atomic.ts";
import { CAP_FIELDS, effectiveCaps } from "../usage-caps.ts";
import type { UsageCapsConfig } from "../usage-caps-config.ts";
import { DAY, performance, type Adviser } from "../ken-economics.ts";
import { mandate } from "../ken-review.ts";
import { ingest, needsRetryConsent, needsSelection, nextReviewAt, processDue, recordClose, records, startSchedule, statementWindow, type Schedule } from "../ken-schedule.ts";
import { configIdentity } from "../tested-ai.ts";
import { kenRoomCheckpoint } from "../ken-room-status.ts";
import { meteredCouncil, type Meter } from "../host/room-council.ts";
import type { GroupRecord, Store } from "../store.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export function kenRunCap(caps?: UsageCapsConfig, monthlyUsd?: number, env = process.env) {
  if (caps?.run?.tokens || caps?.run?.usd) return caps.run;
  const { server, bots } = effectiveCaps(caps, env);
  const limited = [server, ...Object.values(bots)].some(limits => CAP_FIELDS.some(({ field }) => (limits[field] ?? 0) > 0));
  return limited || (monthlyUsd ?? 0) > 0 ? {} : undefined;
}

type Room = Pick<Store, "group" | "groupTaskByThread" | "roomPulse" | "boundedActivePath" | "onChange">;
interface Host {
  directory: string;
  connections(): (id: string) => string | undefined;
  store: Room;
  meter(room: GroupRecord, thread: string): Omit<Meter, "checkBudget">;
  assertBudget(id: string, personWaiting: false, thread: string): void;
  shared(room: GroupRecord, thread: string, id?: string): { id: string; text?: string } | undefined;
  now?: () => number;
}
type Entry = Schedule & { key: string };
const route = /^\/api\/ken-reviews\/([a-zA-Z0-9_-]{1,100})\/([a-zA-Z0-9_-]{1,100})$/;
const change = z.strictObject({
  revision: z.number().int().nonnegative(), key: z.string().max(64),
  action: z.enum(["setup", "statement", "correct", "close", "pause", "resume", "remove", "update", "discard"]),
  data: z.unknown().optional(),
  reviewScope: z.unknown().optional(),
  approval: z.array(z.strictObject({ id: z.string(), instance: z.string(), model: z.string(), connection: z.string().min(1).max(128) })).max(23).optional(),
});
function approved(s: Schedule, members: Pick<Adviser, "id" | "model" | "instance" | "connection">[]) {
  return s.people.length === members.length && s.people.every(p =>
    members.some(m => p.id === m.id && p.model === m.model && p.instance === m.instance && p.connection === m.connection));
}

// Bind standing consent to the engine inputs, including its fallback environment.
// Only a revision identifier is persisted. Configuration values stay on the host.
export function connectionApprovals(launches: Record<string, unknown>) {
  return (id: string) => Object.hasOwn(launches, id) ? configIdentity({ config: launches[id] }) : undefined;
}

export function kenReviews(input: Host) {
  const now = input.now ?? Date.now;
  const file = join(input.directory, "ken-reviews.json");
  const list: Entry[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  if (!Array.isArray(list)) throw new Error("Invalid review journal");
  let cleanupPending = false;
  const save = () => {
    writeFileAtomic(file, JSON.stringify(list), { mode: 0o600 });
    cleanupPending = false;
  };
  const running = new Map<Entry, AbortController>();
  function retire(matches: (s: Entry) => boolean) {
    for (const s of list.filter(matches)) {
      list.splice(list.indexOf(s), 1);
      cleanupPending = true;
      s.state = "paused";
      s.revision++;
      running.get(s)?.abort();
    }
  }
  // Recover a deletion committed before the listener could persist it. Closed and
  // archived tasks still own their reports.
  retire(s => !input.store.groupTaskByThread(s.groupId, s.threadId));
  for (const s of list) {
    if (s.latest && Object.hasOwn(s.latest, "reviewScope")) {
      delete s.latest.reviewScope;
      cleanupPending = true;
    }
    if (s.state !== "running" && !needsSelection(s)) continue;
    if (s.state === "running" || s.state === "waiting") {
      s.failure = s.state === "running" ? "interrupted" : "approval";
      s.state = "blocked";
    }
    s.revision++;
    cleanupPending = true;
  }
  if (cleanupPending) save();
  input.store.onChange(event => {
    if (event.type === "thread.deleted") retire(s => s.threadId === event.threadId);
    else if (event.type === "group.deleted") retire(s => s.groupId === event.groupId);
    else return;
    if (cleanupPending) save();
  });
  function current(groupId: string, threadId: string) {
    const room = input.store.group(groupId);
    const checkpoint = kenRoomCheckpoint(input.store, groupId, threadId);
    if (!checkpoint || !room || checkpoint.state === "closed") throw new Error("Task unavailable");
    const meter: Meter = { ...input.meter(room, threadId),
      checkBudget: id => input.assertBudget(id, false, threadId),
    };
    const connectionFor = input.connections();
    const seats = room.memberIds.flatMap(id => {
      const v = meter.eligible(id);
      const connection = v && connectionFor(v.instance.instanceId);
      return v && connection ? [{ id, connection, model: v.model, instance: v.instance.instanceId, specialty: v.bot.title || v.bot.name,
        name: v.bot.name, chair: v.seat === "Ken" }] : [];
    });
    return { checkpoint, meter, seats, shared: (id?: string) => input.shared(room, threadId, id) };
  }
  function validate(s: Schedule) {
    const c = current(s.groupId, s.threadId);
    for (const p of s.people) {
      const live = c.seats.find(v => v.id === p.id);
      if (!live || live.connection !== p.connection || live.instance !== p.instance || live.model !== p.model || live.specialty !== p.specialty ||
          live.chair !== (p.id === s.config.chair)) throw new Error("Membership changed");
    }
    const shared = s.config.twin?.sharedId;
    const lesson = shared ? c.shared(shared) : undefined;
    if (shared && (!lesson?.text || lesson.id !== shared)) throw new Error("Lesson unavailable");
    return { ...c, lesson };
  }
  async function tick() {
    if (cleanupPending) save();
    // A single timer, no request queue and no automatic replay after interruption.
    if (running.size) return;
    // A deletion during a request must not skip the next task.
    const waiting = list.filter(s => s.state === "waiting" && s.latest);
    for (const s of waiting) {
      const time = now();
      if (!list.includes(s) || nextReviewAt(s, time) > time || running.size) continue;
      const controller = new AbortController();
      running.set(s, controller);
      let meter: Meter | undefined;
      try {
        await processDue(s, now(), { save, dispatch() {
          const live = validate(s);
          const channel = meter = live.meter;
          function check() {
            controller.signal.throwIfAborted();
            if (s.state !== "running" || !list.includes(s) || !s.latest || now() - s.latest.asOf > DAY) throw new Error("Approval withdrawn");
            const fresh = validate(s);
            if (live.checkpoint.revision !== fresh.checkpoint.revision || fresh.lesson?.text !== live.lesson?.text)
              throw new Error("Context changed");
          }
          // Scheduled reasoning can outlast interactive requests. Wait for that call
          // instead of repeating the earlier, already metered parts of this review.
          const timeoutMs = 240000;
          const send = meteredCouncil(channel, check, timeoutMs);
          let queue: Promise<unknown> = Promise.resolve();
          const { priorAdvice, ...facts } = live.checkpoint.facts();
          return { check, people: s.people, status: JSON.stringify(facts), priorAdvice: s.reassign ? undefined : priorAdvice,
            shared: live.lesson?.text,
            async ask(person, _stage, prompt) {
              const work = async () => {
                check();
                const writer = channel.eligible(person.id);
                if (!writer) throw new Error("Member unavailable");
                return send(writer, prompt, AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]));
              };
              if (channel.cap() == null) return work();
              const next = queue.then(work);
              queue = next;
              return next;
            } };
        } });
      } finally {
        running.delete(s);
        await meter?.refreshUsage();
      }
    }
  }
  const handler: RouteHandler = async ({ req, res, path, method, auth, json, readBody }) => {
    const match = route.exec(path);
    if (!match) return PASS;
    res.setHeader("Cache-Control", "no-store");
    if (auth.kind !== "loopback" || !auth.desktopOwner || auth.trust === "service" || auth.companionDevice)
      return json(res, 403, { error: "desktop-owner-required" });
    if (method !== "GET" && method !== "POST") return json(res, 405, { error: "method" });
    const groupId = match[1]!, threadId = match[2]!;
    const action = method === "POST" ? change.safeParse(await readBody(req, 65_536)) : undefined;
    const s = list.find(x => x.groupId === groupId && x.threadId === threadId);
    try {
      const task = input.store.groupTaskByThread(groupId, threadId);
      if (!task) throw new Error("Task unavailable");
      const closed = task.closedAt !== undefined || task.archivedAt !== undefined;
      if (!action) {
        const c = closed ? undefined : current(groupId, threadId);
        const shared = c?.shared(s?.config.twin?.sharedId) ?? c?.shared();
        const time = now();
        const earliest = s && statementWindow(s, time).earliest;
        return json(res, 200, { seats: c?.seats ?? [], closed, shared: shared?.id, excerpt: shared?.text, schedule: s && {
          key: s.key, revision: s.revision, state: s.state, due: nextReviewAt(s, time), config: s.config, failure: s.failure,
          pending: !!s.latest, members: s.people, count: s.results.length, last: s.results.at(-1),
          statementOpensAt: earliest !== undefined && earliest > time ? earliest : undefined,
          pendingStatement: !closed && s.latest && typeof s.latest.source === "string" && Number.isSafeInteger(s.latest.asOf) ? { source: s.latest.source, asOf: s.latest.asOf } : undefined,
          invalidDecision: s.invalidDecision, selectionRequired: (!closed && needsSelection(s)) || undefined,
          superseded: s.reassign || undefined, retryConsent: needsRetryConsent(s) || undefined,
          ratings: s.people.filter(p => s.config.advisers.includes(p.id)).map(p => ({
            id: p.id, scores: performance(records(s), p, s.config.warning),
          })),
        } } satisfies Snapshot);
      }
      if (!action.success) return json(res, 400, { error: "invalid" });
      const { revision, key, action: type, data, approval } = action.data;
      if ((s?.revision ?? 0) !== revision || key !== (s?.key ?? "")) throw new Error("Changed");
      if (type !== "remove" && closed) throw new Error("Task closed");
      const before = [...list];
      if (type === "setup" || type === "update") {
        if ((type === "setup") !== !s || (s && (running.has(s) || s.latest)) || (!s && list.length >= 100)) throw new Error("Busy");
        const config = mandate.parse(data);
        const { seats } = current(groupId, threadId);
        const created = startSchedule(groupId, threadId, config, seats);
        if (!approval || !approved(created, approval) || config.first < now() - DAY) throw new Error("Approval missing");
        validate(created);
        if (s) {
          if (config.warning !== s.config.warning || config.unit !== s.config.unit)
            throw new Error("Cannot change scoring basis");
          if (config.chair !== s.config.chair && seats.some(v => v.chair && v.id === s.config.chair))
            throw new Error("Current chair is still available");
          list[list.indexOf(s)] = { ...created, reassign: true, lastStatement: s.lastStatement, results: s.results, observations: s.observations,
            key: randomUUID(), revision: s.revision + 1 };
        } else list.push({ ...created, key: randomUUID() });
      } else if (!s) throw new Error("Missing schedule");
      else if (type === "pause" || type === "remove") {
        if (type === "remove") list.splice(list.indexOf(s), 1);
        else list[list.indexOf(s)] = { ...s, state: "paused", revision: s.revision + 1,
          failure: s.state === "running" ? "interrupted" : s.failure };
      } else {
        if (running.has(s)) throw new Error("Review in progress");
        const copy = { ...s, observations: [...s.observations] };
        if (type === "statement" || type === "correct") ingest(copy, data, now(), type === "correct", action.data.reviewScope);
        if (type === "close") recordClose(copy, data, now());
        if (type === "discard") {
          if (!copy.latest || (s.state !== "blocked" && s.state !== "paused")) throw new Error("Pause first");
          copy.latest = undefined;
          copy.followUp = false;
          copy.invalidDecision = undefined;
          copy.state = "paused";
          copy.failure = undefined;
          copy.revision++;
        }
        if (type === "resume") {
          if (needsSelection(copy)) throw new Error("Select the statement scope again");
          if (needsRetryConsent(copy) && !z.strictObject({ retry: z.literal(true) }).safeParse(data).success)
            throw new Error("Confirm a new metered attempt");
          validate(copy);
          copy.revision++;
          copy.state = "waiting";
          copy.invalidDecision = undefined;
          copy.failure = undefined;
        }
        list[list.indexOf(s)] = copy;
      }
      try { save(); } catch (e) { list.splice(0, list.length, ...before); throw e; }
      if (s && (type === "pause" || type === "remove")) running.get(s)?.abort();
      return json(res, 200, { ok: true });
    } catch {
      return json(res, 409, { error: "verify-settings-or-ledger" });
    }
  };
  return { handler, tick };
}

export function startKenReviews(host: Host): RouteHandler {
  try {
    const { handler, tick } = kenReviews(host);
    setInterval(() => { void tick().catch(() => console.warn("Ken review unavailable")); }, 30_000).unref();
    return handler;
  } catch {
    // An unreadable journal must not stop the rest of the desktop or reset consent.
    return async ({ path, json, res }) => route.test(path) ? json(res, 503, { error: "unavailable" }) : PASS;
  }
}
