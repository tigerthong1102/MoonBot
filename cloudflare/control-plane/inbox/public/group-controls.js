import { groupAccountTags } from "./inbox-identities.js";
import { roomAvatar } from "./inbox-tools.js";
import { botAddress } from "./inbox-share.js";
import { language, t } from "./inbox-i18n.js";

export function groupControls({ room, detail, me, node, button, api, refresh, status, expanded = new Set() }) {
  const owner = !!room.isOwner,
    manager = owner || !!room.admin;
  const run = async (action, fields = {}) => {
    await api("rooms/" + room.id + "/moderate", { action, ...fields });
    await refresh();
  };
  const inverse = { promote: "demote", demote: "promote", mute: "unmute", unmute: "mute", ban: "unban" };
  const actionButton = (label, action, fields = {}) =>
    button(label, async () => {
      await run(action, fields);
      const toggle = typeof fields.enabled === "boolean";
      status(t("personalInbox.groupUpdated"));
      const clearsRestriction = action === "promote" && detail.members.some((m) => m.id === fields.person && m.muted);
      if ((inverse[action] && !clearsRestriction) || toggle) {
        const undo = button(t(action === "ban" ? "personalInbox.unban" : "personalInbox.undo"), async () => {
          await run(toggle ? action : inverse[action], toggle ? { ...fields, enabled: !fields.enabled } : fields);
          status("");
        });
        document.getElementById("status").append(" ", undo);
      }
    });
  const list = document.createDocumentFragment();
  function participant(name, role, muted, bot = false) {
    const li=node("li",""), avatar=node("span",""), label=node("strong",name);
    li.className="group-participant";
    avatar.className="avatar";
    avatar.setAttribute("aria-hidden","true");
    roomAvatar(avatar,name,bot ? "group" : "direct",language);
    label.append(node("small",role + (muted ? t("personalInbox.mutedSuffix") : "")));
    li.append(avatar,label);
    return li;
  }
  function participantMenu(name, key) {
    const menu = node("details",""), toggle = node("summary","•••");
    toggle.setAttribute("aria-label",t("personalInbox.managePerson",{email:name}));
    menu.dataset.participant = key;
    menu.open = expanded.has(key);
    menu.append(toggle);
    return menu;
  }
  const {hostPerson,hostBot,votePerson,voteBot} = detail.group;
  const canAssign = owner || (room.admin && (hostPerson===me.id ||
    (hostPerson!==detail.group.owner && !detail.members.some(m=>m.id===hostPerson && m.admin))));
  function hostActions(li, name, person, muted, bot) {
    if (hostPerson === undefined || muted || !person || room.muted) return;
    const current = hostPerson===person && (hostBot || null)===(bot || null);
    const voted = votePerson===person && (voteBot || null)===(bot || null);
    if (current || voted) li.querySelector("small").append(" · "+t(current ? "personalInbox.discussionHost" : "personalInbox.hostVoteMine"));
    const menu=li.querySelector("details") || participantMenu(name,bot ? "bot:"+bot : "user:"+person);
    const fields={person,...(bot && {bot})};
    if (current && person===me.id) menu.append(actionButton(t("personalInbox.leaveHost"),"leaveHost"));
    if (!current && canAssign) menu.append(actionButton(t("personalInbox.makeHost"),"assignHost",fields));
    if (!hostPerson && !voted) menu.append(actionButton(t("personalInbox.voteHost"),"voteHost",fields));
    if (menu.childElementCount>1 && !menu.parentNode) li.append(menu);
  }
  const tags = groupAccountTags(detail.members);
  for (const m of detail.members) {
    const isOwner = m.id === detail.group.owner;
    const role = isOwner ? t("personalInbox.owner") : m.admin ? t("personalInbox.admin") : m.moderator ? t("personalInbox.discussionMod") : t("personalInbox.member");
    const name = m.twinOnly ? m.twinName || "@AITwin." + m.twinHandle
      : m.displayName || (m.username ? "@" + m.username : m.email);
    const tag = tags.get(m.email) || (m.username && "@" + m.username);
    const li = participant(name, tag && tag !== name ? role + " · " + tag : role, m.muted, m.twinOnly);
    li.dataset.search = [name,m.username && "@" + m.username,m.email,m.twinOnly && "@AITwin." + m.twinHandle].join(" ");
    li.title = m.username ? "@" + m.username : m.email;
    if (manager && m.id !== me.id && !isOwner && (owner || !m.admin)) {
      const menu = participantMenu(name, "user:" + m.id);
      const fields = { person: m.id };
      if (owner && !m.twinOnly) {
        menu.append(
          actionButton(m.admin ? t("personalInbox.demote") : t("personalInbox.promote"), m.admin ? "demote" : "promote", fields),
        );
        menu.append(
          actionButton(t("personalInbox.transfer"), "transfer", fields),
        );
      }
      if (!m.admin && !m.muted && hostPerson !== undefined)
        menu.append(actionButton(t(m.moderator ? "personalInbox.removeMod" : "personalInbox.makeMod"),"moderator",{person:m.id,enabled:!m.moderator}));
      if (!m.admin)
        menu.append(
          actionButton(m.muted ? t("personalInbox.unmute") : t("personalInbox.mute"), m.muted ? "unmute" : "mute", fields),
        );
      menu.append(
        actionButton(t("personalInbox.removeMember"), "remove", fields),
        actionButton(t("personalInbox.ban"), "ban", fields),
      );
      li.append(menu);
    }
    hostActions(li,name,m.id,m.muted);
    list.append(li);
    if (m.twinInvited && !m.twinOnly) {
      const owner = m.displayName || m.username || m.email;
      const address = m.twinHandle && "@AITwin." + m.twinHandle;
      const title = m.twinName || address || t("personalInbox.groupTwinOwner", { owner });
      const subtitle = [t("personalInbox.groupTwinTitle"), m.twinName && address].filter(Boolean).join(" · ");
      const twin = participant(title, subtitle, m.muted, true);
      twin.dataset.search = [title, address].filter(Boolean).join(" ");
      list.append(twin);
    }
  }
  for (const bot of detail.bots ?? []) {
    const member = detail.members.find(m => m.email === bot.owner);
    const label = t("personalInbox.botOwner", {
      bot: bot.username ? "@" + bot.username : botAddress(bot, detail.bots),
      owner: [member?.displayName, tags.get(bot.owner) || (member?.username ? "@" + member.username : bot.owner)].filter(Boolean).join(" · "),
    });
    const li=participant(bot.name,label,bot.muted,true);
    li.dataset.search = [bot.name, bot.username && "@" + bot.username].filter(Boolean).join(" ");
    if (manager) {
      const menu=participantMenu(bot.name, "bot:" + bot.id);
      for (const action of [bot.muted ? "unmute" : "mute","remove","ban"]) {
        menu.append(button(t("personalInbox."+(action==="remove" ? "removeBot" : action)),async()=>{
          await api("rooms/"+room.id+"/bots",{action,bot:bot.id});
          await refresh();
        }));
      }
      li.append(menu);
    }
    hostActions(li,bot.name,bot.ownerId,bot.muted || member?.muted,bot.id);
    list.append(li);
  }
  const controls = document.createDocumentFragment();
  if (hostPerson !== undefined) controls.append(node("small",t(hostPerson ? "personalInbox.hostScope" : "personalInbox.electHost")));
  if (manager) {
    const menu = node("details", "");
    menu.append(node("summary", t("personalInbox.permissions")));
    const rename = document.createElement("form"),
      input = document.createElement("input");
    input.dir = "auto";
    input.required = true;
    input.maxLength = 80;
    input.value = room.title;
    input.setAttribute("aria-label", t("personalInbox.newName"));
    const submit = node("button", t("personalInbox.rename"));
    rename.append(input, submit);
    rename.onsubmit = async (event) => {
      event.preventDefault();
      submit.disabled = true;
      try {
        await run("rename", { title: input.value.trim() });
      } catch {
        status(t("personalInbox.renameFailed"), true);
      } finally {
        submit.disabled = false;
      }
    };
    menu.append(rename);
    for (const [key, label, on] of [
      ...(owner ? [["visibility", t("personalInbox.publicGroup"), detail.group.isPublic]] : []),
      ["approval", t("personalInbox.requireApproval"), detail.group.approval],
      ["announcements", t("personalInbox.announcementMode"), detail.group.announcements],
    ]) {
      const control = actionButton(label, key, { enabled: !on });
      control.setAttribute("role", "switch");
      control.setAttribute("aria-checked", String(!!on));
      control.append(on ? t("personalInbox.onSuffix") : t("personalInbox.offSuffix"));
      menu.append(control);
    }
    if (!detail.group.isPublic) menu.append(
      actionButton(
        detail.group.link ? t("personalInbox.rotate") : t("personalInbox.newLink"),
        "newLink",
        {},
      ),
    );
    if (detail.group.link && !detail.group.isPublic)
      menu.append(
        actionButton(t("personalInbox.revoke"), "revokeLink", {}),
      );
    controls.append(menu);
    for (const [people, label, actions] of [
      [
        detail.requests,
        t("personalInbox.pending"),
        [
          [t("personalInbox.approve"), "approve"],
          [t("personalInbox.decline"), "deny"],
          [t("personalInbox.ban"), "ban"],
        ],
      ],
      [detail.bans, t("personalInbox.banned"), [[t("personalInbox.unban"), "unban"]]],
    ]) {
      if (people.length) controls.append(node("h4", label));
      for (const p of people) {
        const row = node("div", p.email);
        for (const [text, action] of actions)
          row.append(
            actionButton(
              text,
              action,
              { person: p.id },
            ),
          );
        controls.append(row);
      }
    }
  }
  return { list, controls };
}
