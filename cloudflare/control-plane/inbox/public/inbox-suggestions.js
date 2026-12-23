const tabs = {
  all:"settings.vault.filter.all", people:"composer.mention.people", bots:"composer.mention.bots",
  groups:"composer.mention.groups", messages:"personalInbox.messages",
};

export function fold(value) {
  return value.toLowerCase().normalize("NFD").replace(/(\p{Script=Latin})\p{M}+/gu, "$1").replaceAll("đ","d").normalize();
}

function rank(term, names) {
  let score = Infinity;
  for (const name of names) {
    if (!name) continue;
    const text = fold(name).replace(/^@/,"");
    if (text === term) return 0;
    if (text.startsWith(term)) score = Math.min(score, 1);
    else if (text.includes(" " + term)) score = Math.min(score, 2);
    else if (text.includes(term)) score = Math.min(score, 3);
  }
  return score;
}

function ranked(rows, score) {
  return rows.map(row => ({row, score:score(row)})).filter(entry => Number.isFinite(entry.score))
    .sort((a,b) => a.score-b.score).map(entry => entry.row);
}

export function addresses(room, name) {
  return [name, room.chatHandle, room.isOwner ? room.title : room.inviter].filter(Boolean);
}

export function matchingRooms(rooms, query, scope, roomName) {
  if (!query) return rooms;
  if (scope === "messages") return [];
  const term = fold(query).replace(/^@/,"");
  return ranked(rooms, room => {
    const group = room.kind === "group";
    const bot = !group && /^@aitwin\./i.test(room.chatHandle || roomName(room));
    if (scope !== "all" && scope !== (group ? "groups" : bot ? "bots" : "people")) return Infinity;
    if (group === query.startsWith("@")) return Infinity;
    const names = group ? [roomName(room)] : addresses(room,roomName(room));
    if (bot) names.push(...names.map(s=>s.replace(/^@aitwin\./i,"")));
    return rank(term,names);
  });
}

export function groupSuggestions(contacts, allowed, scope, query, roomName) {
  const direct = new Set(allowed.filter(r=>r.kind==="direct").flatMap(r => addresses(r,roomName(r))).map(s=>s.toLowerCase()));
  const groups = new Map(allowed.filter(r=>r.kind==="group").map(r=>[r.id,r]));
  const seen = new Set();
  const term = fold(query).replace(/^@/,"");
  const eligible = contacts.filter(c => {
    if (!groups.has(c.room) || (scope !== "all" && scope !== (c.kind==="person" ? "people" : "bots"))) return false;
    const key = c.address?.toLowerCase();
    if (c.kind !== "bot" && (!key || seen.has(key) || direct.has(key))) return false;
    seen.add(key);
    return true;
  });
  return ranked(eligible, c => rank(term,[c.name,c.address,c.kind==="twin" && c.address.slice(8)]));
}

export function searchScopes(input, list, bar, t, render) {
  let scope = "all", identities = false;
  const refresh = () => {
    bar.hidden = !input.value.trim();
    const at = input.value.trimStart().startsWith("@");
    if (bar.hidden || at !== identities) {
      scope = "all";
      bar.scrollLeft = 0;
    }
    identities = at;
    for (const button of bar.children) {
      const key = button.dataset.scope;
      button.hidden = key !== "all" && (key === "people" || key === "bots") !== at;
      button.textContent = t(tabs[key]);
      button.setAttribute("aria-pressed", String(button.dataset.scope === scope));
    }
    return scope;
  };
  for (const key of Object.keys(tabs)) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.scope = key;
    button.onclick = () => {
      scope = key;
      render();
      list.scrollTop = 0;
      button.scrollIntoView({inline:"nearest",block:"nearest"});
    };
    bar.append(button);
  }
  function keydown(event) {
    if (event.isComposing || !input.value.trim()) return;
    if (event.key === "Escape") {
      event.preventDefault();
      input.value = "";
      render();
      input.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && !(event.target===input && event.key==="Enter")) return;
    const buttons = [...list.querySelectorAll("button:enabled")].filter(b=>!b.closest("[hidden]"));
    if (!buttons.length) return;
    event.preventDefault();
    if (event.key === "Enter") return buttons[0].click();
    const index = buttons.indexOf(event.target) + (event.key==="ArrowUp" ? -1 : 1);
    (index<0 ? input : buttons[Math.min(index,buttons.length-1)]).focus();
  }
  input.addEventListener("keydown",keydown);
  list.addEventListener("keydown",keydown);
  return refresh;
}

export function contactSuggestions({api, button, node, icon, t, roomName, openContact, openRoom}) {
  let cache;
  function clear() {
    cache?.controller.abort();
    cache = undefined;
  }
  async function load(key) {
    if (!cache || key !== cache.key || Date.now() > cache.expires) {
      clear();
      const controller = new AbortController();
      const request = api("rooms/contacts", undefined, controller.signal);
      cache = {key, controller, request, expires:Date.now()+30000};
    }
    const current = cache;
    try {
      return (await current.request).contacts;
    } catch (error) {
      if (cache === current) clear();
      throw error;
    }
  }
  function render(state, current, key, allowed, query, scope, contact, localMatches) {
    const panel = node("section","");
    panel.className = "post-results";
    const groups = new Map(allowed.filter(r=>r.kind==="group").map(r=>[r.id,r]));
    const showEmpty = !localMatches && !contact;
    const notice = node("small", showEmpty ? t(groups.size ? "chat.find.searching" : "chat.find.noResults") : "");
    notice.setAttribute("role","status");
    panel.append(notice);
    if (!groups.size) return panel;
    function show(matches, count) {
      panel.replaceChildren();
      if (!matches.length && showEmpty) {
        notice.textContent = t("chat.find.noResults");
        panel.append(notice);
        return;
      }

      for (const kind of ["people","bots"]) {
        const rows = matches.slice(0,count).filter(c=>(c.kind==="person") === (kind==="people"));
        if (!rows.length) continue;
        panel.append(node("strong",t(tabs[kind])));
        for (const c of rows) {
          const row = button(c.name || c.address, () => {
            if (!current()) return;
            return c.kind==="bot" ? openRoom(c.room) : openContact(c.address);
          });
          const text = node("span","");
          text.className = "room-name";
          const title = c.name || c.address;
          const sub = [c.kind==="twin" && t("personalInbox.groupTwinTitle"),
            c.kind!=="bot" && c.name && c.address, roomName(groups.get(c.room))].filter(Boolean);
          text.append(node("strong",title),node("small",sub.join(" · ")));
          row.replaceChildren(icon(kind==="people" ? "account" : "skill"),text);
          row.dataset.contact = c.kind;
          panel.append(row);
        }
      }
      if (matches.length > count) panel.append(button(t("inbox.action.more"),()=>show(matches,count+12)));
    }
    state.contacts = setTimeout(async () => {
      try {
        const contacts = await load(key);
        if (!current()) return;
        const matches = groupSuggestions(contacts,allowed,scope,query,roomName);
        if (contact && matches.some(c=>[c.address,c.name && "@"+c.name].some(s=>s?.toLowerCase()===query.toLowerCase()))) contact.hidden = true;
        show(matches,scope==="all" ? 4 : 12);
      } catch {
        if (current() && showEmpty) notice.textContent = t("chat.find.failed");
      }
    },100);
    return panel;
  }
  return {render,clear};
}

export function excerpt(parent, text, term, language) {
  const value = text.normalize();
  const index = value.toLocaleLowerCase(language).indexOf(term);
  if (index < 0) { parent.textContent = value; return; }
  const start = Math.max(0,index-26);
  const end = index+term.length;
  const highlight = document.createElement("mark");
  highlight.textContent = value.slice(index,end);
  parent.replaceChildren((start ? "…" : "") + value.slice(start,index),highlight,value.slice(end,end+100));
}
