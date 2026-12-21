import { installTwinMissions } from "./twin-missions.js";
import { inboxSelect } from "./inbox-select.js";

export function installTwinDirect({ me, el, api, t, button, node, run, refresh, select: openRoom, roomName }) {
  const missions = installTwinMissions({
    me,
    el,
    api,
    t,
    button,
    node,
    run,
    refresh,
    settings,
    select: openRoom,
    roomName,
  });
  const label = (key) => t("personalInbox." + key);
  const sent = new Set();
  const pending = new Set();
  const clear = () => {
    el("twin-unavailable").hidden = true;
  };
  let dialog,
    epoch = 0;
  function notice(host, reason, target) {
    host.hidden = false;
    const message = label(reason === "budget" ? "twinSpent" : reason === "setup" ? "twinUnset" : "twinOff");
    host.replaceChildren(node("span", message));
    if (!target || reason === "budget") return;
    const key = target.toLowerCase();
    const account = me().id;
    const invite = button(label("twinMail"), async () => {
      if (pending.has(key) || sent.has(key) || account !== me()?.id) return;
      pending.add(key);
      try {
        await api("twin-direct", { action: "invite", actor: account, target });
        if (account === me()?.id) {
          sent.add(key);
          notice(host, reason, target);
        }
      } catch {
        if (account === me()?.id)
          host.replaceChildren(node("span", message), node("small", label("twinMailFailed")));
      } finally {
        pending.delete(key);
      }
    });
    host.append(sent.has(key) ? node("small", label("twinSent")) : invite);
  }
  function reset() {
    ++epoch;
    missions.reset();
    dialog?.close();
    sent.clear();
    pending.clear();
    clear();
  }
  async function settings() {
    const session = ++epoch,
      actor = me().id;
    const prefs = await api("twin-direct");
    if (session !== epoch || actor !== me()?.id) return;
    const modal = (dialog = node("dialog", ""));
    modal.id = "twin-settings";
    modal.setAttribute("aria-labelledby", "twin-heading");
    modal.onclose = () => modal.remove();
    const head = node("div", "");
    head.className = "preferences-head";
    const title = node("h2", label("twinInbox"));
    title.id = "twin-heading";
    const close = button("×", () => modal.close());
    close.setAttribute("aria-label", t("common.close"));
    head.append(close, title);
    const form = node("form", "");
    const field = (name, input) => {
      const row = node("label", label(name));
      row.append(input);
      return row;
    };
    const enabled = Object.assign(node("input", ""), {
      type: "checkbox",
      checked: prefs.enabled,
      name: "enabled",
    });
    const options = node("fieldset", "");
    const { wrapper, select } = inboxSelect();
    select.name = "mode";
    select.add(new Option(label("twinSaved"), "saved"));
    select.add(new Option(label("twinDesktop") + (prefs.model ? " · " + prefs.model : ""), "paired"));
    select.value = prefs.mode;
    const model = inboxSelect();
    model.select.name = "model";
    model.select.add(new Option(label("twinApproved"), "follow"));
    model.select.add(new Option(label("twinExactOnly"), "exact"));
    const locked = prefs.lockedModel;
    const chosen = locked || prefs.model;
    if (chosen) model.select.add(new Option(chosen, "lock"));
    model.select.value = locked === "" ? "exact" : locked ? "lock" : "follow";
    const modelRow = field("twinModel", model.wrapper);
    const permission = inboxSelect();
    permission.select.name = "missions";
    for (const [value, key] of [
      ["free", "taskFree"],
      ["ask", "taskAsk"],
      ["off", "taskOff"],
    ])
      permission.select.add(new Option(label(key), value));
    permission.select.value = prefs.missions ?? "free";
    const limit = Object.assign(node("input", ""), {
      type: "number",
      name: "dailyLimit",
      min: 1,
      max: 720,
      required: true,
      value: prefs.dailyLimit,
      inputMode: "numeric",
    });
    const saved = node("fieldset", "");
    const text = (name, value) =>
      Object.assign(node("textarea", ""), { name, value, rows: 2, required: true, maxLength: 500 });
    const fallback = text("fallback", prefs.fallback);
    const pairs = node("div", "");
    const add = button(label("twinAdd"), () => {
      addPair("", "").focus();
    });
    function addPair(question, answer) {
      const pair = node("div", "");
      const q = text("question", question),
        a = text("answer", answer);
      pair.append(
        field("twinQuestion", q),
        field("twinAnswer", a),
        button(t("common.delete"), () => {
          pair.remove();
          add.hidden = false;
        }),
      );
      pairs.append(pair);
      add.hidden = pairs.children.length >= 8;
      return q;
    }
    for (const { question, answer } of prefs.answers) addPair(question, answer);
    saved.append(field("twinFallback", fallback), pairs, add);
    const paired = node("small", label(prefs.paired ? "twinApproval" : "twinPairFirst"));
    const error = node("small", "");
    error.setAttribute("role", "alert");
    const save = node("button", t("common.save"));
    form.id = "twin-form";
    save.type = "submit";
    save.setAttribute("form", form.id);
    head.append(save);
    function update() {
      options.hidden = options.disabled = !enabled.checked;
      saved.hidden = saved.disabled = select.value !== "saved";
      modelRow.hidden = paired.hidden = !saved.hidden;
      save.disabled = enabled.checked && !paired.hidden && !prefs.paired;
      error.textContent = "";
    }
    select.onchange = enabled.onchange = update;
    update();
    options.append(
      field("taskPermission", permission.wrapper),
      field("twinMode", wrapper),
      modelRow,
      paired,
      field("twinLimit", limit),
      node("small", t("personalInbox.twinUsed", { count: prefs.used })),
      saved,
    );
    form.append(node("code", "@AITwin." + me().username), field("twinEnabled", enabled), error, options);
    form.onsubmit = run(async () => {
      if (save.disabled || actor !== me()?.id) return;
      save.disabled = true;
      const answers = Array.from(pairs.children, (row) => {
        const [q, a] = row.querySelectorAll("textarea");
        return { question: q.value.trim(), answer: a.value.trim() };
      });
      try {
        await api("twin-direct", {
          action: "save",
          actor,
          enabled: enabled.checked,
          mode: select.value,
          model: model.select.value === "lock" ? chosen : model.select.value === "exact" ? "" : null,
          missions: permission.select.value,
          dailyLimit: enabled.checked ? limit.valueAsNumber : prefs.dailyLimit,
          fallback: enabled.checked ? fallback.value.trim() : prefs.fallback,
          answers: enabled.checked ? answers : prefs.answers,
        });
      } catch {
        error.textContent = label("twinSaveError");
        error.scrollIntoView({ block: "center" });
        save.disabled = false;
        return;
      }
      modal.close();
      if (actor === me()?.id) await refresh();
    });
    modal.append(head, form);
    document.body.append(modal);
    modal.showModal();
  }
  for (const id of ["preferences-twin", "twin-direct-settings"]) el(id).onclick = run(settings);
  return {
    clear,
    reset,
    notice,
    missions,
    paused: (room) => ["off", "budget"].includes(room.twinState),
    label: (room) =>
      label(!room.isOwner ? "twinInbox" : room.twinState === "paired" ? "twinPairedChat" : "twinChat"),
    labels(form) {
      clear();
      const twin = form.elements.kind.value === "twin";
      if (twin) el("target-label").textContent = label("twinAddress");
      form.elements.target.placeholder = twin ? "@AITwin.username" : "";
    },
    address(kind, target) {
      return kind === "twin" && /^@[a-z][a-z0-9_-]{2,29}$/i.test(target) ? "@AITwin." + target.slice(1) : target;
    },
  };
}
