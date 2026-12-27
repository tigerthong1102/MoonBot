// Modified for StartupBot.
import { lstatSync, readdirSync, readlinkSync, realpathSync, type Stats } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseStoredConfig } from "./config.ts";
import { inSecretFolder } from "./secret-folder.ts";

export const WAITS_FILE = "waits.json";
export const EXCLUDED = new Set([ // exported so a test can add a name that a later release excludes
  ".backups", "tools", "browser", "agent-browser-profiles", "cache", ".cache", "tmp", ".tmp", "dist-native", "tunnel-runtime", "evidence",
  ".openmausbot-server-child", "environment-id", "sessions.json", "tunnel-account.json",
  "team-computers.json", "ai-twin", "instruction-drafts",
  // Slack messages a Cloud took from the Admin (team-slack.ts): this machine's own, of no use anywhere else.
  "team-slack-messages.json",
  "openmausbot-server.lease", "box-create-requests.lock", "messages.db-wal", "messages.db-shm",
  "runtime.db-wal", "runtime.db-shm", "registry.db", "registry.db-wal", "registry.db-shm", "registry.db-journal", "registry.generation", "registry-history.json", "bots.before-rows.json", "groups.before-rows.json", "registry-backups", // thread rows and their copies (workspace-backup-policy.ts threadRowsFile)
  "decider-log",
  "cloud-owner.json", "cloud-limits.json", // this Cloud's owner, and the limits its Admin set for it (host/cloud-turn-cap.ts)
  "sync",
  // "Also use my Claude Code skills": a link to the person's own ~/.claude/skills, made again on each turn.
  "claude-user-skills",
  // The bot box's live sockets and seccomp filter (bot-box/box.ts), made again each time the server starts.
  "box",
  // This machine's own, made again as it is used: the processes its servers started (engine-records.ts), stopped by its next start, the port it bound (listen-url.ts), engines started ahead (engine-prestart-saved.ts, prepared-threads.ts) and cached tool lists (mcp-list-cache.ts).
  "engine-runs", "listen-url.json", "engine-launches.json", "prepared-threads.json", "mcp-lists",
  // Deleted and idle conversations' dependency trees on their way out, what the orphan sweep has seen on this disk and
  // what the idle reclaim shed (host/conversation-folder-cleanup.ts, host/orphan-sweep.ts, host/idle-reclaim.ts).
  ".removing", "orphan-sweep.json", "idle-reclaim.json",
  // A Team Cloud's engine homes (engine-homes/layout.ts): CLI login homes, each audience's own transcripts and the held
  // folder, which no admin reads.
  "engine-homes",
  WAITS_FILE,
  // The data folder's format marker (data-format.ts) describes the folder it is in. Carried into a server older than the
  // one that wrote it, it would stop that server on every start; the destination keeps its own.
  "data-format.json",
  // The doctor's copies of what it repaired, and the version it last ran for (doctor/backup.ts, doctor/start.ts): this
  // folder's own history, and copies of files a backup already holds.
  "doctor-backups", "doctor-state.json",
  // A Cloud server's database copies for its own backup of the volume (cloud-backup-stage.ts), removed when it is packed.
  "backup-stage",
]);

export const EXCLUSION_NOTES = [
  "Device pairing, server identity, live leases and runtime files (existing destination identities are preserved).",
  "Saved credentials, provider and MCP connections, managed provider login homes and browser login profiles are not transferred. Destination connections are preserved; reconnect on a new device.",
  "Restored bots need approval to use shared mailboxes. Existing phone number reservations stay on this device. Review the number pool before assigning new numbers.",
  "Downloaded tools and caches (they can be installed again), and recorded browser step screenshots (export them from a conversation to keep them).",
  "Installed dependency folders (node_modules, Python virtual environments), Python bytecode caches, browser profiles, symbolic links inside conversation work folders, and links in bot folders to missing or external targets. Reinstall or recreate them in the project.",
  "External project folders, CLI login homes, browser session homes, OS keychains, companion devices and other servers.",
  "VM/container disk layers and remote cloud data; durable files inside this workspace are included.",
  "Private bot configuration drafts, their test questions and paused workflow runs stay on the original server.",
  "Waits bots set up: they end within a week, so ask the bot again after restoring.",
];
export const RESTORE_WARNING = "Restoring pauses routines, webhooks and calendar calls, ends every wait, and does not resume pending delegations, queued chat messages or queued runs. Definitions and historical receipts are retained; review before enabling them again.";

// Connection sections stay on the destination whole: a restored URL must never redirect an API key kept from that device.
const PORTABLE_CONFIG_KEYS = [
  "profile", "language", "budgets", "billing", "rooms", "threads",
  "localVm", "features", "browserProfiles",
] as const;

export function portableWorkspaceConfig(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid workspace configuration in backup.");
  const config = parseStoredConfig(value as Parameters<typeof parseStoredConfig>[0]);
  return {
    ...Object.fromEntries(PORTABLE_CONFIG_KEYS.filter((key) => config[key] !== undefined).map((key) => [key, config[key]])),
    ...(config.threadTitles?.followUp === undefined ? {} : { threadTitles: { followUp: config.threadTitles.followUp } }),
  };
}

// Computer sharing opens routes and a desktop connector here: a restore never turns it on or off.
const DESTINATION_FEATURES = ["sharedComputers"] as const;

export function restoredWorkspaceConfig(portable: unknown, destination: unknown): Record<string, unknown> {
  if (!destination || typeof destination !== "object" || Array.isArray(destination)) throw new Error("Invalid destination workspace configuration; connections were not changed.");
  const merged = { ...destination } as Record<string, unknown>;
  for (const key of PORTABLE_CONFIG_KEYS) delete merged[key];
  delete merged.threadTitles;
  const restored = { ...merged, ...portableWorkspaceConfig(portable) };
  const model = (destination as { threadTitles?: { model?: unknown } }).threadTitles?.model;
  if (model !== undefined) restored.threadTitles = { ...(restored.threadTitles as object | undefined), model };
  const own = (destination as { features?: Record<string, unknown> }).features ?? {};
  const features: Record<string, unknown> = { ...(restored.features as Record<string, unknown> | undefined) };
  for (const key of DESTINATION_FEATURES) {
    delete features[key];
    if (own[key] !== undefined) features[key] = own[key];
  }
  if (Object.keys(features).length) restored.features = features;
  else delete restored.features;
  return restored;
}

// An older archive may include these files. Installing them could expose passwords or recycle a bot's number.
export function destinationMessagingPath(path: string): boolean {
  return /^(?:email\.json\.enc|email-key)(?:$|\.\d+\.[0-9a-f-]+\.tmp$)/i.test(path) ||
    /^texting-lines\.sqlite(?:-wal|-shm|-journal)?$/i.test(path);
}

/** The thread rows (docs/design/threads-in-sqlite.md): registry.db, its WAL, shared memory and journal, the evidence file
 * registry.generation, and the copies kept of the registry (bots.before-rows.json, groups.before-rows.json,
 * registry-backups/, and what setAsideRegistryCopy names), named by the top folder entry of a path. A backup never carries
 * them (EXCLUDED): bots.json and groups.json hold every thread, and the team-private filter rewrites only those. One that
 * does (made by 0.1.195 or 0.1.196 on a folder a later release used) is restored without them, never refused for them,
 * and a restore moves the destination's own into its safety copy instead of keeping them beside the restored threads. */
export const threadRowsFile = (path: string): boolean => {
  const top = path.split("/")[0]!;
  return /^(?:registry\.db(?:-wal|-shm|-journal)?|registry\.generation|registry-history\.json|registry-stop\.json|bots\.before-rows\.json|groups\.before-rows\.json|registry-backups)$/i.test(top) || setAsideRegistryCopy(top);
};

// The registry writer can rename this file between directory listing and lstat.
const registryHistoryWrite = /^registry-history\.json\.[1-9]\d*\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/i;

/** A copy the server sets aside of a registry file it would not use (an unaccepted file, a damaged database), and what
 * a recovery choice replaced (`….aside-<time>`: the database with its log and shared memory, the generation file, a
 * registry file; registry-aside.ts), by name prefix. */
export const setAsideRegistryCopy = (name: string): boolean => registryHistoryWrite.test(name) ||
  /^(?:bots\.json\.unaccepted-|groups\.json\.unaccepted-|registry\.db\.damaged-|(?:bots\.json|groups\.json|registry\.db|registry\.generation)\.aside-|(?:bots\.json|groups\.json|registry\.db)\.placing-)/i.test(name);

export function excludedWorkspaceAuthPath(path: string): boolean {
  if (inSecretFolder(path) || /(?:^|\/)\.startupbot-qualification(?:\/|$)/i.test(path)) return true;
  if (/^command-allowlist\.json(?:$|\.\d+\.[0-9a-f-]+\.tmp$)/.test(path)) return true;
  if (/^mcp-oauth\.json(?:$|\.\d+\.[0-9a-f-]+\.tmp$)/.test(path)) return true;
  // A "Sign in with Boat" connection kept by an app run from source: like the pasted key, it never leaves this computer.
  if (/^boat-sign-in\.json(?:$|\.\d+\.[0-9a-f-]+\.tmp$)/.test(path)) return true;
  // Bot API keys saved for teammates on other servers stay on the server they were saved on, like any other credential.
  if (/^remote-teammates\.json(?:$|\.\d+\.[0-9a-f-]+\.tmp$)/.test(path)) return true;
  // Saved website logins and their key never leave the computer they were saved on, nor does the key sealing webhook secrets
  // or the Grok Bot connector's key.
  if (/^(?:logins\.json\.enc|member-secrets\.json\.enc|logins-key|webhook-key|grok-connector-key)(?:$|\.\d+\.[0-9a-f-]+\.tmp$)/.test(path)) return true;
  // A mailbox's sealed store and the key beside it: together they would restore its passwords in the clear.
  if (destinationMessagingPath(path)) return true;
  // A Cloud home's connected-apps installation: its connected accounts belong to it, so a copy would share them.
  if (/^connected-apps-installation\.json(?:$|\.\d+\.[0-9a-f-]+\.tmp$)/.test(path)) return true;
  // A Team Cloud's kept rules: a restored Cloud asks the Admin for the ones in force now.
  if (/^team-policy\.json(?:$|\.\d+\.[0-9a-f-]+\.tmp$)/.test(path)) return true;
  // A Team Cloud member's own installation, keys and sign-ins: theirs, never in the team's backup.
  if (/^people-connections(?:\/|$)/.test(path)) return true;
  // GitHub sign-ins (github/sign-in.ts): each holds its token in plain text for GitHub CLI, and stays on this server.
  if (/^github(?:\/|$)/.test(path)) return true;
  // A dated copy of the settings file, and the copy of one that could not be understood: they hold the credentials
  // the settings file holds, so they never leave the computer they were taken on.
  if (/^config\.json\.(?:bak\.\d{8}-\d{6}(?:-\d+)?|unreadable-[0-9a-f]{12})(?:\.\d+\.[0-9a-f-]+\.tmp)?$/.test(path)) return true;
  return /^(?:(?:providers|caddy|chrome-profile|\.agent-browser)(?:\/|$)|workspace-credentials\.json$|external-runtimes\.json$|browser-engine-key$)/.test(path) ||
    /^(?:config\.json|webhooks\.json|workspace-credentials\.json|external-runtimes\.json|browser-engine-key|sessions\.json|tunnel-account\.json)\.\d+(?:\.[0-9a-f-]+)?\.tmp$/.test(path) ||
    /^(?:vm-home|vm-homes\/[^/]+)\/\.browser-profiles(?:\/|$)/.test(path);
}

export function redownloadedOrgLibraryPath(path: string): boolean {
  return /^org-library\/(?:catalog\.json(?:\.[0-9a-f-]{36}\.tmp)?$|blobs(?:\/|$))/.test(path);
}

export function ephemeralWorkspaceTokenPath(path: string): boolean {
  // Checkpoints carry single-use approvals and private resolved inputs.
  return /^(?:hook-tokens(?:\/|$)|skill-burger-runs(?:\/|$)|sessions\.json\.open$)/i.test(path) ||
    /^(?:email-restored\.json|texting-lines\.sqlite\.review-required)(?:\/|$)/i.test(path);
}

/** DuckDB's spill folder for a bot's Data tables: scratch space for one query, emptied when the database closes. The
 * database itself (data.duckdb) goes, taken at rest (workspace-backup-databases.ts). */
export function dataEngineSpillPath(path: string): boolean {
  return /^bots\/[^/]+\/data-tmp(?:\/|$)/.test(path);
}

/** Read the link text, never follow it. A link points at the bot's own skill, or at the same-named skill brought in
 * from this computer (imported-skills.ts), which the backup carries. */
export function managedTaskSkillLink(source: string, path: string, roots: string[]): boolean {
  const match = /^task-workspaces\/([^/]+)\/[^/]+\/\.(?:claude|agents|grok)\/skills\/([^/]+)$/.exec(path);
  if (!match) return false;
  let target: string;
  try { target = resolve(dirname(source), readlinkSync(source).replace(/^\\\\\?\\/, "")); } catch { return false; }
  return roots.some((root) => {
    const rel = relative(join(root, "workspaces", match[1], "skills"), target);
    return (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) || relative(join(root, "imported-skills", match[2]), target) === "";
  });
}

/** A folder a project installs and can install again, never carried: node_modules, and a Python virtual environment (any
 * folder holding pyvenv.cfg, as `python -m venv`, virtualenv, uv and Poetry make them), whose bin/python links to the
 * Python it was made with, outside the workspace. Either may itself be a link. */
export function installedDependencyFolder(source: string, name: string, stat: Stats): boolean {
  if (!stat.isDirectory() && !stat.isSymbolicLink()) return false;
  if (name === "node_modules") return true;
  try { return lstatSync(join(source, "pyvenv.cfg")).isFile(); } catch { return false; }
}

/** A Chromium browser's own profile folder (it holds "Local State"), as a bot's project may keep one: its sign-ins and
 * cookies stay on the computer they were made on, as the app's own browser profiles do, and its caches are large. */
export function browserProfileFolder(source: string, stat: Stats): boolean {
  if (!stat.isDirectory()) return false;
  try { return lstatSync(join(source, "Local State")).isFile(); } catch { return false; }
}

/** Up to three of `paths`, for a note that names what was left out. */
export const examplePaths = (paths: readonly string[]): string => `${paths.slice(0, 3).join(", ")}${paths.length > 3 ? ", …" : ""}`;

/** Python's bytecode cache, written again the next time the code runs. */
export const bytecodeCache = (name: string, stat: Stats): boolean => name === "__pycache__" && (stat.isDirectory() || stat.isSymbolicLink());

/** `path` relative to `folder`, or undefined when it is not inside it. */
export function pathUnder(folder: string, path: string): string | undefined {
  const rel = relative(folder, path);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? undefined : rel;
}

/** A top-level item of the data folder that links to another place (a folder moved to another drive, a Windows
 * junction): the backup follows it, and what is under its target counts as under its name. */
export type FollowedTopLevelLink = { name: string; target: string };

/** Where `target` is in the data folder `root`, also through a followed top-level link; undefined when outside both. */
export function dataRelativePath(root: string, followed: readonly FollowedTopLevelLink[], target: string): string | undefined {
  return dataRelativePaths(root, followed, target, false)[0];
}

/** Every path under which the data folder `root` carries `target`: its own path, its path under each followed top-level
 * link that holds it, and, with `linksInside`, the name of each followed link that points inside it. */
export function dataRelativePaths(root: string, followed: readonly FollowedTopLevelLink[], target: string, linksInside: boolean): string[] {
  const own = pathUnder(root, target);
  const paths = own === undefined ? [] : [own];
  for (const link of followed) {
    const inside = pathUnder(link.target, target);
    if (inside !== undefined) paths.push(inside ? join(link.name, inside) : link.name);
    else if (linksInside && pathUnder(target, link.target) !== undefined) paths.push(link.name);
  }
  return paths;
}

/** True when a new top-level link points at or above a place already followed, which would carry it twice. */
export function carriedTwice(followed: readonly FollowedTopLevelLink[], target: string): boolean {
  return followed.some((link) => pathUnder(target, link.target) !== undefined);
}

export function runtimeWriteTemp(name: string): boolean {
  return /^(?:engine-launches|prepared-threads|registry-history)\.json\.\d+\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/.test(name)
    || /^listen-url\.json\.\d+\.tmp$/.test(name);
}

export function backupEntryStat(source: string, path: string): Stats | undefined {
  if (!runtimeWriteTemp(path)) return lstatSync(source);
  const entry = lstatSync(source, { throwIfNoEntry: false });
  return entry?.isFile() ? undefined : entry;
}

/** The top-level items of the data folder `root` (its real path) that link to a place outside it, as the backup follows
 * them. Read before the walk, so a link into one of them is judged the same whatever the names sort like. A dangling
 * link, or one to a folder holding `root`, is left out here; the backup itself refuses both. */
export function topLevelLinksOut(root: string): FollowedTopLevelLink[] {
  const links: FollowedTopLevelLink[] = [];
  for (const name of readdirSync(root)) {
    const source = join(root, name);
    if (!backupEntryStat(source, name)?.isSymbolicLink()) continue;
    let target: string;
    try { target = realpathSync(source); } catch { continue; }
    if (pathUnder(root, target) === undefined && pathUnder(target, root) === undefined) links.push({ name, target });
  }
  return links;
}
