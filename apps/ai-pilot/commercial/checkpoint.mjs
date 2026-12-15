import { randomUUID } from "node:crypto";
import {
  constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync,
  realpathSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { acquireLedger, fingerprint, sync } from "../restore-guard.mjs";
import { periods, requireState as check } from "./periods.mjs";

function replace(file, value) {
  const temporary = file + "." + randomUUID();
  writeFileSync(temporary, value, { mode: 0o600, flag: "wx", flush: true });
  renameSync(temporary, file);
  sync(dirname(file));
}

function privateDirectory(path) {
  const stat = lstatSync(path);
  check(stat.isDirectory() && !(stat.mode & 0o077), "checkpoint_directory");
}

function distinct(a, b) {
  return a !== b && !a.startsWith(b + sep) && !b.startsWith(a + sep);
}

function locations(env) {
  const environment = env.PADDLE_ENVIRONMENT;
  check(["sandbox", "live"].includes(environment) && env.AI_RECOVERY_DIR, "checkpoint_configuration");
  const canonical = (path) => {
    const full = resolve(path);
    return join(realpathSync(dirname(full)), basename(full));
  };
  const backup = canonical(env.AI_RECOVERY_DIR);
  const local = canonical(env.AI_AUTHORITY);
  const file = canonical(env.AI_EXPORT);
  check(distinct(backup, local) && distinct(backup, file) && distinct(local, file), "checkpoint_locations");
  return { environment, backup, local, file, binding: join(local, "checkpoint-id") };
}

function lockBackup(paths, fresh, claiming = false) {
  const { environment, backup, binding } = paths;
  const registry = join(backup, "state.json");
  const owner = join(backup, "owner.sqlite");
  if (fresh) {
    mkdirSync(backup, { mode: 0o700 });
    sync(dirname(backup));
  }
  privateDirectory(backup);
  if (!fresh) check(lstatSync(owner).isFile(), "checkpoint_lock");
  const lock = new DatabaseSync(owner);
  try {
    // Two simultaneous claimants can both hold transient read locks while
    // opening SQLite. Let one finish, then read the latest generation under
    // the exclusive lock. A long-running owner still blocks recovery.
    if (claiming) lock.exec("PRAGMA busy_timeout=500");
    lock.exec("BEGIN EXCLUSIVE");
    const state = fresh ? null : JSON.parse(readFileSync(registry, "utf8"));
    if (!fresh) check(
      state?.version === 1 && state.environment === environment &&
      ["clean", "active", "review"].includes(state.phase) &&
      typeof state.id === "string" && /^[0-9a-f-]{36}$/.test(state.id) &&
      (state.phase === "active" || /^[0-9a-f]{64}$/.test(state.hash)),
      "checkpoint_state",
    );
    const image = (id) => join(backup, id + ".sqlite");
    const record = (phase, id, hash, previous) =>
      replace(registry, JSON.stringify({ version: 1, environment, phase, id, hash, previous }));
    const current = () => {
      const source = image(state.id);
      check(fingerprint(source) === state.hash, "checkpoint_image");
      // Check the sealed DB as well as the registry before creating a replacement.
      const db = new DatabaseSync(pathToFileURL(source).href + "?immutable=1", { readOnly: true });
      try {
        check(db.prepare("SELECT environment FROM ai_authority WHERE singleton=1").get()?.environment === environment,
          "wrong_environment");
      } finally { db.close(); }
      return source;
    };
    const matched = () => check(readFileSync(binding, "utf8") === state.id, "checkpoint_generation");
    const id = state?.phase === "active" ? state.id : randomUUID();
    const previous = state?.phase === "active" ? state.previous : state?.id;
    if (previous !== undefined) check(typeof previous === "string" &&
      /^[0-9a-f-]{36}$/.test(previous) && previous !== id, "checkpoint_state");
    function publish(live, hash, phase = "clean") {
      const destination = image(id);
      const next = destination + "." + randomUUID();
      copyFileSync(live, next, constants.COPYFILE_EXCL);
      sync(next);
      check(fingerprint(next) === hash, "checkpoint_copy");
      renameSync(next, destination);
      sync(backup);
      record(phase, id, hash);
      if (previous) {
        try { unlinkSync(image(previous)); sync(backup); }
        catch { console.error("checkpoint_retention_review"); }
      }
    }
    return { state, id, current, matched, record, publish, close: () => lock.close() };
  } catch (error) {
    lock.close();
    throw error;
  }
}

export function commercialLedger(env, command) {
  if (!env.AI_RECOVERY_DIR && env.PADDLE_ENVIRONMENT === "sandbox")
    return acquireLedger(env.AI_EXPORT, env.AI_AUTHORITY, command);
  check(["init-empty", "serve", "restore-new", "recover-interrupted"].includes(command), "checkpoint_command");
  const paths = locations(env);
  const fresh = command === "init-empty";
  const interrupted = command === "recover-interrupted";
  const vault = lockBackup(paths, fresh);
  try {
    const { state, id } = vault;
    if (!fresh) {
      check(state.phase === (interrupted ? "active" : "clean"), "checkpoint_unavailable");
      vault.matched();
      if (!interrupted) vault.current();
    }
    const authority = acquireLedger(paths.file, paths.local, command, {
      begin(hash) {
        if (!fresh && !interrupted) check(state.hash === hash, "checkpoint_generation");
        if (interrupted) return;
        replace(paths.binding, id);
        // The last clean image stays authoritative until both local markers are durable.
        vault.record("active", id, undefined, state?.id);
      },
      publish: vault.publish,
    });
    return {
      ledger: authority.ledger,
      finish() {
        try { authority.finish(); } finally { vault.close(); }
      },
    };
  } catch (error) {
    vault.close();
    throw error;
  }
}

export function pauseForRecovery(s, action, subject, detail) {
  s.ledger.tx(() => {
    const result = s.run("UPDATE ai_controls SET paused=1 WHERE scope IN ('checkout','provision','inference')");
    check(result.changes === 3, "checkpoint_controls");
    s.audit(action, subject, detail);
  });
}

export function recoveryCommand(env, command, ...args) {
  const paths = locations(env);
  const vault = lockBackup(paths, false, command === "recover-cold");
  try {
    const { state, id } = vault;
    if (command === "recovery-status") {
      check(!args.length, "checkpoint_command");
      if (state.phase !== "active") vault.current();
      return { phase: state.phase, id: state.id, commercialGo: false };
    }
    check(args[0] === state.id, "checkpoint_generation");
    if (command === "approve-recovery" && args.length === 1) {
      check(state.phase === "review", "checkpoint_unavailable");
      vault.current();
      vault.matched();
      privateDirectory(paths.local);
      check(!existsSync(join(paths.local, "active")) &&
        fingerprint(join(paths.local, "live.sqlite")) === state.hash &&
        fingerprint(paths.file) === state.hash, "checkpoint_changed");
      vault.record("clean", state.id, state.hash);
      return { phase: "clean", spendingPaused: true, commercialGo: false };
    }
    check(command === "recover-cold" && state.phase === "clean", "checkpoint_unavailable");
    check(args.length === 2 && args[1] === "old-host-isolated", "checkpoint_isolation");
    const source = vault.current();
    check(!existsSync(paths.file), "refuse_existing_ledger");
    mkdirSync(paths.local, { mode: 0o700 });
    sync(dirname(paths.local));
    replace(paths.binding, id);
    const live = join(paths.local, "live.sqlite");
    copyFileSync(source, live, constants.COPYFILE_EXCL);
    sync(live);
    check(fingerprint(live) === state.hash, "checkpoint_copy");
    replace(join(paths.local, "sha256"), state.hash);
    let pending;
    const stage = acquireLedger(paths.file, paths.local, "restore-new", {
      begin: (hash) => check(hash === state.hash, "checkpoint_changed"),
      publish: (path, hash) => { pending = hash; },
    });
    try {
      const s = periods(stage.ledger, paths.environment);
      pauseForRecovery(s, "cold_recovery", paths.environment, { previous: state.id, id });
    } finally {
      stage.finish();
    }
    vault.publish(live, pending, "review");
    return { phase: "review", id, spendingPaused: true, commercialGo: false };
  } finally {
    vault.close();
  }
}
