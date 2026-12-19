// Modified for StartupBot.
// Security: every member reads "only you, not Acme's admins", and a Team Cloud's export is its Owner's. So the export leaves
// out what is one member's alone, decided from the records of who opened each conversation, never from a line's text.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { parseHeldEvents, type HeldEvent } from "./app-trigger-file.ts";
import { isLayerId, layerAudience } from "./audience.ts";
import { CLOUD_NOBODY_KEY, CLOUD_OUTSIDE_KEY } from "./cloud-sharing.ts";
import { readRegistryFolder, type RegistryFolder, type RegistryPart } from "./registry-folder.ts";
import { routineHome } from "./routine-home.ts";
import { THREAD_PURGES_TABLE } from "./thread-purges.ts";

const PERSON = /^p_[\w-]{22}$/;
const MARKERS: ReadonlySet<string> = new Set([CLOUD_NOBODY_KEY, CLOUD_OUTSIDE_KEY]);
const IN_CHUNK = 500;

export interface TeamPrivacy {
  /** The conversations that are one member's alone. */
  threads: ReadonlySet<string>;
  /** Each member's own MausBot: everything of it is theirs. */
  bots: ReadonlySet<string>;
  /** Files in attachments/ only those conversations, or a member's unsent uploads, use. */
  attachments: ReadonlySet<string>;
}

type Row = Record<string, unknown>;
const record = (value: unknown): value is Row => value !== null && typeof value === "object" && !Array.isArray(value);
function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter(record) : []);
/** A registry part's records; a part missing or damaged reads as none. */
function roster(registry: RegistryFolder, part: RegistryPart): unknown {
  try { return registry.records(part); } catch { return null; }
}
const ownBot = (bot: Row): boolean => record(bot.defaultBot) && typeof bot.defaultBot.person === "string" && bot.defaultBot.person.trim() !== "";

/** What a Team Cloud's export must leave out; null anywhere else, where nothing is left out. */
export function teamPrivateThreads(files: { starters: string; registry: RegistryFolder }, env: NodeJS.ProcessEnv = process.env): TeamPrivacy | null {
  if (env.OMB_CLOUD_ROLE !== "team") return null;
  const rooms = new Set<string>();
  for (const group of rows(roster(files.registry, "rooms"))) {
    if (typeof group.threadId === "string") rooms.add(group.threadId);
    for (const task of rows(group.tasks)) if (typeof task.threadId === "string") rooms.add(task.threadId);
  }
  const threads = new Set<string>();
  const starters = readJson(files.starters);
  for (const [threadId, person] of Object.entries(record(starters) ? starters : {})) {
    if (typeof person === "string" && PERSON.test(person) && !MARKERS.has(person) && !rooms.has(threadId)) threads.add(threadId);
  }
  const bots = new Set<string>();
  for (const bot of rows(roster(files.registry, "bots"))) {
    if (!ownBot(bot) || typeof bot.id !== "string") continue;
    bots.add(bot.id);
    if (typeof bot.threadId === "string") threads.add(bot.threadId);
    for (const task of rows(bot.tasks)) if (typeof task.threadId === "string") threads.add(task.threadId);
  }
  return { threads, bots, attachments: new Set() };
}

const memberLayer = (id: string): boolean => isLayerId(id) && layerAudience(id).startsWith("member:");

/** A path in the data folder that is one member's: their folder under people/, their inbox, a file only their chats use,
 * or anything named for one of their conversations, their layers or their own bot, wherever it is kept. Every bot's Data
 * tables too: a bot has one database whatever chat a table was loaded in, and it does not record which. */
export function omittedAsTeamPrivate(path: string, privacy: TeamPrivacy): boolean {
  if (/^(?:people(?:\/|$)|person-inbox\.json)/.test(path)) return true;
  if (/^bots\/[^/]+\/data\.duckdb(?:\.wal)?$/.test(path)) return true;
  // A kept copy of an upload (attachment-originals.ts) is as private as the upload.
  const attachment = /^(?:attachments|attachment-originals)\/([^/]+)$/.exec(path)?.[1];
  if (attachment && /^\.openmaus-upload-.*\.partial$/i.test(attachment)) return true;
  if (attachment && privacy.attachments.has(attachment)) return true;
  return path.split("/").some((part) => {
    const name = part.replace(/\.[^-]*$/, "");
    return memberLayer(name) || privacy.bots.has(name) || privacy.threads.has(name);
  });
}

/** bots.json without members' own bots and without the private conversations' tasks. */
export function withoutTeamPrivate(bots: unknown, privacy: TeamPrivacy): unknown {
  if (!Array.isArray(bots)) return bots;
  return bots.filter((bot) => !(record(bot) && typeof bot.id === "string" && privacy.bots.has(bot.id))).map((bot) => (record(bot) && Array.isArray(bot.tasks)
    ? { ...bot, tasks: bot.tasks.filter((task) => !(record(task) && typeof task.threadId === "string" && privacy.threads.has(task.threadId))) }
    : bot));
}

/** routines.json without the routines that live in a member's private chat (routine-home.ts) and without any run that
 * names a private conversation: a run carries its prompt and what it wrote. `bots` is bots.json, as stored. */
export function routinesWithoutTeamPrivate(value: unknown, bots: unknown, privacy: TeamPrivacy): unknown {
  if (!record(value)) return value;
  const tasks = new Map<string, { title: string; askedAt?: number }>();
  for (const bot of rows(bots)) for (const task of rows(bot.tasks)) {
    if (typeof task.threadId === "string" && typeof task.title === "string") tasks.set(task.threadId, { title: task.title, ...(typeof task.askedAt === "number" ? { askedAt: task.askedAt } : {}) });
  }
  const privateTo = (threadId: string) => (privacy.threads.has(threadId) ? threadId : null);
  const names = (row: Row, keys: readonly string[]) => keys.some((key) => typeof row[key] === "string" && privacy.threads.has(row[key] as string));
  const routines = rows(value.routines).filter((routine) => !privacy.bots.has(String(routine.botId)) && routineHome(routine, { privateTo, task: (_bot, threadId) => tasks.get(threadId) }) === null);
  const kept = new Set(routines.map((routine) => routine.id));
  const runs = rows(value.runs).filter((run) => kept.has(run.routineId) && !names(run, ["threadId", "resultsThreadId", "sourceThreadId", "executionThreadId"]));
  return { ...value, ...(Array.isArray(value.routines) ? { routines } : {}), ...(Array.isArray(value.runs) ? { runs } : {}) };
}

function chunks(ids: readonly string[]): string[][] {
  const out: string[][] = [];
  for (let at = 0; at < ids.length; at += IN_CHUNK) out.push(ids.slice(at, at + IN_CHUNK));
  return out;
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

function deleteWhereIn(db: DatabaseSync, table: string, column: string, ids: readonly string[]): void {
  if (!hasTable(db, table)) return;
  for (const chunk of chunks(ids)) db.prepare(`DELETE FROM ${table} WHERE ${column} IN (${chunk.map(() => "?").join(", ")})`).run(...chunk);
}

function selectWhereIn(db: DatabaseSync, table: string, select: string, column: string, ids: readonly string[]): string[] {
  if (!hasTable(db, table)) return [];
  const found: string[] = [];
  for (const chunk of chunks(ids)) {
    for (const row of db.prepare(`SELECT ${select} AS id FROM ${table} WHERE ${column} IN (${chunk.map(() => "?").join(", ")})`).all(...chunk)) {
      if (typeof row.id === "string") found.push(row.id);
    }
  }
  return found;
}

/** A snapshot database with the private conversations' rows gone, then rebuilt so neither a search index nor a freed page
 * still holds their words. Only ever a snapshot copy, never the live database. */
function strip(file: string, remove: (db: DatabaseSync) => void): void {
  if (!existsSync(file)) return;
  const db = new DatabaseSync(file);
  try {
    db.exec("BEGIN");
    try { remove(db); db.exec("COMMIT"); } catch (error) { db.exec("ROLLBACK"); throw error; }
    for (const index of ["messages_fts", "memory_fts"]) if (hasTable(db, index)) db.exec(`INSERT INTO ${index}(${index}) VALUES('rebuild')`);
    db.exec("VACUUM");
  } finally {
    db.close();
  }
}

const ATTACHMENT = /attachments(?:\/|\\)+([A-Za-z0-9][\w.-]{0,200})/g;
const attachmentsIn = (text: string): string[] => [...text.matchAll(ATTACHMENT)].map((match) => match[1]!);

const uploadNames = (value: unknown): string[] => (Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : []);

function uploadedByMembers(root: string): string[] {
  const people = join(root, "people");
  if (!existsSync(people)) return [];
  return readdirSync(people).flatMap((person) => uploadNames(readJson(join(people, person, "uploads.json"))));
}

/** A member's file stays only if something the team keeps uses it: a line left in the snapshot, or a bot's or room's picture.
 * The registry is searched as text with its threads inline, wherever they are kept. */
export function teamPrivateAttachments(root: string, messages: string, privacy: TeamPrivacy): ReadonlySet<string> {
  const candidates = new Set(uploadedByMembers(root));
  const kept = new Set<string>();
  const evidenceFiles = new Set<string>();
  const registry = readRegistryFolder(root);
  for (const part of ["bots", "rooms"] as const) {
    try { for (const name of attachmentsIn(registry.text(part))) kept.add(name); } catch { /* none yet */ }
  }
  if (existsSync(messages)) {
    const db = new DatabaseSync(messages, { readOnly: true });
    try {
      if (hasTable(db, "work_bot_upload_owners")) {
        const ids = db.prepare("SELECT upload_id FROM work_bot_upload_owners").all().map(row => String(row.upload_id).toLowerCase());
        if (ids.some(id => !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))) throw new Error("Cannot determine private upload ownership");
        const uploadIds = new Set(ids), directory = join(root, "attachments");
        if (existsSync(directory)) for (const name of readdirSync(directory)) {
          const normalized = name.toLowerCase();
          const id = normalized.startsWith(".openmaus-upload-") ? normalized.slice(17, 53) : normalized.slice(0, 36);
          if (uploadIds.has(id) && (normalized.startsWith(`${id}.`) || normalized.startsWith(`.openmaus-upload-${id}-`))) { candidates.add(name); evidenceFiles.add(name); }
        }
      }
      for (const row of db.prepare("SELECT thread_id AS thread, json FROM messages").all()) {
        const names = attachmentsIn(String(row.json));
        for (const name of names) (privacy.threads.has(String(row.thread)) ? candidates : kept).add(name);
      }
    } finally { db.close(); }
  }
  return new Set([...candidates].filter((name) => evidenceFiles.has(name) || !kept.has(name)));
}

/** The snapshot copies of the message and runtime databases, without the private conversations. */
export function stripTeamPrivate(snapshot: { messages: string; runtime: string }, privacy: TeamPrivacy): void {
  const threads = [...privacy.threads];
  strip(snapshot.messages, (db) => {
    for (const table of ["work_bot_upload_receipts", "work_bot_upload_reservations", "work_bot_upload_owners", "work_bot_message_upload_sets"]) if (hasTable(db, table)) db.exec(`DELETE FROM ${table}`);
    for (const table of ["messages", "thread_state", "chat_followups", "notification_log", "retained_chat_docs", THREAD_PURGES_TABLE]) deleteWhereIn(db, table, "thread_id", threads);
    deleteWhereIn(db, "report_sections", "thread_id", threads);
    deleteWhereIn(db, "report_sections", "source_thread", threads);
    if (hasTable(db, "messages")) {
      for (const [field, ids] of [["threadId", threads], ["botId", [...privacy.bots]]] as const) {
        for (const chunk of chunks(ids)) {
          const slots = chunk.map(() => "?").join(", ");
          const paths = field === "threadId" ? ["$.workBotRouting.targetThreadId", "$.workBotHandoffSource.threadId"] : ["$.workBotRouting.sourceBotId", "$.workBotRouting.targetBotId", "$.workBotHandoffSource.botId"];
          for (const path of paths) {
            const property = path.startsWith("$.workBotRouting") ? "$.workBotRouting" : "$.workBotHandoffSource";
            db.prepare(`UPDATE messages SET json = json_remove(json, '${property}') WHERE json_extract(json, '${path}') IN (${slots})`).run(...chunk);
          }
        }
      }
    }
    for (const column of ["source_thread_id", "target_thread_id"]) deleteWhereIn(db, "work_bot_links", column, threads);
    for (const column of ["source_bot_id", "target_bot_id"]) deleteWhereIn(db, "work_bot_links", column, [...privacy.bots]);
    // A tool's saved answer, kept only so a retried call repeats it: nothing says whose chat it came from.
    if (hasTable(db, "command_receipts")) db.exec("DELETE FROM command_receipts");
    if (!hasTable(db, "memory_files")) return;
    const indexed = db.prepare("SELECT DISTINCT bot_id AS id FROM memory_files").all().map((row) => String(row.id));
    deleteWhereIn(db, "memory_files", "bot_id", indexed.filter((id) => memberLayer(id) || privacy.bots.has(id)));
  });
  strip(snapshot.runtime, (db) => {
    const assignments = [...new Set([
      ...selectWhereIn(db, "assignments", "id", "requester_thread_id", threads),
      ...selectWhereIn(db, "assignments", "id", "assignee_thread_id", threads),
    ])];
    deleteWhereIn(db, "assignment_events", "assignment_id", assignments);
    deleteWhereIn(db, "inbox", "assignment_id", assignments);
    deleteWhereIn(db, "inbox", "owner_thread_id", threads);
    deleteWhereIn(db, "assignments", "id", assignments);
  });
}

export const TEAM_PRIVATE_NOTE = "Members' private chats are theirs alone and are not in this export: their conversations, what bots remember from them, their own StartupBot and their About you stay out, and so do the bots' Data tables, which don't record whose chat loaded them.";

export function teamAppEventLedger(main: unknown, sidecar: unknown, privacy: Pick<TeamPrivacy, "bots" | "threads">): unknown {
  const blocked = "Workspace backup cannot safely include held app events or format 2 receipts. Keep a protected copy of the closed data folder instead.";
  if (main === undefined && sidecar === undefined) return undefined;
  if (!record(main)) throw new Error(blocked);
  const ledger = main;
  const ids = Object.hasOwn(ledger, "heldEvents") ? ledger.heldEvents : [];
  if (!Array.isArray(ids) || ids.some(id => typeof id !== "string")) throw new Error(blocked);
  const held = new Map<string, HeldEvent>();
  if (sidecar !== undefined) {
    try { parseHeldEvents(sidecar, held); } catch { throw new Error(blocked); }
  }
  if (held.size !== ids.length || new Set(ids).size !== ids.length || ids.some(id => !held.has(id))) throw new Error(blocked);
  if (held.size || ledger.version === 2) throw new Error(blocked);
  if (privacy.bots.size || privacy.threads.size) {
    for (const field of ["triggers", "deleted", "bindingOwners", "attempts"]) {
      const value = ledger[field];
      if (value !== undefined && (!Array.isArray(value) || rows(value).length !== value.length)) throw new Error("Team backup cannot safely identify app automation owners.");
    }
    if (rows(ledger.deleted).some(entry => !record(entry.trigger))) throw new Error("Team backup cannot safely identify app automation owners.");
    const definitions = [...rows(ledger.triggers), ...rows(ledger.deleted).map(entry => entry.trigger).filter(record)];
    if (definitions.some(trigger => typeof trigger.botId !== "string" || privacy.bots.has(trigger.botId) || (trigger.sourceThreadId !== undefined && (typeof trigger.sourceThreadId !== "string" || privacy.threads.has(trigger.sourceThreadId)))) ||
        rows(ledger.bindingOwners).some(owner => typeof owner.botId !== "string" || privacy.bots.has(owner.botId))) throw new Error("Team backup cannot safely include private app automation definitions.");
    const known = new Set(definitions.map(trigger => trigger.id).filter((id): id is string => typeof id === "string"));
    if (rows(ledger.attempts).some(attempt => typeof attempt.triggerId !== "string" || !known.has(attempt.triggerId))) throw new Error("Team backup cannot safely identify app event attempt owners.");
  }
  return ledger;
}

export function teamAttachmentInventory(root: string): Map<string, string> {
  const directory = join(root, "attachments");
  if (!existsSync(directory)) return new Map();
  const parent = lstatSync(directory, { bigint: true });
  if (!parent.isDirectory()) throw new Error("The attachment folder changed during backup. Stop its writers and retry.");
  const inventory = new Map<string, string>();
  inventory.set("", `${parent.dev}:${parent.ino}`);
  const collect = (path: string, prefix = "") => {
    for (const name of readdirSync(path)) {
      const relativeName = prefix ? `${prefix}/${name}` : name, child = join(path, name);
      const info = lstatSync(child, { bigint: true });
      inventory.set(relativeName, `${info.dev}:${info.ino}:${info.mode}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`);
      if (info.isDirectory()) collect(child, relativeName);
    }
  };
  collect(directory);
  return inventory;
}

export function assertTeamAttachmentInventory(root: string, expected: ReadonlyMap<string, string>): void {
  const current = teamAttachmentInventory(root);
  if (current.size !== expected.size || [...expected].some(([name, value]) => current.get(name) !== value)) throw new Error("The attachment folder changed during backup. Stop its writers and retry.");
}

export function readPrivateTeamAppEvents(root: string, privacy: TeamPrivacy, read: (path: string) => unknown) {
  return teamAppEventLedger(read(join(root, "app-triggers.json")), read(join(root, "app-triggers.json.held")), privacy);
}
