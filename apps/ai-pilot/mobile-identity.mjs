export const MOBILE_ASSISTANT = "Ken";
export const MOBILE_TITLE = "CEO";

export function mobileThreadLabel(task, chief) {
  if (!chief?.name || chief.id !== task.id || task.preferences?.titleMode === "manual") return task.title;
  return !task.title.trim() || (task.title === "StartupBot" && chief.name === MOBILE_ASSISTANT)
    ? chief.name : task.title;
}

export function mobileTaskPreferences(db, owner, thread) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mobile_native_task_preferences'").get()) return {};
  const row = db.prepare("SELECT value FROM mobile_native_task_preferences WHERE owner=? AND thread=?").get(owner,thread);
  return row ? JSON.parse(row.value) : {};
}

export function mobileHistoryChief(db, owner) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mobile_account_agents'").get()) {
    const chief = db.prepare("SELECT id,name FROM mobile_account_agents WHERE owner=? AND role='chief'").get(owner);
    if (chief || db.prepare("SELECT 1 FROM mobile_account_agents WHERE owner=? LIMIT 1").get(owner)) return chief;
  }
  const roots = db.prepare(`SELECT DISTINCT bot FROM mobile_native_task_groups WHERE owner=? LIMIT 2`).all(owner);
  if (roots.length !== 1) return;
  const root = db.prepare(`SELECT t.id,t.title FROM mobile_threads t
    JOIN mobile_native_task_groups g ON g.owner=t.owner AND g.thread=t.id AND g.bot=t.id
    WHERE t.owner=? AND t.id=?`).get(owner,roots[0].bot);
  if (root) return {id:root.id,name:mobileBotName(db,owner,root,mobileTaskPreferences(db,owner,root.id))};
}

export function selectedMobileTask(db, owner, botId, tasks) {
  if (tasks.length === 1) return tasks[0].shopReadOnly ? undefined : tasks[0];
  const selected = db.prepare("SELECT thread FROM mobile_native_selection WHERE owner=? AND bot=?").get(owner,botId);
  return tasks.find(t=>!t.shopReadOnly && t.id===selected?.thread) ?? tasks.find(t=>!t.shopReadOnly);
}

export function mobilePromptTitle(prompt) {
  return prompt.trim().slice(0,80).toWellFormed();
}

export function repairPromptProfiles(db) {
  const candidates = db.prepare(`SELECT a.owner,a.id,a.name,a.created,t.title,p.value FROM mobile_account_agents a
    JOIN mobile_threads t ON t.owner=a.owner AND t.id=a.id
    JOIN mobile_native_task_groups g ON g.owner=a.owner AND g.bot=a.id AND g.thread=a.id
    LEFT JOIN mobile_native_task_preferences p ON p.owner=a.owner AND p.thread=a.id
    WHERE a.role='chief' AND a.request_id IS NULL AND a.name<>?`).all(MOBILE_ASSISTANT);
  const first = db.prepare("SELECT prompt,created FROM mobile_turns WHERE owner=? AND thread=? ORDER BY created,rowid LIMIT 1");
  const repair = db.prepare("UPDATE mobile_account_agents SET name=? WHERE owner=? AND id=? AND role='chief' AND name=?");
  for (const {owner,id,name,created,title,value} of candidates) {
    let prefs;
    try { prefs = value == null ? {} : JSON.parse(value); } catch { continue; }
    if (!prefs || prefs.legacyChiefName != null || (prefs.titleMode === "manual" && title === name)) continue;
    const turn = first.get(owner,id);
    if (turn && turn.created <= created && mobilePromptTitle(turn.prompt) === name) repair.run(MOBILE_ASSISTANT,owner,id,name);
  }
}

export function createPromptThread(db, owner, thread, prompt, created) {
  db.prepare("INSERT INTO mobile_threads VALUES (?,?,?,?)").run(owner,thread,mobilePromptTitle(prompt),created);
  db.prepare("INSERT INTO mobile_native_task_preferences VALUES (?,?,?)")
    .run(owner,thread,JSON.stringify({legacyChiefName:MOBILE_ASSISTANT}));
}

export function mobileBotName(db, owner, root, preferences = root.preferences) {
  const name = preferences?.legacyChiefName ?? (preferences?.titleMode === "manual" ? null : root.title);
  if (!name?.trim() || name === "StartupBot" || name === MOBILE_ASSISTANT) return MOBILE_ASSISTANT;
  if (preferences?.legacyChiefName != null) return name;
  const first = db.prepare("SELECT prompt FROM mobile_turns WHERE owner=? AND thread=? ORDER BY created,rowid LIMIT 1")
    .get(owner,root.id);
  return first && mobilePromptTitle(first.prompt) === name ? MOBILE_ASSISTANT : name;
}
