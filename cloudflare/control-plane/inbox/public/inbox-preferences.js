const colors = ["blue", "green", "purple", "pink"];
const fields = ["size", "column", "snippets"];
export const roomScope = room => JSON.stringify([room.id, room.afterSeq ?? 0]);

export function resolvePreferences(records, kind, scope, host) {
  const base = records.get(kind), local = records.get(scope);
  const paper = local?.paper || base?.paper || (host.readingPaper === "on" ? "host" : "");
  return {
    size: local?.size || base?.size || host.readingSize || "",
    column: local?.column || base?.column || host.readingWidth || "",
    snippets: local?.snippets || base?.snippets || "show",
    paper,
    photo: paper === "photo" ? (local?.paper ? scope : kind) : "",
  };
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("startupbot-message-preferences", 1);
    request.onupgradeneeded = () => {
      const settings = request.result.createObjectStore("settings", { keyPath: ["owner", "scope"] });
      settings.createIndex("owner", "owner");
      request.result.createObjectStore("photos");
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function transaction(mode, run) {
  const db = await openDatabase();
  try {
    const tx = db.transaction(["settings", "photos"], mode);
    return await new Promise((resolve, reject) => {
      tx.onabort = () => reject(tx.error);
      let result;
      try { result = run(tx.objectStore("settings"), tx.objectStore("photos")); }
      catch (error) { tx.abort(); reject(error); }
      tx.oncomplete = () => resolve(result?.result);
    });
  } finally { db.close(); }
}

async function preparePhoto(file) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024)
    throw Error("unsupported_photo");
  const image = await createImageBitmap(file);
  try {
    const longest = Math.max(image.width, image.height);
    if (!longest || longest > 8192) throw Error("invalid_size");
    const scale = Math.min(1, 3840 / longest, Math.sqrt(8_294_400 / (image.width * image.height)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const encoded = await new Promise((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(Error("encode")), "image/jpeg", 0.92);
    });
    return encoded.arrayBuffer();
  } finally { image.close(); }
}

function photoLayer(img) {
  let url, current, version = 0;
  return async (owner, scope, record) => {
    if (owner && scope && current?.owner === owner && current.scope === scope && current.photoRevision === record?.photoRevision) return;
    current = record;
    const request = ++version;
    if (url) URL.revokeObjectURL(url);
    img.hidden = true;
    img.removeAttribute("src");
    url = undefined;
    if (!owner || !scope) return;
    const bytes = await transaction("readonly", (_, photos) => photos.get([owner, scope])).catch(() => null);
    if (request !== version) return;
    if (!(bytes instanceof ArrayBuffer)) { current = null; return; }
    url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
    img.src = url;
    try { await img.decode(); }
    catch {
      if (request === version) { URL.revokeObjectURL(url); url = current = undefined; }
      return;
    }
    if (request !== version) return;
    img.style.maxWidth = img.naturalWidth + "px";
    img.style.maxHeight = img.naturalHeight + "px";
    img.hidden = false;
  };
}

export function messagePreferences({ el, t, icon, tools, renderRooms, roomName }) {
  const root = document.documentElement;
  const dialog = el("message-preferences");
  const controls = el("preferences-controls");
  const sample = el("preferences-sample");
  const preview = photoLayer(el("preview-paper"));
  const backdrop = photoLayer(el("conversation-paper"));
  let account, active, selected, records = new Map(), loading = false, saving = false;
  const effective = (kind, scope) => resolvePreferences(records, kind, scope, root.dataset);

  function paint() {
    const follow = active && tools.nearEnd();
    const settings = effective(active?.kind, active && roomScope(active));
    root.dataset.inboxSize = settings.size;
    el("rooms").dataset.inboxSize = root.dataset.readingSize || "";
    root.dataset.inboxWidth = settings.column;
    root.dataset.inboxPaper = settings.paper;
    if (settings.photo || colors.includes(settings.paper)) el("timeline").dataset.paper = settings.paper;
    else delete el("timeline").dataset.paper;
    void backdrop(account?.id, settings.photo, records.get(settings.photo));
    if (active) {
      tools.resizeDraft(true);
      if (follow) tools.bottom();
    }
  }

  function populate() {
    const { kind, scope, room } = selected;
    const values = records.get(scope) ?? {};
    const display = effective(kind, scope);
    controls.disabled = loading || saving;
    el("preferences-heading").textContent = t(room ? "personalInbox.roomSettings" : "personalInbox.settingsTitle");
    el("preferences-scopes").hidden = !!room;
    el("preferences-room").hidden = !room;
    el("preferences-room").textContent = room ? roomName(room) : "";
    for (const tab of el("preferences-scopes").children) tab.setAttribute("aria-pressed", String(tab.dataset.scope === kind));
    for (const field of fields) el("preferences-" + field).value = values[field] ?? "";
    for (const swatch of el("preferences-colors").children) {
      const { paper } = swatch.dataset;
      const label = t(!paper ? "model.effort.default" : paper === "plain" ? "personalInbox.plainPaper" : "mascotColor." + paper);
      swatch.title = label;
      swatch.setAttribute("aria-label", label);
      swatch.setAttribute("aria-pressed", String((values.paper ?? "") === paper));
    }
    el("preferences-photo").setAttribute("aria-pressed", String(values.paper === "photo"));
    el("preferences-reset").disabled = !records.has(scope);
    sample.dataset.inboxSize = display.size;
    sample.dataset.inboxWidth = display.column;
    sample.dataset.paper = display.paper;
    void preview(account?.id, display.photo, records.get(display.photo));
  }

  function open(kind, room) {
    if (!account || saving) return;
    selected = { kind, room, scope: room ? roomScope(room) : kind };
    el("preferences-status").textContent = "";
    populate();
    if (!dialog.open) dialog.showModal();
  }

  async function change(field, value, file) {
    if (!account || !selected || saving || loading) return;
    const user = account, owner = user.id, { scope } = selected;
    const next = { ...records.get(scope), owner, scope };
    if (field && value) next[field] = value;
    else if (field) delete next[field];
    const keep = field && [...fields, "paper"].some(key => next[key]);
    controls.disabled = saving = true;
    el("preferences-status").textContent = "";
    try {
      const image = file && await preparePhoto(file);
      if (image) next.photoRevision = (next.photoRevision ?? 0) + 1;
      else if (next.paper !== "photo") delete next.photoRevision;
      if (account !== user) return;
      await transaction("readwrite", (store, photos) => {
        const key = [owner, scope];
        if (keep) store.put(next);
        else store.delete(key);
        if (image) photos.put(image, key);
        else if (!keep || next.paper !== "photo") photos.delete(key);
      });
      if (account !== user) return;
      if (keep) records.set(scope, next);
      else records.delete(scope);
      renderRooms();
      paint();
    } catch {
      if (account === user) el("preferences-status").textContent = t(file ? "settings.profile.avatar.saveError" : "personalInbox.settingsError");
    } finally {
      if (account === user) {
        controls.disabled = saving = false;
        if (selected) populate();
      }
    }
  }

  for (const paper of ["", "plain", ...colors]) {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.dataset.paper = paper;
    if (!paper) swatch.append(icon("reset"));
    else if (paper !== "plain") swatch.append(icon("sent"));
    swatch.onclick = () => void change("paper", paper);
    el("preferences-colors").append(swatch);
  }
  for (const field of fields) el("preferences-" + field).onchange = event => void change(field, event.target.value);
  for (const tab of el("preferences-scopes").children) tab.onclick = () => open(tab.dataset.scope);
  el("preferences-reset").onclick = () => void change();
  el("preferences-photo").onclick = () => {
    const input = el("preferences-file"), original = selected;
    input.onchange = () => {
      const file = input.files[0];
      input.value = "";
      if (file && original === selected) void change("paper", "photo", file);
    };
    input.click();
  };
  el("message-settings").onclick = () => open(active?.kind ?? "direct");
  el("conversation-settings").onclick = () => { if (active) open(active.kind, active); };
  el("preferences-close").onclick = () => dialog.close();
  dialog.onclose = () => {
    if (dialog.open) return;
    selected = null;
    el("preferences-room").textContent = "";
    void preview();
  };
  new MutationObserver(() => {
    paint();
    if (selected) populate();
  }).observe(root, { attributes: true, attributeFilter: ["data-reading-size", "data-reading-width", "data-reading-paper"] });
  paint();

  return {
    async identify(id) {
      if (account?.id === id) return;
      dialog.close();
      selected = active = null;
      const user = account = id ? { id } : null;
      records = new Map();
      saving = false;
      loading = !!id;
      paint();
      if (!id) return;
      const data = await transaction("readonly", store => store.index("owner").getAll(id)).catch(() => []);
      if (account !== user) return;
      records = new Map(data.map(value => [value.scope, value]));
      loading = false;
      paint();
      if (selected) populate();
      renderRooms();
    },
    select(room) {
      if (!room && selected?.room) dialog.close();
      if (room && active && roomScope(room) === roomScope(active)) {
        active = room;
        return;
      }
      active = room;
      paint();
    },
    hidePreview(room) {
      return loading || effective(room.kind, roomScope(room)).snippets === "hide";
    },
    localize() { if (selected) populate(); },
  };
}
