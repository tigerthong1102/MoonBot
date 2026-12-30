import { MOBILE_ASSISTANT, MOBILE_TITLE, mobileBotName, mobileHistoryChief, mobilePromptTitle, mobileTaskPreferences, mobileThreadLabel, repairPromptProfiles, selectedMobileTask } from "./mobile-identity.mjs";
import { freshLook } from "../../server/bot-look.ts";
import { isAnimalBody } from "../../shared/bot-body.ts";
import { randomUUID } from "node:crypto";
import { nativeUnread } from "./native-unread.mjs";
import { nativeLive } from "./native-live.mjs";
import { choiceRequestId, nativeHistory } from "./native-history.mjs";
import { Fault } from "./ledger.mjs";
import { GROUP_CONSENT_VERSION, installGroupAuthority, groupThread as isAccountGroupThread } from "./native-group-authority.mjs";

export function nativePath(path) {
  return path === "/.well-known/openmausbot/environment" || path?.startsWith("/api/");
}

const threadRoute = /^\/api\/(bots|threads)\/([\da-fA-F-]{36})\/(read|messages|tasks|respond|export|interrupt|model)(?:\/([\da-fA-F-]{36}))?$/;
const nativeResponseBytes = 64 * 1024 * 1024;
const fleetTranscriptBytes = 8 * 1024 * 1024;
const legacyGroupMemberLimit = 12;

export function nativeChat(ledger, lists, origin, historyGeneration, models, personalBinding, metadataPreview = false, conversationEnabled = false) {
  const { db } = ledger;
  const transaction = work => db.isTransaction ? work() : ledger.tx(work);
  const environment = { label:"StartupBot", platform:"cloud", environmentId:"startupbot-mobile:" + origin };
  const live = nativeLive(historyGeneration);
  const { changed, startTurn } = live;
  db.exec(`
    CREATE TABLE IF NOT EXISTS mobile_account_agents(
      owner TEXT NOT NULL,id TEXT NOT NULL,name TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('chief','agent')),
      created INTEGER NOT NULL,request_id TEXT,PRIMARY KEY(owner,id),UNIQUE(owner,request_id));
    CREATE UNIQUE INDEX IF NOT EXISTS mobile_account_one_chief ON mobile_account_agents(owner) WHERE role='chief';
    CREATE TABLE IF NOT EXISTS mobile_agent_batches(
      owner TEXT NOT NULL,request_id TEXT NOT NULL,chief TEXT NOT NULL,generation INTEGER NOT NULL,
      size INTEGER NOT NULL,mascot TEXT,PRIMARY KEY(owner,request_id),
      FOREIGN KEY(owner,chief) REFERENCES mobile_account_agents(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_agent_looks(
      owner TEXT NOT NULL,agent TEXT NOT NULL,color TEXT NOT NULL,mascotBody TEXT NOT NULL,
      PRIMARY KEY(owner,agent),
      FOREIGN KEY(owner,agent) REFERENCES mobile_account_agents(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_account_groups(
      owner TEXT NOT NULL,id TEXT NOT NULL,name TEXT NOT NULL,created INTEGER NOT NULL,request_id TEXT NOT NULL,
      PRIMARY KEY(owner,id),UNIQUE(owner,request_id));
    CREATE TABLE IF NOT EXISTS mobile_account_group_members(
      owner TEXT NOT NULL,group_id TEXT NOT NULL,agent_id TEXT NOT NULL,position INTEGER NOT NULL,
      PRIMARY KEY(owner,group_id,agent_id),UNIQUE(owner,group_id,position),
      FOREIGN KEY(owner,group_id) REFERENCES mobile_account_groups(owner,id) ON DELETE CASCADE,
      FOREIGN KEY(owner,agent_id) REFERENCES mobile_account_agents(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_account_group_defaults(
      owner TEXT NOT NULL,group_id TEXT NOT NULL,responder_id TEXT NOT NULL,PRIMARY KEY(owner,group_id),
      FOREIGN KEY(owner,group_id,responder_id) REFERENCES mobile_account_group_members(owner,group_id,agent_id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_account_group_threads(
      owner TEXT NOT NULL,group_id TEXT NOT NULL,thread TEXT NOT NULL,PRIMARY KEY(owner,group_id),UNIQUE(owner,thread),
      FOREIGN KEY(owner,group_id) REFERENCES mobile_account_groups(owner,id) ON DELETE CASCADE,
      FOREIGN KEY(owner,thread) REFERENCES mobile_threads(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_account_group_turns(
      owner TEXT NOT NULL,id TEXT NOT NULL,group_id TEXT NOT NULL,responder_id TEXT NOT NULL,responder_name TEXT NOT NULL,
      PRIMARY KEY(owner,id),FOREIGN KEY(owner,id) REFERENCES mobile_turns(owner,id) ON DELETE CASCADE,
      FOREIGN KEY(owner,group_id) REFERENCES mobile_account_groups(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_thread_instances(owner TEXT NOT NULL,thread TEXT NOT NULL,instance TEXT NOT NULL UNIQUE,
      PRIMARY KEY(owner,thread), FOREIGN KEY(owner,thread) REFERENCES mobile_threads(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_native_task_groups(owner TEXT NOT NULL,thread TEXT NOT NULL,bot TEXT NOT NULL,
      PRIMARY KEY(owner,thread), FOREIGN KEY(owner,thread) REFERENCES mobile_threads(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_bot_models(owner TEXT NOT NULL,bot TEXT NOT NULL,model TEXT NOT NULL,PRIMARY KEY(owner,bot));
    CREATE TRIGGER IF NOT EXISTS remove_mobile_bot_model AFTER DELETE ON mobile_native_task_groups
      WHEN NOT EXISTS(SELECT 1 FROM mobile_native_task_groups WHERE owner=OLD.owner AND bot=OLD.bot)
      BEGIN DELETE FROM mobile_bot_models WHERE owner=OLD.owner AND bot=OLD.bot; END;
    CREATE TABLE IF NOT EXISTS mobile_native_task_preferences(owner TEXT NOT NULL,thread TEXT NOT NULL,value TEXT NOT NULL,
      PRIMARY KEY(owner,thread), FOREIGN KEY(owner,thread) REFERENCES mobile_threads(owner,id) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS preserve_pinned_new_mobile_thread AFTER INSERT ON mobile_native_task_preferences
    BEGIN
      DELETE FROM mobile_new_thread_marks WHERE owner=NEW.owner AND thread=NEW.thread;
    END;
    CREATE TRIGGER IF NOT EXISTS preserve_changed_new_mobile_thread AFTER UPDATE ON mobile_native_task_preferences
    BEGIN
      DELETE FROM mobile_new_thread_marks WHERE owner=NEW.owner AND thread=NEW.thread;
    END;
    CREATE TRIGGER IF NOT EXISTS invalidate_handoff_on_task_insert AFTER INSERT ON mobile_native_task_preferences
    BEGIN UPDATE mobile_handoff_guards SET valid=0 WHERE owner=NEW.owner AND thread=NEW.thread; END;
    CREATE TRIGGER IF NOT EXISTS invalidate_handoff_on_task_update AFTER UPDATE ON mobile_native_task_preferences
    BEGIN UPDATE mobile_handoff_guards SET valid=0 WHERE owner=NEW.owner AND thread=NEW.thread; END;
    CREATE TABLE IF NOT EXISTS mobile_native_turn_instances(owner TEXT NOT NULL,id TEXT NOT NULL,instance TEXT NOT NULL,
      PRIMARY KEY(owner,id), FOREIGN KEY(owner,id) REFERENCES mobile_turns(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_native_receipts(owner TEXT NOT NULL,id TEXT NOT NULL,session TEXT NOT NULL REFERENCES mobile_sessions(handle) ON DELETE CASCADE,
      fingerprint TEXT NOT NULL,PRIMARY KEY(owner,id), FOREIGN KEY(owner,id) REFERENCES mobile_turns(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_native_choices(session TEXT NOT NULL REFERENCES mobile_sessions(handle) ON DELETE CASCADE,
      owner TEXT NOT NULL,thread TEXT NOT NULL,id TEXT NOT NULL,prompt BLOB NOT NULL,devices TEXT NOT NULL,title TEXT NOT NULL,expires INTEGER NOT NULL,
      PRIMARY KEY(session,thread), FOREIGN KEY(owner,thread) REFERENCES mobile_threads(owner,id) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS preserve_new_mobile_thread_with_choice AFTER INSERT ON mobile_native_choices
    BEGIN
      DELETE FROM mobile_new_thread_marks WHERE owner=NEW.owner AND thread=NEW.thread;
    END;
    CREATE TRIGGER IF NOT EXISTS preserve_new_mobile_thread_with_updated_choice AFTER UPDATE ON mobile_native_choices
    BEGIN
      DELETE FROM mobile_new_thread_marks WHERE owner=NEW.owner AND thread=NEW.thread;
    END;
    CREATE TRIGGER IF NOT EXISTS invalidate_handoff_on_choice_insert AFTER INSERT ON mobile_native_choices
    BEGIN UPDATE mobile_handoff_guards SET valid=0 WHERE owner=NEW.owner AND thread=NEW.thread; END;
    CREATE TRIGGER IF NOT EXISTS invalidate_handoff_on_choice_update AFTER UPDATE ON mobile_native_choices
    BEGIN UPDATE mobile_handoff_guards SET valid=0 WHERE owner=NEW.owner AND thread=NEW.thread; END;
    CREATE TABLE IF NOT EXISTS mobile_native_selection(owner TEXT NOT NULL,bot TEXT NOT NULL,thread TEXT NOT NULL,
      PRIMARY KEY(owner,bot), FOREIGN KEY(owner,thread) REFERENCES mobile_threads(owner,id) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS preserve_selected_new_mobile_thread AFTER INSERT ON mobile_native_selection
    BEGIN
      DELETE FROM mobile_new_thread_marks WHERE owner=NEW.owner AND thread=NEW.thread;
    END;
    CREATE TRIGGER IF NOT EXISTS preserve_reselected_new_mobile_thread AFTER UPDATE ON mobile_native_selection
    BEGIN
      DELETE FROM mobile_new_thread_marks WHERE owner=NEW.owner AND thread=NEW.thread;
    END;
    CREATE TRIGGER IF NOT EXISTS invalidate_handoff_on_selection_insert AFTER INSERT ON mobile_native_selection
    BEGIN UPDATE mobile_handoff_guards SET valid=0 WHERE owner=NEW.owner AND thread=NEW.thread; END;
    CREATE TRIGGER IF NOT EXISTS invalidate_handoff_on_selection_update AFTER UPDATE ON mobile_native_selection
    BEGIN UPDATE mobile_handoff_guards SET valid=0 WHERE owner=NEW.owner AND thread=NEW.thread; END;
  `);
  const groupAuthority=installGroupAuthority(ledger,metadataPreview,conversationEnabled);
  const preserveLastModelThread = (filter) => {
    const sole = `SELECT g.owner,min(g.thread) FROM mobile_native_task_groups g
      JOIN mobile_bot_models m ON m.owner=g.owner AND m.bot=g.bot
      ${filter} GROUP BY g.owner,g.bot HAVING count(*)=1`;
    return `DELETE FROM mobile_new_thread_marks WHERE (owner,thread) IN (${sole});
      UPDATE mobile_handoff_guards SET valid=0 WHERE valid=1 AND (owner,thread) IN (${sole});`;
  };
  transaction(() => {
    if (db.prepare(`SELECT 1 FROM pragma_index_list('mobile_agent_looks') AS idx WHERE origin='u'
        AND (SELECT group_concat(name,',') FROM pragma_index_info(idx.name))='owner,mascotBody'`).get()) {
      db.exec(`CREATE TABLE mobile_agent_looks_by_agent(
        owner TEXT NOT NULL,agent TEXT NOT NULL,color TEXT NOT NULL,mascotBody TEXT NOT NULL,
        PRIMARY KEY(owner,agent),
        FOREIGN KEY(owner,agent) REFERENCES mobile_account_agents(owner,id) ON DELETE CASCADE);
        INSERT INTO mobile_agent_looks_by_agent SELECT owner,agent,color,mascotBody FROM mobile_agent_looks;
        DROP TABLE mobile_agent_looks;
        ALTER TABLE mobile_agent_looks_by_agent RENAME TO mobile_agent_looks;`);
    }
    for (const [event, table, row] of [
      ["INSERT","mobile_bot_models","NEW"],
      ["UPDATE","mobile_bot_models","NEW"],
      ["DELETE","mobile_native_task_groups","OLD"],
    ]) {
      const filter = `WHERE g.owner=${row}.owner AND g.bot=${row}.bot`;
      db.exec(`CREATE TRIGGER IF NOT EXISTS preserve_last_model_thread_on_${event} AFTER ${event} ON ${table}
        BEGIN ${preserveLastModelThread(filter)} END;`);
    }
    db.exec(preserveLastModelThread(""));
    repairPromptProfiles(db);
  });
  // Only the previously running gateway owned these controllers. Its accepted stops survive restart.
  db.prepare("UPDATE mobile_turns SET state='stopped' WHERE state='stopping'").run();
  const requestStop = db.prepare(`UPDATE mobile_turns SET state='stopping' WHERE owner=? AND thread=? AND id=? AND state IN ('running','stopping')
    AND EXISTS (SELECT 1 FROM mobile_native_turn_instances i WHERE i.owner=mobile_turns.owner AND i.id=mobile_turns.id AND i.instance=?)`);
  const assign = db.prepare("INSERT INTO mobile_native_task_groups VALUES (?,?,?)");
  const readProfile = db.prepare("SELECT id,name,role,created,request_id FROM mobile_account_agents WHERE owner=? AND id=?");
  const profile = (owner,id) => readProfile.get(owner,id);
  const chief = owner => db.prepare("SELECT id,name,role,created FROM mobile_account_agents WHERE owner=? AND role='chief'").get(owner);
  const profiles = owner => db.prepare("SELECT id,name,role,created FROM mobile_account_agents WHERE owner=? ORDER BY created,id").all(owner);
  const requestUUID = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  function validName(value) {
    if (typeof value !== "string" || !value.trim() || value.trim().length > 80 ||
        /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)) throw new Fault(400,"invalid_name");
    return value.trim();
  }
  // A hidden pilot can still own an active webhook. Never infer ownership from UI capabilities.
  function shopThreads(owner) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_shops'").get()) return new Set();
    return new Set(db.prepare("SELECT thread FROM zalo_shops WHERE owner=?").all(owner).map(row=>row.thread));
  }
  function shopRoster(owner,shop) {
    const enabled = shop?.capability(owner) ?? {};
    // Read-only IDs grant no shop controls.
    const ids = new Set([...(enabled.zaloThreads ?? []),...shopThreads(owner)]);
    return ids.size ? {...enabled,zaloThreads:[...ids]} : enabled;
  }
  function roster(owner, preview = false, config) {
    const groups = new Map();
    const parent = new Map(db.prepare(`SELECT thread,bot FROM mobile_native_task_groups WHERE owner=? AND NOT EXISTS(
      SELECT 1 FROM mobile_account_group_threads g WHERE g.owner=mobile_native_task_groups.owner AND
      (g.thread=mobile_native_task_groups.thread COLLATE NOCASE OR g.thread=mobile_native_task_groups.bot COLLATE NOCASE))`).all(owner).map(row => [row.thread,row.bot]));
    const preferences = new Map(preview ? [] : db.prepare("SELECT thread,value FROM mobile_native_task_preferences WHERE owner=?").all(owner).map(row => [row.thread,JSON.parse(row.value)]));
    // Group threads have their own authority, never assign them to a bot or expose
    // them as a normal agent conversation.
    const groupThreads = new Set(db.prepare("SELECT lower(thread) AS id FROM mobile_account_group_threads WHERE owner=?").all(owner).map(row=>row.id));
    const threads = lists.all(owner).filter(t=>!groupThreads.has(t.id.toLowerCase()));
    function attach(thread, id) {
      const saved = parent.get(thread.id);
      if (!preview) {
        if (!saved) assign.run(owner,thread.id,id);
        else if (saved !== id) db.prepare("UPDATE mobile_native_task_groups SET bot=? WHERE owner=? AND thread=?").run(id,owner,thread.id);
      }
      thread.preferences = preferences.get(thread.id) ?? {};
      const until = thread.preferences.snoozedUntil;
      if (until > 0 && until <= Date.now()) delete thread.preferences.snoozedUntil;
      if (!groups.has(id)) groups.set(id,[]);
      groups.get(id).push(thread);
    }
    const shops = shopThreads(owner);
    const readers = threads.filter(t => shops.has(t.id));
    const writable = threads.filter(t => !shops.has(t.id));
    const knownBots = new Set(Array.from(parent.values()).filter(id => !shops.has(id)));
    const savedChief = chief(owner)?.id;
    if (shops.has(savedChief)) {
      if (preview) return groups;
      throw new Fault(409,"chief_unverified");
    }
    const home = savedChief ?? knownBots.values().next().value ?? writable.at(-1)?.id;
    for (const thread of writable) {
      const saved = parent.get(thread.id);
      const id = saved && !shops.has(saved) ? saved : (knownBots.has(thread.id) ? thread.id : home);
      attach(thread,id);
    }
    if (preview) return groups;
    for (const p of profiles(owner)) {
      if (!groups.has(p.id)) {
        const tasks = [];
        config ??= models.readCatalog();
        addTask(owner,p.id,tasks,p.name,config);
        groups.set(p.id,tasks);
      }
    }
    if (readers.length && !groups.size) {
      const tasks = [];
      const root = addTask(owner,null,tasks,undefined,config);
      groups.set(root.id,tasks);
    }
    for (const reader of readers) {
      const saved = parent.get(reader.id);
      const id = groups.has(saved) ? saved : savedChief ?? groups.keys().next().value;
      attach({...reader,shopReadOnly:true},id);
    }
    return groups;
  }
  const select = db.prepare("INSERT INTO mobile_native_selection VALUES (?,?,?) ON CONFLICT(owner,bot) DO UPDATE SET thread=excluded.thread");
  const instance = db.prepare("SELECT instance FROM mobile_thread_instances WHERE owner=? AND thread=?");
  const membership = db.prepare("SELECT bot FROM mobile_native_task_groups WHERE owner=? AND thread=?");
  function threadScope(owner,thread) {
    if(isAccountGroupThread(db,owner,thread))throw new Fault(404,"not_found");
    if (!membership.get(owner,thread)) roster(owner);
    let value = instance.get(owner,thread)?.instance;
    if (!value) {
      value = randomUUID();
      db.prepare("INSERT INTO mobile_thread_instances VALUES (?,?,?)").run(owner,thread,value);
    }
    return {account:owner,historyGeneration:historyGeneration(owner),threadInstance:value};
  }
  function requireThreadScope(owner,scope) {
    if(isAccountGroupThread(db,owner,scope.threadId))throw new Fault(404,"not_found");
    if (scope.account !== owner || scope.historyGeneration !== historyGeneration(owner) ||
        instance.get(owner,scope.threadId)?.instance !== scope.threadInstance ||
        membership.get(owner,scope.threadId)?.bot !== scope.bot) throw new Fault(409,"thread_changed");
  }
  const readLook = db.prepare("SELECT color,mascotBody FROM mobile_agent_looks WHERE owner=? AND agent=?");
  const look = (owner,id) => readLook.get(owner,id) ?? {color:"cyan"};
  const replies = nativeUnread(db);
  db.exec(`CREATE TRIGGER IF NOT EXISTS mobile_wake_on_reply AFTER INSERT ON mobile_unread_replies
    BEGIN
      UPDATE mobile_native_task_preferences SET value=json_remove(value,'$.snoozedUntil')
      WHERE owner=NEW.owner AND thread=NEW.thread AND json_extract(value,'$.snoozedUntil')=0;
    END;`);
  const { threadPage, search, exportTranscript } = nativeHistory(db,look);
  function create(owner, title = MOBILE_ASSISTANT) {
    const thread = { id:randomUUID(), title, updated:Date.now(), provider:"managed" };
    db.prepare("INSERT INTO mobile_threads VALUES (?,?,?,?)").run(owner,thread.id,thread.title,thread.updated);
    return thread;
  }
  const readBotDefault = db.prepare("SELECT model FROM mobile_bot_models WHERE owner=? AND bot=?");
  function botDefault(owner,id,config) {
    return readBotDefault.get(owner,id)?.model ?? config.model;
  }
  function addTask(owner, id, threads, title, config = models.readCatalog()) {
    const thread = transaction(() => {
      const created = create(owner,title);
      models.save.run(owner,created.id,id ? botDefault(owner,id,config) : config.model);
      assign.run(owner,created.id,id ?? created.id);
      select.run(owner,id ?? created.id,created.id);
      return created;
    });
    threads.unshift(thread);
    return thread;
  }
  function preserveFirstTurnName(owner,thread,prompt) {
    const root = db.prepare(`SELECT title FROM mobile_threads WHERE owner=? AND id=? AND title=?
      AND NOT EXISTS (SELECT 1 FROM mobile_turns WHERE owner=? AND thread=?)`)
      .get(owner,thread,mobilePromptTitle(prompt),owner,thread);
    if (!root || !root.title.trim() || root.title==="StartupBot" || root.title===MOBILE_ASSISTANT) return;
    const preferences = mobileTaskPreferences(db,owner,thread);
    if (preferences.legacyChiefName != null || preferences.titleMode==="manual") return;
    const saved = chief(owner);
    if (saved) {
      if (saved.id!==thread || saved.name!==root.title) return;
    } else {
      if (profiles(owner).length) return;
      const groups = roster(owner,true);
      if (groups.size!==1 || !groups.get(thread)?.some(t=>t.id===thread)) return;
    }
    db.prepare("INSERT INTO mobile_native_task_preferences VALUES (?,?,?) ON CONFLICT(owner,thread) DO UPDATE SET value=excluded.value")
      .run(owner,thread,JSON.stringify({...preferences,legacyChiefName:root.title}));
  }
  function ensureChief(owner,groups,config) {
    const saved = chief(owner);
    if (saved) return saved;
    if (!groups.size) {
      const tasks = [];
      const root = addTask(owner,null,tasks,undefined,config);
      groups.set(root.id,tasks);
    }
    if (groups.size !== 1) throw new Fault(409,"chief_unverified");
    const [id,tasks] = groups.entries().next().value;
    const root = tasks.find(t=>t.id===id);
    if (!root) throw new Fault(409,"chief_unverified");
    db.prepare("INSERT INTO mobile_account_agents VALUES(?,?,?,?,?,NULL)")
      .run(owner,id,mobileBotName(db,owner,root),"chief",root.updated);
    return chief(owner);
  }
  function agentFactory(owner, chiefMascot, config = models.readCatalog()) {
    const used = db.prepare("SELECT color,mascotBody FROM mobile_agent_looks WHERE owner=?").all(owner);
    const reserved = chiefMascot ? [chiefMascot] : [
      "animal-cat","animal-fox","animal-panda","animal-tiger","animal-rabbit","animal-owl",
      "animal-dog","animal-bear","animal-dragon","animal-lion","animal-koala","animal-otter",
    ];
    used.push(...reserved.map(mascotBody=>({color:"cyan",mascotBody})));
    const save = db.prepare("INSERT INTO mobile_account_agents VALUES(?,?,?,?,?,?)");
    const appearance = db.prepare("INSERT INTO mobile_agent_looks VALUES(?,?,?,?)");
    return (name, requestId, tasks, mascot) => {
      const created = addTask(owner,null,tasks,name,config);
      const choice = freshLook(used);
      if (mascot) choice.mascotBody = mascot;
      save.run(owner,created.id,name,"agent",created.updated,requestId);
      appearance.run(owner,created.id,choice.color,choice.mascotBody);
      used.push(choice);
      return created;
    };
  }
  const batchReceipt = db.prepare("SELECT generation,size,mascot FROM mobile_agent_batches WHERE owner=? AND request_id=?");
  function createTeam(owner, body, groups, chiefMascot) {
    if (Object.keys(body).some(k=>!["count","mascotBody","requestId","account","historyGeneration"].includes(k)) ||
        !requestUUID(body.requestId) || !Number.isInteger(body.count) || body.count < 2 || body.count > 100 ||
        (Object.hasOwn(body,"mascotBody") && !isAnimalBody(body.mascotBody))) throw new Fault(400,"invalid_agent");
    if (body.account !== owner || body.historyGeneration !== historyGeneration(owner)) throw new Fault(409,"history_changed");
    const requestId = body.requestId.toLowerCase(), mascot = body.mascotBody ?? null;
    const receipt = batchReceipt.get(owner,requestId);
    if (receipt) {
      if (receipt.generation !== body.historyGeneration || receipt.size !== body.count || receipt.mascot !== mascot)
        throw new Fault(409,"request_conflict");
    } else {
      if (db.prepare("SELECT 1 FROM mobile_account_agents WHERE owner=? AND request_id=?").get(owner,requestId))
        throw new Fault(409,"request_conflict");
      const config = models.readCatalog();
      const leader = ensureChief(owner,groups,config);
      const make = agentFactory(owner,chiefMascot,config);
      const names = new Set(profiles(owner).map(row=>row.name));
      let number = 1;
      for (let i=0; i<body.count; i++) {
        while (names.has("Agent "+number)) number++;
        make("Agent "+number++,null,[],mascot);
      }
      db.prepare("INSERT INTO mobile_agent_batches VALUES(?,?,?,?,?,?)")
        .run(owner,requestId,leader.id,body.historyGeneration,body.count,mascot);
      changed(owner);
    }
    return {createdCount:body.count,requestId};
  }
  function identityForThread(owner,thread) {
    const id = membership.get(owner,thread)?.bot;
    return id ? profile(owner,id) : null;
  }
  function groupForThread(owner,thread) {
    return db.prepare("SELECT group_id AS id FROM mobile_account_group_threads WHERE owner=? AND thread=? COLLATE NOCASE").get(owner,thread);
  }
  function groupMembers(owner,id) {
    return db.prepare("SELECT agent_id FROM mobile_account_group_members WHERE owner=? AND group_id=? ORDER BY position").all(owner,id).map(r=>r.agent_id);
  }
  function defaultResponder(owner,id,members) {
    const saved = db.prepare("SELECT responder_id FROM mobile_account_group_defaults WHERE owner=? AND group_id=?").get(owner,id)?.responder_id;
    if (saved && members.includes(saved)) return saved;
    if (!members.length) throw new Fault(409,"group_unavailable");
    db.prepare("INSERT OR REPLACE INTO mobile_account_group_defaults VALUES(?,?,?)").run(owner,id,members[0]);
    return members[0];
  }
  function groupThread(owner,row,responder) {
    let thread = db.prepare("SELECT thread FROM mobile_account_group_threads WHERE owner=? AND group_id=?").get(owner,row.id)?.thread;
    if (!thread) {
      const fresh = create(owner,row.name);
      thread = fresh.id;
      models.save.run(owner,thread,botDefault(owner,responder,models.readCatalog()));
      db.prepare("INSERT INTO mobile_account_group_threads VALUES(?,?,?)").run(owner,row.id,thread);
    }
    return thread;
  }
  function accountGroup(owner,row) {
    const memberIds = groupMembers(owner,row.id);
    const responder = defaultResponder(owner,row.id,memberIds);
    const threadId = groupThread(owner,row,responder);
    const active = groupAuthority.enabled?visibleTurn(owner,threadId):undefined;
    return {id:row.id,name:row.name,createdAt:row.created,memberIds,threadId,
      defaultResponder:{kind:"member",botId:responder},conversationSupported:groupAuthority.enabled,
      responderModes:["member"],durableGroupTurnState:groupAuthority.enabled,busy:Boolean(active),
      ...(active?.sender?{busyBotId:active.sender.botId,mobileTurnId:active.id}: {}),...groupAuthority.capability};
  }
  function requireGroupRun(owner,thread,run,id,prompt) {
    if (!groupAuthority.enabled || !run || run.owner!==owner || run.threadId!==thread || run.sendId!==id || run.text!==prompt ||
        !db.prepare("SELECT 1 FROM mobile_account_group_threads WHERE owner=? AND group_id=? AND thread=?").get(owner,run.groupId,thread) ||
        !groupMembers(owner,run.groupId).includes(run.responderId)) throw new Fault(409,"group_changed");
    const responder=profile(owner,run.responderId);
    if (!responder) throw new Fault(404,"not_found");
    return responder;
  }
  function requireGroupDispatch(owner,thread,run,id,prompt,session) {
    requireGroupRun(owner,thread,run,id,prompt);
    if(run.sessionHash!==session.hash)throw new Fault(401,"signed_out");
    groupAuthority.requireConsent(owner,session,run.groupId,thread,run.grantId);
  }
  function recordGroupTurn(owner,thread,id,prompt,run) {
    const responder=requireGroupRun(owner,thread,run,id,prompt);
    db.prepare("INSERT INTO mobile_account_group_turns VALUES(?,?,?,?,?)").run(owner,id,run.groupId,responder.id,responder.name);
    return {botId:responder.id,name:responder.name,...look(owner,responder.id)};
  }
  const currentInstance = db.prepare(`SELECT 1 FROM mobile_turns t JOIN mobile_native_turn_instances i USING(owner,id)
    WHERE t.owner=? AND t.thread=? AND t.id=? AND t.state IN ('running','stopping') AND i.instance=?`);
  function visibleTurn(owner, thread) {
    const turn = live.turn(owner,thread);
    return turn && currentInstance.get(owner,thread,turn.id,turn.instance) ? turn : undefined;
  }
  const latestDirect = db.prepare(`SELECT u.model FROM mobile_turns t JOIN mobile_byok_usage u USING(owner,id)
    WHERE t.owner=? AND t.thread=? AND u.provider='openai-direct' ORDER BY t.created DESC,t.rowid DESC LIMIT 1`);
  function isChief(owner,id,threads,singleGroup,saved) {
    return saved ? saved.role === "chief" : !chief(owner) && singleGroup && threads.some(t => t.id === id);
  }
  function webChiefScope(owner, requestId) {
    const groups = roster(owner,true);
    const leader = chief(owner);
    if (!groups.size) {
      const first = !leader && !lists.all(owner).length && !profiles(owner).length && !shopThreads(owner).size &&
        !db.prepare("SELECT 1 FROM mobile_account_groups WHERE owner=? LIMIT 1").get(owner);
      return {first,threads:[]};
    }
    const replay = leader && requestUUID(requestId) && db.prepare(
      "SELECT 1 FROM mobile_agent_batches WHERE owner=? AND request_id=? AND chief=?"
    ).get(owner,requestId.toLowerCase(),leader.id);
    const historicalShops = new Set(db.prepare("SELECT DISTINCT thread FROM mobile_turns WHERE owner=? AND state='zalo_shop'").all(owner).map(row=>row.thread));
    const id = leader?.id ?? groups.keys().next().value, tasks = groups.get(id);
    if (tasks && isChief(owner,id,tasks,groups.size===1,leader ?? profile(owner,id)))
      return {first:!!replay,threads:tasks.filter(t=>!historicalShops.has(t.id)).map(t=>t.id)};
    return {first:false,threads:[]};
  }
  function bot(owner, id, threads, limit, session, singleGroup = false, config = models.readCatalog()) {
    const thread = selectedMobileTask(db,owner,id,threads);
    if (!thread) throw new Fault(409,"shop_read_only");
    const root = threads.find(t => t.id === id) ?? thread;
    const saved = profile(owner,id);
    const authoritativeChief = isChief(owner,id,threads,singleGroup,saved);
    const notices = new Map();
    if (session.accountRosterV2) {
      for (const t of threads) if (!t.shopReadOnly) notices.set(t.id,replies.status(owner,t.id));
    }
    const name = saved?.name ?? (authoritativeChief ? mobileBotName(db,owner,root) : root.title);
    const leader = authoritativeChief ? {id,name} : undefined;
    return { id, threadId:thread.id, name, title:authoritativeChief ? MOBILE_TITLE : "", chiefOfStaff:authoritativeChief, description:"",
      notifications:false, unread:Array.from(notices.values()).some(n=>n.unread), ...look(owner,id), createdAt:root.updated, busy:Boolean(visibleTurn(owner,thread.id)),
      tasks:threads.map(t => {
        const turn = visibleTurn(owner,t.id);
        const selection = personalBinding?.selection(owner,t.id) ?? (t.provider === "openai-direct"
          ? {provider:t.provider,payer:"personal",modelReadOnly:true,
              modelSelection:{instanceId:t.provider,model:latestDirect.get(owner,t.id)?.model ?? ""}}
          : {modelSelection:models.selection(owner,t.id,config)});
        const {legacyChiefName: _legacyChiefName, ...preferences} = t.preferences ?? {};
        return {threadId:t.id,title:mobileThreadLabel(t,leader),createdAt:t.updated,...preferences,...selection,...notices.get(t.id),...(t.shopReadOnly ? {shopReadOnly:true} : {}),busy:Boolean(turn),mobileTurnId:turn?.id};
      }),
      modelSelection:{instanceId:models.instanceId,model:botDefault(owner,id,config)},
      ...(limit ? threadPage(owner,thread.id,session,limit) : {}) };
  }
  function fleetSnapshot(owner, groups, limit, session, config, fields) {
    const bots = Array.from(groups, ([id,threads]) => bot(owner,id,threads,0,session,groups.size === 1,config));
    const snapshot = {...fields,bots};
    let remaining = Math.min(fleetTranscriptBytes,nativeResponseBytes - Buffer.byteLength(JSON.stringify(snapshot)));
    for (const entry of bots) {
      if (remaining <= 0) break;
      const page = threadPage(owner,entry.threadId,session,limit);
      const size = Buffer.byteLength(JSON.stringify(page));
      if (size > remaining) break;
      Object.assign(entry,page);
      remaining -= size;
    }
    return snapshot;
  }
  function patchTask(owner,task,body) {
    const keys = Object.keys(body);
    if (!keys.length || keys.some(k => !["title","pinned","archivedAt","snoozedUntil"].includes(k))) throw new Fault(400,"invalid_task");
    if ("title" in body && (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length>100)) throw new Fault(400,"invalid_title");
    if ("pinned" in body && typeof body.pinned !== "boolean") throw new Fault(400,"invalid_task");
    for (const key of ["archivedAt","snoozedUntil"]) {
      if (body[key] != null && (!Number.isSafeInteger(body[key]) || body[key]<0)) throw new Fault(400,"invalid_task");
    }
    transaction(() => {
      if ("title" in body) {
        if (task.preferences.legacyChiefName == null && !profile(owner,task.id)) {
          const leader = mobileHistoryChief(db,owner);
          if (leader?.id === task.id) task.preferences.legacyChiefName = leader.name;
        }
        task.title = body.title.trim();
        task.preferences.titleMode = "manual";
        db.prepare("UPDATE mobile_threads SET title=? WHERE owner=? AND id=?").run(task.title,owner,task.id);
      }
      for (const key of keys.filter(k => k !== "title")) {
        if (body[key] == null) delete task.preferences[key];
        else task.preferences[key] = body[key];
      }
      db.prepare("INSERT INTO mobile_native_task_preferences VALUES (?,?,?) ON CONFLICT(owner,thread) DO UPDATE SET value=excluded.value")
        .run(owner,task.id,JSON.stringify(task.preferences));
    });
  }
  function renameTask(owner,id,title) {
    transaction(() => {
      if (!membership.get(owner,id) && !profiles(owner).length) {
        const preview = roster(owner,true);
        if (preview.size === 1 && preview.get(id)?.some(t=>t.id===id)) assign.run(owner,id,id);
      }
      patchTask(owner,{id,preferences:mobileTaskPreferences(db,owner,id)},{title});
    });
  }
  function route({ req,res,json,path,body,owner,session,authorizePreview,transferMessages,shop,chiefMascot }) {
    const query = new URL(req.url,origin).searchParams;
    session.accountRosterV2 = req.headers["x-startupbot-account-roster"] === "2";
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(query.get("limit") || query.get("messages"))) || 50));
    const get = req.method === "GET", post = req.method === "POST";
    groupAuthority.guard(owner,path,body,req.method);
    if (get && path === "/api/events") {
      return { events:live.events(owner,res,authorizePreview,query.get("mobileStream") === "1",session.hash) };
    }
    if (get && path === "/api/instances") { json(200,{instances:models.instances(models.readCatalog())}); return; }
    if (get && path === "/api/search") {
      json(200,{hits:search(owner,query.get("q"),limit,roster(owner))});
      return;
    }
    if (path === "/api/account-agents" && (get || post)) {
      const config = get ? models.readCatalog() : undefined;
      const groups = roster(owner,false,config);
      if (get) {
        if (!groups.size) {
          const tasks = [];
          const root = addTask(owner,null,tasks,undefined,config);
          groups.set(root.id,tasks);
        }
        json(200,fleetSnapshot(owner,groups,limit,session,config,{contractVersion:1,historyGeneration:historyGeneration(owner),
          separateAgentCreation:!!chief(owner) || (groups.size===1 && Array.from(groups).every(([id,tasks])=>tasks.some(t=>t.id===id))),
          groupConversationSupported:groupAuthority.enabled,groupResponderModes:["member"],durableGroupTurnState:groupAuthority.enabled,legacyFleetGroups:false,...groupAuthority.capability}));
        return;
      }
      if (body && Object.hasOwn(body,"count")) {
        json(200,transaction(()=>createTeam(owner,body,groups,chiefMascot)));
        return;
      }
      if (!body || Object.keys(body).some(k=>!["name","requestId"].includes(k)) || !requestUUID(body.requestId))
        throw new Fault(400,"invalid_agent");
      const name = validName(body.name), requestId = body.requestId.toLowerCase();
      if (batchReceipt.get(owner,requestId)) throw new Fault(409,"request_conflict");
      const existing = db.prepare("SELECT id,name FROM mobile_account_agents WHERE owner=? AND request_id=?").get(owner,requestId);
      if (existing) {
        if (existing.name !== name) throw new Fault(409,"request_conflict");
        json(200,{bot:bot(owner,existing.id,groups.get(existing.id),limit,session,false)});
        return;
      }
      ensureChief(owner,groups);
      const tasks = [];
      const root = transaction(() => agentFactory(owner,chiefMascot)(name,requestId,tasks));
      changed(owner);
      json(201,{bot:bot(owner,root.id,tasks,limit,session,false)});
      return;
    }
    if (path === "/api/account-groups" && (get || post)) {
      if (get) {
        const rows = db.prepare(`SELECT id,name,created FROM mobile_account_groups g
          WHERE g.owner=? AND (? OR (SELECT count(*) FROM mobile_account_group_members m
            WHERE m.owner=g.owner AND m.group_id=g.id)<=?) ORDER BY created,id`)
          .all(owner,Number(session.accountRosterV2),legacyGroupMemberLimit);
        json(200,{contractVersion:1,groups:rows.map(row=>accountGroup(owner,row)),conversationSupported:groupAuthority.enabled,responderModes:["member"],durableGroupTurnState:groupAuthority.enabled,legacyFleetGroups:false,...groupAuthority.capability});
        return;
      }
      if (!body || Object.keys(body).some(k=>!["name","memberIds","requestId","defaultResponderId"].includes(k)) ||
          !requestUUID(body.requestId) || !Array.isArray(body.memberIds) ||
          body.memberIds.length < 2 ||
          new Set(body.memberIds).size !== body.memberIds.length || !body.memberIds.every(requestUUID))
        throw new Fault(400,"invalid_group");
      const name = validName(body.name), requestId = body.requestId.toLowerCase();
      const responder = body.defaultResponderId ?? body.memberIds[0];
      if (!body.memberIds.includes(responder)) throw new Fault(400,"invalid_responder");
      const existing = db.prepare("SELECT id,name,created FROM mobile_account_groups WHERE owner=? AND request_id=?").get(owner,requestId);
      if (existing) {
        const room = accountGroup(owner,existing);
        if (room.name !== name || room.defaultResponder.botId!==responder || JSON.stringify(room.memberIds)!==JSON.stringify(body.memberIds))
          throw new Fault(409,"request_conflict");
        json(200,{group:room}); return;
      }
      if (!body.memberIds.every(id=>profile(owner,id))) throw new Fault(404,"not_found");
      const row = {id:randomUUID(),name,created:Date.now()};
      db.prepare("INSERT INTO mobile_account_groups VALUES(?,?,?,?,?)").run(owner,row.id,name,row.created,requestId);
      const insert = db.prepare("INSERT INTO mobile_account_group_members VALUES(?,?,?,?)");
      body.memberIds.forEach((id,i)=>insert.run(owner,row.id,id,i));
      db.prepare("INSERT INTO mobile_account_group_defaults VALUES(?,?,?)").run(owner,row.id,responder);
      const group=accountGroup(owner,row);
      changed(owner);
      json(201,{group});
      return;
    }
    const groupRoute=/^\/api\/account-groups\/([\da-fA-F-]{36})\/(messages|interrupt|export|consent)$/.exec(path);
    if (groupRoute) {
      // Metadata preview cannot read, export or execute a conversation.
      if (!groupAuthority.enabled) throw new Fault(404,"not_found");
      const [,id,action]=groupRoute;
      const row=db.prepare("SELECT id,name,created FROM mobile_account_groups WHERE owner=? AND id=?").get(owner,id);
      if (!row) throw new Fault(404,"not_found");
      const room=accountGroup(owner,row), thread=room.threadId;
      if (action==="consent") return json(200,groupAuthority.consent(owner,session,id,thread,req.method,body));
      if (get && action==="export") {
        return exportTranscript(owner,{id:thread,title:room.name},session,query.get("format")??"markdown",res);
      }
      if (get && action==="messages") {
        json(200,{group:room,...threadPage(owner,thread,session,limit,query.get("before"),query.get("around"),id)});
        return;
      }
      if (!post || action==="export") throw new Fault(404,"not_found");
      if (!body || body.threadId!==thread) throw new Fault(409,"group_changed");
      if (action==="interrupt") {
        if (!requestUUID(body.turnId) || Object.keys(body).some(k=>!["threadId","turnId"].includes(k))) throw new Fault(400,"invalid_request");
        const turn=live.turn(owner,thread);
        if (turn && turn.id===body.turnId) {
          if(turn.sessionHash!==session.hash || !turn.sender)throw new Fault(409,"turn_changed");
          if (!requestStop.run(owner,thread,body.turnId,turn.instance).changes) throw new Fault(409,"turn_changed");
          turn.controller.abort();
        } else if (!db.prepare(`SELECT 1 FROM mobile_turns t JOIN mobile_account_group_turns gt ON gt.owner=t.owner AND gt.id=t.id
          WHERE t.owner=? AND t.thread=? AND t.id=? AND gt.group_id=? AND t.state IN ('stopping','stopped','complete','limited','interrupted')`)
          .get(owner,thread,body.turnId,id)) throw new Fault(409,"turn_changed");
        changed(owner);json(200,{ok:true});return;
      }
      if (Object.keys(body).some(k=>!["threadId","text","sendId","responderId","consent"].includes(k)) ||
          !requestUUID(body.sendId) || typeof body.text!=="string" || !body.text.trim() || Buffer.byteLength(body.text)>8192)
        throw new Fault(400,"invalid_message");
      if(!body.consent||Object.keys(body.consent).some(k=>!["version","grantId"].includes(k))||body.consent.version!==GROUP_CONSENT_VERSION)
        throw new Fault(403,"group_consent_required");
      const responderId=body.responderId??room.defaultResponder.botId;
      const run=Object.freeze({owner,groupId:id,threadId:thread,responderId,sendId:body.sendId,text:body.text,sessionHash:session.hash,grantId:body.consent.grantId});
      requireGroupDispatch(owner,thread,run,body.sendId,body.text,session);
      const responder=requireGroupRun(owner,thread,run,body.sendId,body.text);
      ledger.assertNoUuidAlias(owner,body.sendId);
      const previous=db.prepare("SELECT thread,prompt,state FROM mobile_turns WHERE owner=? AND id=?").get(owner,body.sendId);
      if (previous) {
        const prior=db.prepare("SELECT group_id,responder_id FROM mobile_account_group_turns WHERE owner=? AND id=?").get(owner,body.sendId);
        if (prior?.group_id===id && prior.responder_id===responderId && previous.thread===thread &&
            previous.prompt===body.text && ["running","complete","limited","stopping","stopped","interrupted"].includes(previous.state)) {
          json(200,{ok:true,threadId:thread});return;
        }
        throw new Fault(409,"request_exists");
      }
      return {account:owner,thread,id:body.sendId,prompt:body.text,save:true,provider:"managed",
        runtime:"text",model:botDefault(owner,responder.id,models.readCatalog()),groupRun:run};
    }
    if (path === "/api/bots" && (post || get)) {
      const config = models.readCatalog();
      const groups = roster(owner,false,config);
      if (post || !groups.size) {
        const saved = chief(owner)?.id;
        const [home,threads] = saved && groups.has(saved) ? [saved,groups.get(saved)] : groups.entries().next().value ?? [null,[]];
        const thread = addTask(owner,home,threads,undefined,config);
        const id = home ?? thread.id;
        groups.set(id,threads);
        if (post) { changed(owner); json(201,{bot:bot(owner,id,threads,limit,session,groups.size === 1,config)}); return; }
      }
      json(200,fleetSnapshot(owner,groups,limit,session,config,{...shopRoster(owner,shop),groups:[]}));
      return;
    }
    const match = threadRoute.exec(path);
    if (!match) throw new Fault(404,"not_found");
    const [,kind,id,action,taskId] = match;
    if (kind === "threads" && get && !taskId && (action === "messages" || action === "export")) {
      if (groupForThread(owner,id)) throw new Fault(404,"not_found");
      const thread = lists.all(owner).find(t => t.id === id);
      if (!thread) throw new Fault(404,"not_found");
      if (action === "export") return exportTranscript(owner,thread,session,query.get("format") ?? "markdown",res);
      json(200,{...threadPage(owner,id,session,limit,query.get("before"),query.get("around")),...threadScope(owner,id)});
      return;
    }
    if (kind === "threads" && post && action === "respond" && !taskId) {
      if (groupForThread(owner,id)) throw new Fault(404,"not_found");
      const pending = db.prepare("SELECT * FROM mobile_native_choices WHERE session=? AND owner=? AND thread=? AND expires>?")
        .get(session.hash,owner,id,Date.now());
      if (!pending || body.requestId !== choiceRequestId(pending) || body.behavior !== "answer") throw new Fault(409,"desktopUnconfirmed");
      const matches = JSON.parse(pending.devices).filter(d => d.label === body.message);
      if (matches.length !== 1) throw new Fault(400,"invalid_target");
      const [option] = matches;
      const target = option.id;
      if (["transfer","check-transfer","cancel-transfer"].includes(target) && !session.transferSource)
        throw new Fault(409,"desktopUnconfirmed");
      if (!target) throw new Fault(400,"invalid_target");
      if (target === "cancel-wallet" || target === "cancel-transfer") {
        if (target === "cancel-transfer" && db.prepare("SELECT 1 FROM mobile_handoff_attempts WHERE owner=? AND source=?").get(owner,pending.id))
          throw new Fault(409,"desktopUnconfirmed");
        clearChoice(session,id,pending.id,body.requestId);
        changed(owner);
        json(200,{ok:true,threadId:id});
        return;
      }
      if (target === "use-wallet") {
        if (!option.policy || !option.keyHash) throw new Fault(409,"walletOfferChanged");
        return {account:owner,thread:id,id:pending.id,save:true,provider:"managed",model:option.model,
          prompt:session.open("native-choice:"+pending.id,pending.prompt),
          consumeWalletChoice(config) {
            if (!option.model || (option.model !== config.model && !config.mobileModels?.some(item => item.model === option.model)) ||
                models.selected(owner,id,config) !== option.selected ||
                models.signature(models.resolve(config,option.model)) !== option.policy)
              throw new Fault(409,"walletOfferChanged");
            const consumed = db.prepare(`DELETE FROM mobile_native_choices
              WHERE session=? AND owner=? AND thread=? AND id=? AND prompt=? AND devices=? AND title=? AND expires=? AND expires>?
              AND EXISTS (SELECT 1 FROM mobile_byok_threads WHERE owner=? AND thread=? AND provider='openrouter' AND keyHash=?)`)
              .run(session.hash,owner,id,pending.id,pending.prompt,pending.devices,pending.title,pending.expires,Date.now(),owner,id,option.keyHash);
            if (!consumed.changes) throw new Fault(409,"walletOfferChanged");
          }};
      }
      if (target === "transfer" || target === "check-transfer") return {statusOnly:target === "check-transfer",account:owner,thread:id,source:pending.id,selection:option.selection,choiceRevision:body.requestId,
        prompt:session.open("native-choice:"+pending.id,pending.prompt)};
      return {account:owner,thread:id,id:pending.id,save:true,runtime:"desktop",target,choiceRevision:body.requestId,prompt:session.open("native-choice:"+pending.id,pending.prompt)};
    }
    const ownerGroups = kind === "bots" ? roster(owner) : null;
    const threads = ownerGroups?.get(id);
    if (!threads) throw new Fault(404,"not_found");
    if (action === "model" && !taskId && req.method === "PATCH") {
      models.validate(body,models.readCatalog());
      db.prepare("INSERT INTO mobile_bot_models VALUES (?,?,?) ON CONFLICT(owner,bot) DO UPDATE SET model=excluded.model")
        .run(owner,id,body.model);
      changed(owner);
      json(200,{bot:bot(owner,id,threads,limit,session,ownerGroups.size === 1)});
      return;
    }
    if (action === "tasks" && taskId && ["DELETE","PATCH"].includes(req.method)) {
      const task = threads.find(t => t.id === taskId);
      if (!task) throw new Fault(404,"not_found");
      if (task.shopReadOnly) throw new Fault(409,"shop_read_only");
      if (req.method === "DELETE") {
        if (threads.filter(t=>!t.shopReadOnly).length < 2 || db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND thread=? AND state IN ('running','stopping')").get(owner,taskId))
          throw new Fault(409,"turn_in_progress");
        db.prepare("DELETE FROM mobile_threads WHERE owner=? AND id=?").run(owner,taskId);
        threads.splice(threads.indexOf(task),1);
      } else if ("modelSelection" in body) {
        if (personalBinding?.matches(owner,task.id) || task.provider === "openai-direct") throw new Fault(409,"provider_conflict");
        if (body.requireAvailableModel !== true || Object.keys(body).some(k => !["modelSelection","requireAvailableModel"].includes(k)))
          throw new Fault(400,"invalid_model");
        models.change(owner,task.id,body.modelSelection,models.readCatalog());
      } else {
        patchTask(owner,task,body);
      }
      changed(owner);
      json(200,{bot:bot(owner,id,threads,limit,session,ownerGroups.size === 1)});
      return;
    }
    if (!post) throw new Fault(404,"not_found");
    if (action === "tasks") {
      if (taskId) {
        const task = threads.find(t=>t.id===taskId);
        if (!task) throw new Fault(404,"not_found");
        if (task.shopReadOnly) throw new Fault(409,"shop_read_only");
        select.run(owner,id,taskId);
      } else {
        const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0,100) : MOBILE_ASSISTANT;
        addTask(owner,id,threads,title);
      }
      changed(owner);
      json(200,{bot:bot(owner,id,threads,limit,session,ownerGroups.size === 1)});
      return;
    }
    if (taskId) throw new Fault(404,"not_found");
    if (action === "read") {
      const target = threads.find(t=>!t.shopReadOnly && t.id===body?.threadId);
      if (!target) throw new Fault(404,"not_found");
      if (replies.read(owner,target.id,body.throughId)) changed(owner);
      json(200,{ok:true});
      return;
    }
    const thread = threads.find(t => t.id === body.threadId);
    if (thread && action === "interrupt") {
      const turn = live.turn(owner,thread.id);
      if (turn && turn.id === body.turnId) {
        if (!requestStop.run(owner,thread.id,body.turnId,turn.instance).changes) throw new Fault(409,"turn_changed");
        turn.controller.abort();
      } else if (typeof body.turnId !== "string" || !db.prepare(
        "SELECT 1 FROM mobile_turns WHERE owner=? AND thread=? AND id=? AND state IN ('stopping','stopped','complete','limited','interrupted')",
      ).get(owner,thread.id,body.turnId)) {
        throw new Fault(409,"turn_changed");
      }
      json(200,{ok:true});
      return;
    }
    if (thread?.shopReadOnly) throw new Fault(409,"shop_read_only");
    if (thread && action === "messages") {
      if (personalBinding?.matches(owner,thread.id) || thread.provider === "openai-direct") throw new Fault(409,"provider_conflict");
      const previous = db.prepare("SELECT thread,prompt,state FROM mobile_turns WHERE owner=? AND id=?").get(owner,body.sendId ?? "");
      if (previous?.state === "desktop") {
        const receipt = db.prepare("SELECT fingerprint FROM mobile_native_receipts WHERE owner=? AND id=? AND session=?").get(owner,body.sendId,session.hash);
        if (previous.thread !== thread.id || typeof body.text !== "string" || receipt?.fingerprint !== session.draftFingerprint(body.sendId,body.text)) throw new Fault(409,"request_exists");
        json(200,{ok:true,threadId:thread.id}); return;
      }
      if (previous?.thread === thread.id && previous.prompt === body.text && ["running","complete","limited","computer_needed","stopping","stopped","zalo_trial"].includes(previous.state)) {
        if (body.model !== undefined && models.turn.get(owner,body.sendId)?.model !== body.model)
          throw new Fault(409,"request_conflict");
        if (previous.state === "computer_needed" && allowsDrafts(session.hash,true)) {
          const messages = transferMessages();
          if (messages) reopenTransfer(session,{thread:thread.id,id:body.sendId,prompt:previous.prompt},messages);
        }
        json(200,{ok:true,threadId:thread.id}); return;
      }
      if (previous) throw new Fault(409,"request_exists");
      return { account:owner, thread:thread.id, id:body.sendId, prompt:body.text, save:true, provider:thread.provider, model:body.model,
        ...(body.localMemory && {memoryScope:isChief(owner,id,threads,ownerGroups.size===1,profile(owner,id))?"ken":"personal"}) };
    }
    throw new Fault(404, "not_found");
  }
  function allowsDrafts(session, manual = false) {
    return Boolean(db.prepare(`SELECT 1 FROM mobile_sessions s WHERE s.handle=?
      AND NOT EXISTS (SELECT 1 FROM mobile_native_draft_optouts WHERE owner=s.owner)
      AND (EXISTS (SELECT 1 FROM mobile_native_draft_grants WHERE session=s.handle)
        OR (?=1 AND EXISTS (SELECT 1 FROM mobile_native_draft_prompts WHERE session=s.handle)))`).get(session,manual ? 1 : 0));
  }
  function choose(session, body, devices, title) {
    writeChoice(session,body,devices.map(d => ({id:d.id,label:d.name+" · "+d.code})),title,"desktopChoose");
  }
  function reopenTransfer(session,body,messages) {
    const attempt = db.prepare("SELECT session,received FROM mobile_handoff_attempts WHERE owner=? AND source=?").get(session.owner,body.id);
    if (attempt?.received) return;
    if (attempt && attempt.session !== session.hash) throw new Fault(409,"desktopUnconfirmed");
    const active = db.prepare("SELECT id,devices FROM mobile_native_choices WHERE owner=? AND session=? AND thread=? AND expires>?")
      .get(session.owner,session.hash,body.thread,Date.now());
    if (active && active.id !== body.id) throw new Fault(409,"desktopUnconfirmed");
    const checking = active && JSON.parse(active.devices).some(d => d.id === "check-transfer");
    if (attempt) {
      if (!checking)
        writeChoice(session,body,[{id:"check-transfer",label:messages.checkTransfer}],messages.checkTransfer+"\n"+messages.transferSource,"desktopUnconfirmed");
    } else if (!active || checking) offerTransfer(session,body,messages);
  }
  function offerTransfer(session,body,messages,devices) {
    if (!devices && db.prepare("SELECT 1 FROM mobile_native_choices WHERE session=? AND thread=? AND id<>? AND expires>?").get(session.hash,body.thread,body.id,Date.now())) return;
    const choices = devices ? devices.map(d=>({id:"transfer",...d})) : [{id:"transfer",label:messages.transferDraft}];
    choices.push({id:"cancel-transfer",label:messages.cancel,revision:randomUUID()});
    writeChoice(session,body,choices,(devices ? messages.transferTarget : messages.computerNeeded)+"\n"+messages.transferSource,"desktopChoose");
  }
  function currentChoice(session,thread,id,revision) {
    const row = db.prepare("SELECT * FROM mobile_native_choices WHERE session=? AND owner=? AND thread=? AND id=?")
      .get(session.hash,session.owner,thread,id);
    return row && choiceRequestId(row) === revision ? row : null;
  }
  function requireCurrentTransfer(session,body) {
    const row = currentChoice(session,body.thread,body.source,body.choiceRevision);
    if (!row || row.expires <= Date.now()) throw new Fault(409,"desktopUnconfirmed");
  }
  function offerWallet(session,body,messages) {
    const pin = db.prepare("SELECT keyHash FROM mobile_byok_threads WHERE owner=? AND thread=? AND provider='openrouter'").get(session.owner,body.thread);
    if (!pin) throw new Fault(409,"provider_conflict");
    const config = models.readCatalog();
    const selected = models.selected(session.owner,body.thread,config);
    const policy = models.resolve(config,body.model === undefined ? selected : body.model);
    const wallet = {id:"use-wallet",label:messages.useWallet,keyHash:pin.keyHash,selected,model:policy.model,policy:models.signature(policy)};
    writeChoice(session,body,[wallet,{id:"cancel-wallet",label:messages.cancel}],messages.provider_disconnected,"provider_disconnected");
  }
  function clearChoice(session,thread,id,revision) {
    if (!currentChoice(session,thread,id,revision)) return;
    db.prepare("DELETE FROM mobile_native_choices WHERE session=? AND owner=? AND thread=? AND id=?")
      .run(session.hash,session.owner,thread,id);
  }
  function writeChoice(session,body,choices,title,pendingError) {
    db.prepare("DELETE FROM mobile_native_choices WHERE expires<=?").run(Date.now());
    const previous = db.prepare("SELECT id,prompt FROM mobile_native_choices WHERE session=? AND thread=?").get(session.hash,body.thread);
    if (previous && (previous.id !== body.id || session.open("native-choice:"+previous.id,previous.prompt) !== body.prompt)) throw new Fault(409,pendingError);
    db.prepare("INSERT OR REPLACE INTO mobile_native_choices VALUES (?,?,?,?,?,?,?,?)")
      .run(session.hash,session.owner,body.thread,body.id,session.seal("native-choice:"+body.id,body.prompt),JSON.stringify(choices),title,Date.now()+120000);
    changed(session.owner);
  }
  function received(owner, body, messages, session) {
    transaction(() => {
      clearChoice(session,body.thread,body.id,body.choiceRevision);
      // Keep desktop prompts out of the cloud transcript and future model context.
      preserveFirstTurnName(owner,body.thread,messages.desktop);
      db.prepare("INSERT OR IGNORE INTO mobile_turns(owner,thread,id,prompt,answer,state,created) VALUES (?,?,?,?,?,'desktop',?)")
        .run(owner,body.thread,body.id,messages.desktop,messages.desktopReceived,Date.now());
      db.prepare("INSERT OR IGNORE INTO mobile_native_receipts VALUES (?,?,?,?)")
        .run(owner,body.id,session.hash,session.draftFingerprint(body.id,body.prompt));
    });
    changed(owner);
  }
  return { environment, route, roster, preserveFirstTurnName, renameTask, webChiefScope, shopThreads, shopRoster, identityForThread, groupForThread, requireGroupRun, requireGroupDispatch, groupGuard:groupAuthority.guard, groupFingerprint:groupAuthority.fingerprint, recordGroupTurn, requireThreadScope, changed, startTurn, allowsDrafts, choose, received, offerTransfer, requireCurrentTransfer, offerWallet, clearChoice };
}
