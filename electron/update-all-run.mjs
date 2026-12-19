// Modified for StartupBot.
import { allowedServerOrigin } from "./server-address.mjs";

/** `giveUpMs`: how long a server may stay unreachable, the two hours a server itself gives a run before calling it cut off.
 * `waitMs`: how long a machine may stay busy (a chat answering, an engine in use) before it is left as it is. */
export const UPDATE_ALL = Object.freeze({ pollMs: 4_000, timeoutMs: 15_000, giveUpMs: 2 * 60 * 60_000, waitMs: 2 * 60 * 60_000 });

const STATUS = "/api/updates/server";
const ENGINES = "/api/updates/engines";
const HOLD = "/api/updates/hold";
const ENGINE_STATES = new Set(["current", "behind", "updating", "updated", "waiting", "failed"]);
const DESCRIPTOR = "/.well-known/openmausbot/environment";
const FAILED_RUNS = new Set(["rolled-back", "rollback-failed", "not-changed", "not-started"]);
/** The desktop's clock and a server's may differ; a run asked for this long before a request with no answer is older. */
const CLOCK_SLACK_MS = 5 * 60_000;
const WANTED_APP = new Set(["downloading", "preparing", "downloaded"]);

const readJson = (response) => response.json().catch(() => null);
const isCheck = (body) => typeof body?.current === "string" && typeof body?.available === "boolean";
const isEngines = (body) => typeof body?.running === "boolean" && typeof body.activeTurns === "number" && Array.isArray(body.engines)
  && body.engines.every((row) => typeof row?.name === "string" && typeof row.current === "string" && ENGINE_STATES.has(row.state));
const isStatus = (body) => typeof body?.mode === "string" && typeof body?.current === "string";

function serverClient(origin, fetchImpl, timeoutMs) {
  const send = (path, init = {}) => fetchImpl(`${origin}${path}`, {
    redirect: "error", cache: "no-store", credentials: "include", signal: AbortSignal.timeout(timeoutMs), ...init,
    headers: { accept: "application/json", origin, ...init.headers },
  });
  return {
    send,
    async status() {
      try {
        const response = await send(STATUS);
        const body = response.ok ? await readJson(response) : null;
        return isStatus(body) ? body : null;
      } catch {
        return null;
      }
    },
    async post() {
      const response = await send(STATUS, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
      return { status: response.status, body: (await readJson(response)) ?? {} };
    },
    async engines({ fresh = false, press = false } = {}) {
      try {
        const response = await send(`${ENGINES}${fresh ? "?fresh=1" : ""}`, press ? { method: "POST", body: "{}", headers: { "content-type": "application/json" } } : {});
        const body = response.ok ? await readJson(response) : null;
        return isEngines(body) ? body : null;
      } catch {
        return null;
      }
    },
    /** Older servers can report busy chats without supporting a restart hold. */
    async hold({ release = false } = {}) {
      try {
        const response = await send(HOLD, { method: release ? "DELETE" : "POST", body: JSON.stringify({ by: "update-all" }), headers: { "content-type": "application/json" } });
        if (response.status === 404 || response.status === 405) return { unsupported: true };
        const body = await readJson(response);
        if (response.ok && typeof body?.held === "boolean") return { held: body.held };
        if (response.status === 409 && typeof body?.busy === "number") return { busy: body.busy };
        if (response.status === 409 && typeof body?.heldBy === "string") return { heldBy: body.heldBy };
        return null;
      } catch {
        return null;
      }
    },
    async version() {
      try {
        const response = await send(DESCRIPTOR, { credentials: "omit" });
        const body = response.ok ? await readJson(response) : null;
        return typeof body?.environmentId === "string" && typeof body.version === "string" ? body.version.slice(0, 32) : null;
      } catch {
        return null;
      }
    },
  };
}

/** Public HTTP origins are never contacted, including for an update survey. */
export async function surveyServer(origin, fetchImpl, { fresh = false, timeoutMs = UPDATE_ALL.timeoutMs } = {}) {
  if (!allowedServerOrigin(origin)) return { reach: "insecure" };
  const server = serverClient(origin, fetchImpl, timeoutMs);
  try {
    const checked = await server.send(`/api/updates/check${fresh ? "?fresh=1" : ""}`);
    if (checked.status === 401 || checked.status === 403) return { reach: "signed-out" };
    const engines = await server.engines({ fresh });
    if (checked.status === 404) return { reach: "ok", check: null, status: null, adminOnly: false, engines };
    const check = checked.ok ? await readJson(checked) : null;
    if (!isCheck(check)) return { reach: "unreachable" };
    const answered = await server.send(STATUS);
    const body = await readJson(answered);
    if (answered.status === 403 && body?.code === "admin_only") return { reach: "ok", check, status: null, adminOnly: true, engines };
    return { reach: "ok", check, status: answered.ok && isStatus(body) ? body : null, adminOnly: false, engines };
  } catch {
    return { reach: "unreachable" };
  }
}

/** Each server follows its own stable channel and can be on a different version from the desktop app. */
export function serverPlan(survey, now = Date.now()) {
  if (survey.reach === "signed-out") return { updates: false, why: "signed-out" };
  if (survey.reach !== "ok") return { updates: false, why: "unreachable" };
  const { check, status } = survey;
  if (!check) return { updates: false, why: "by-hand" };
  if (!check.available || !check.latest) return { updates: false, why: "up-to-date", current: check.current };
  const by = { current: check.current, latest: check.latest };
  if (survey.adminOnly) return { updates: false, why: "admin-only", ...by };
  const command = status?.command ?? check.command;
  if (!status) return { updates: false, why: "by-hand", ...by, ...(command ? { command } : {}) };
  if (status.run?.outcome === "requested" || status.run?.outcome === "running") return { updates: false, why: "updating", ...by };
  if (status.mode === "held") return { updates: false, why: "held", ...by };
  if (status.mode !== "button") return { updates: false, why: "by-hand", ...by, ...(command ? { command } : {}) };
  if (status.retryAt && status.retryAt > now) return { updates: false, why: "too-soon", ...by };
  return { updates: true, ...by, activeTurns: status.activeTurns ?? 0 };
}

export function enginesPlan(answer) {
  return (answer?.engines ?? []).filter((row) => row.state !== "current" && row.state !== "updated" && row.latest)
    .map(({ driverKind, name, current, latest }) => ({ driverKind, name, current, latest }));
}

export async function surveyEngines(origin, fetchImpl, { fresh = false, timeoutMs = UPDATE_ALL.timeoutMs } = {}) {
  return serverClient(origin, fetchImpl, timeoutMs).engines({ fresh });
}

/** Whether this app takes part: an update it is downloading or has downloaded. `handoff`: it finishes in a terminal. */
export function appPlan(state) {
  if (!state || !WANTED_APP.has(state.status)) return null;
  return { version: state.version ?? null, handoff: state.installMode === "handoff" };
}

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

export function createUpdateAll({ fetch: fetchImpl, app = null, onChange = () => {}, now = Date.now, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), pollMs = UPDATE_ALL.pollMs, giveUpMs = UPDATE_ALL.giveUpMs, waitMs = UPDATE_ALL.waitMs, timeoutMs = UPDATE_ALL.timeoutMs }) {
  let rows = {};
  let pendingBatches = 0;
  let local = null;
  const tasks = new Map();
  const engineTasks = new Map();

  const view = () => ({ running: pendingBatches > 0, rows: structuredClone(rows) });
  const set = (id, patch) => {
    const before = rows[id];
    const next = { ...before, ...patch, since: !before || (patch.phase && patch.phase !== before.phase) ? now() : before.since };
    if (next.phase !== "failed") delete next.failure;
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    rows = { ...rows, [id]: next };
    onChange(view());
  };
  const clear = (id) => {
    rows = Object.fromEntries(Object.entries(rows).filter(([key]) => key !== id));
    onChange(view());
  };
  const finish = (id, version) => set(id, { phase: "done", version });
  const fail = (id, failure) => set(id, { phase: "failed", failure });

  async function updateServer({ id, origin, latest }, handOff) {
    set(id, { phase: "updating", latest, version: undefined, turns: undefined });
    const server = serverClient(origin, fetchImpl, timeoutMs);
    const askedAt = now();
    let ours = null;
    try {
      const { status, body } = await server.post();
      const code = body.code;
      if (status === 202 || (status === 409 && code === "running")) ours = body.status?.run?.at ?? null;
      else if (status === 409 && code === "up-to-date") {
        const version = await server.version();
        return version === latest ? { version } : { failure: { why: "mismatch", version: version ?? body.status?.current ?? null } };
      } else if (status === 409 && code === "unavailable") return { failure: { why: "by-hand", ...(body.status?.command ? { command: body.status.command } : {}) } };
      else if (status === 429) return { failure: { why: "too-soon" } };
      else if (status === 401) return { failure: { why: "signed-out" } };
      else if (status === 403) return { failure: { why: "admin-only" } };
      else return { failure: { why: "failed" } };
    } catch {
      // A server restart can interrupt the response after the update has already been accepted.
    }
    const isOurs = (run) => Boolean(run) && (ours !== null ? run.at === ours : run.at >= askedAt - CLOCK_SLACK_MS);
    let unverifiedSince = null, wentDown = false;
    for (;;) {
      await sleep(pollMs);
      const status = await server.status();
      if (!status) {
        handOff();
        if (rows[id]?.phase !== "restarting") set(id, { phase: "restarting" });
        unverifiedSince ??= now();
        wentDown = true;
        const version = await server.version();
        if (version === latest) return { version };
        if (now() - unverifiedSince >= giveUpMs) return { failure: { why: "not-back" } };
        continue;
      }
      const run = isOurs(status.run) ? status.run : null;
      if (run?.outcome === "running") handOff();
      if (run && FAILED_RUNS.has(run.outcome)) return { failure: { why: "run", status } };
      const going = run?.outcome === "requested" || run?.outcome === "running";
      if (going) {
        unverifiedSince = null;
        if (!wentDown) await server.hold();
      } else {
        if (!run && status.current !== latest) return { failure: { why: "failed" } };
        unverifiedSince ??= now();
        const version = await server.version();
        if (version === latest) return { version };
        if (version !== null) return { failure: { why: "mismatch", version, status } };
        if (now() - unverifiedSince >= giveUpMs) return { failure: { why: "unreachable" } };
      }
      if (rows[id]?.phase !== "updating") set(id, { phase: "updating" });
    }
  }

  async function updateEngines(id, origin) {
    const key = `engines:${id}`;
    set(key, { phase: "updating" });
    const server = serverClient(origin, fetchImpl, timeoutMs);
    const until = now() + waitMs;
    let answer = await server.engines({ press: true });
    for (;;) {
      if (!answer) {
        fail(key, { why: "unreachable" });
        return false;
      }
      if (!answer.running) {
        const left = answer.engines.filter((row) => row.state !== "current" && row.state !== "updated");
        const failed = left.find((row) => row.state === "failed");
        if (failed) {
          fail(key, { why: "engine", engine: failed.name, ...(failed.reason ? { reason: failed.reason.slice(0, 200) } : {}) });
          return false;
        }
        if (!left.length) {
          finish(key, undefined);
          return true;
        }
        if (rows[key]?.phase !== "engines-waiting" || rows[key].turns !== answer.activeTurns) set(key, { phase: "engines-waiting", turns: answer.activeTurns });
      }
      if (now() >= until) {
        fail(key, { why: "chats" });
        return false;
      }
      await sleep(pollMs);
      answer = await server.engines({ press: !answer.running && answer.activeTurns === 0 });
    }
  }

  function enginesTask(id, origin) {
    const done = updateEngines(id, origin).catch(() => {
      fail(`engines:${id}`, { why: "failed" });
      return false;
    });
    engineTasks.set(id, done);
    return done;
  }

  async function activeTurnsAt(server, own) {
    const answer = await server.engines();
    if (answer || own) return answer?.activeTurns ?? null;
    const status = await server.status();
    return typeof status?.activeTurns === "number" ? status.activeTurns : null;
  }

  async function chatsDone(id, origin, anyway = false) {
    if (!origin) return false;
    const server = serverClient(origin, fetchImpl, timeoutMs);
    const until = now() + waitMs;
    for (;;) {
      let turns = await activeTurnsAt(server, id === "app");
      if (turns === 0) {
        const hold = await server.hold();
        if (hold?.held) return true;
        if (hold?.unsupported) return anyway ? true : "no-hold";
        turns = hold?.busy ?? (hold?.heldBy ? 1 : null);
      }
      if (turns === null || now() >= until) return false;
      if (rows[id]?.phase !== "turns" || rows[id].turns !== turns) set(id, { phase: "turns", turns });
      await sleep(pollMs);
    }
  }

  async function confirmCurrent(id, origin) {
    const latest = tasks.get(id)?.server.latest;
    set(id, { phase: "updating", latest, turns: undefined });
    const version = await serverClient(origin, fetchImpl, timeoutMs).version();
    if (latest && version === latest) finish(id, version);
    else fail(id, { why: version ? "mismatch" : "unreachable", ...(version ? { version } : {}) });
  }

  function serverTask(server) {
    const gate = deferred();
    const engines = engineTasks.get(server.id);
    clear(server.id);
    const update = async () => {
      if (engines && !(await engines)) return fail(server.id, { why: "engines" });
      const done = await chatsDone(server.id, server.origin, server.anyway === true);
      if (done === "no-hold") return fail(server.id, { why: "no-hold" });
      if (!done) return fail(server.id, { why: "chats" });
      let result;
      try {
        result = await updateServer(server, gate.resolve);
      } finally {
        await serverClient(server.origin, fetchImpl, timeoutMs).hold({ release: true });
      }
      if (result.failure) fail(server.id, result.failure);
      else finish(server.id, result.version);
    };
    const done = update().catch(() => fail(server.id, { why: "failed" })).finally(gate.resolve);
    tasks.set(server.id, { server, gate: gate.promise, done });
    return done;
  }

  const appStateWhere = (wanted) => new Promise((resolve) => {
    let stop = () => {};
    let settled = false;
    const look = (state) => {
      if (settled || !state || !wanted(state)) return;
      settled = true;
      stop();
      resolve(state);
    };
    stop = app.onState(look) ?? (() => {});
    if (settled) stop();
    look(app.state());
  });

  async function updateApp() {
    set("app", { phase: "updating", turns: undefined });
    if (!WANTED_APP.has(app.state()?.status)) await app.check();
    const ready = await appStateWhere((state) => state.status !== "downloading" && state.status !== "preparing" && state.status !== "checking");
    if (ready.status !== "downloaded") return fail("app", { why: "download" });
    const origin = local;
    if ((await chatsDone("app", origin)) !== true) return fail("app", { why: "chats" });
    set("app", { phase: "restarting", latest: ready.version ?? undefined, turns: undefined });
    const installFailed = async () => {
      if (origin) await serverClient(origin, fetchImpl, timeoutMs).hold({ release: true });
      fail("app", { why: "install" });
    };
    try {
      await app.install();
      const after = await appStateWhere((state) => state.status === "error" || state.status === "handed-off" || state.status === "downloaded");
      if (after.status === "handed-off") return set("app", { phase: "handed-off" });
    } catch {
      return installFailed();
    }
    return installFailed();
  }

  async function appTask() {
    set("app", { phase: "waiting" });
    await Promise.all([...tasks.values()].map((task) => task.gate));
    await engineTasks.get("here");
    await updateApp().catch(() => fail("app", { why: "install" }));
  }

  function trackJobs(start) {
    pendingBatches++;
    try {
      Promise.allSettled(start()).then(() => {
        pendingBatches--;
        onChange(view());
      });
    } catch (error) {
      pendingBatches--;
      throw error;
    }
    onChange(view());
    return view();
  }

  return {
    view,
    /** A start during an active run joins that run. */
    start({ servers, withApp, engines = [], here = null }) {
      if (pendingBatches) return view();
      rows = {};
      tasks.clear();
      engineTasks.clear();
      local = here;
      return trackJobs(() => {
        const jobs = engines.map(({ id, origin }) => enginesTask(id, origin));
        jobs.push(...servers.map(serverTask));
        if (withApp && app) jobs.push(appTask());
        return jobs;
      });
    },
    /** Tries one failed row again: this app with `id` "app", or a server with `next` from a fresh look: its new
     * `{ origin, latest }`; `{ origin, current: true }` when it says it is up to date, settled by reading its version back;
     * or the `{ failure }` it gives when it no longer updates. A machine's engines (`engines:<id>`) take `{ origin }`. */
    retry(id, next) {
      if (rows[id]?.phase !== "failed") return view();
      if (next?.failure) {
        fail(id, next.failure);
        return view();
      }
      if (id === "app") return app ? trackJobs(() => [updateApp().catch(() => fail(id, { why: "install" }))]) : view();
      if (!next?.origin) return view();
      if (id.startsWith("engines:")) return trackJobs(() => [enginesTask(id.slice("engines:".length), next.origin)]);
      if (next.current) return trackJobs(() => [confirmCurrent(id, next.origin).catch(() => fail(id, { why: "failed" }))]);
      if (next.latest) return trackJobs(() => [serverTask({ id, origin: next.origin, latest: next.latest, anyway: rows[id]?.failure?.why === "no-hold" })]);
      return view();
    },
  };
}
