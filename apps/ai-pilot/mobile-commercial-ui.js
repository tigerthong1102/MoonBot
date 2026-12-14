import { mobileWork } from "./mobile-work.js";
export function commercialUsage(root, usage, { t, usd, current, api, locale, session, authorized }) {
  if (!usage && !session.pending && !session.reply) return;
  const output = node("p", session.reply ?? "");
  output.setAttribute("role", "status");
  session.render = () => {
    if (current()) output.textContent = session.reply ?? "";
  };
  if (!usage || session.work?.period !== usage.period) session.work = undefined;
  if (!usage) return;
  function node(tag, text) {
    const element = document.createElement(tag);
    element.textContent = text;
    root.append(element);
    return element;
  }
  const summary = node("p", "");
  function update(g) {
    summary.textContent = [
      g.name,
      t("commercialRemaining") + " " + usd(g.remaining) + " / " + usd(g.allowance),
      t("commercialAvailable") + " " + usd(g.spendable ?? g.remaining),
      t("commercialPending") + " " + usd(g.pending),
      t("expires") + " " + new Date(g.end).toLocaleDateString(locale),
    ].join(" · ");
  }
  update(usage);
  const funded = (g) => g.active && (g.spendable ?? g.remaining) > 0;
  if (!funded(usage) && !session.work?.settling) {
    if ((usage.canRestore ?? usage.active) || session.work?.log) {
      const saved = node("div", "");
      const paintReply = session.render;
      session.render = (snapshot) => {
        if (!current() || saved.parentNode !== root) return;
        paintReply();
        if (snapshot?.period !== usage.period) return;
        update(snapshot);
        if (!funded(snapshot)) return;
        output.remove();
        summary.remove();
        saved.replaceChildren();
        commercialUsage(saved, snapshot, { t, usd, current, api, locale, session, authorized });
      };
      mobileWork(saved, usage, { t, usd, current, api, session, authorized });
    }
    return;
  }
  const model = node("select", "");
  model.setAttribute("aria-label", t("commercialModel"));
  for (const m of usage.models) model.append(new Option(m, m));
  const text = node("textarea", "");
  text.placeholder = t("commercialText");
  text.setAttribute("aria-label", text.placeholder);
  text.rows = 3;
  text.maxLength = 12000;
  const button = node("button", t("commercialDraft") + " · " + usage.name);
  button.className = "ui-button";
  button.type = "button";
  text.value = session.text ?? "";
  text.oninput = () => {
    if (current()) session.text = text.value;
  };
  // Only a new session may use the initial default. Never substitute another paid model.
  if (session.model !== undefined) model.value = usage.models.includes(session.model) ? session.model : "";
  let latest = usage;
  const paintReply = session.render;
  session.render = (snapshot) => {
    if (!current()) return;
    paintReply();
    if (snapshot?.period === usage.period) {
      const chosen = model.value;
      latest = snapshot;
      if (latest.models.length !== model.options.length || latest.models.some((id, i) => model.options[i].value !== id)) {
        model.replaceChildren(...latest.models.map((id) => new Option(id, id)));
        model.value = latest.models.includes(chosen) ? chosen : "";
        session.model = model.value;
      }
    }
    update(latest);
    const available = funded(latest);
    model.disabled = text.hidden = button.hidden = !available;
    if (snapshot) session.work?.paint?.();
    button.disabled = session.pending || session.uncertain || !available || !latest.models.includes(model.value);
  };
  model.onchange = () => {
    if (!current()) return;
    session.model = model.value;
    session.render();
    session.work?.paint?.();
  };
  mobileWork(root, usage, { t, usd, current, api, session, authorized }, model);
  session.render();
  button.onclick = async () => {
    if (!current() || session.pending || button.disabled || !text.value.trim()) return;
    const id = crypto.randomUUID();
    session.pending = true;
    session.model = model.value;
    session.text = text.value;
    session.render();
    try {
      const result = await (
        await api("commercial-draft", { period: usage.period, id, model: model.value, text: text.value })
      ).json();
      if (!authorized()) return;
      if (result.id !== id || result.commercial?.period !== usage.period || typeof result.reply !== "string")
        throw new Error(t("error"));
      session.completed = result.commercial;
      session.reply = result.reply;
      session.pending = false;
      session.render(result.commercial);
    } catch (error) {
      if (!authorized()) return;
      session.pending = false;
      session.uncertain = true;
      session.reply = [session.reply, error.message + " " + t("commercialCheck")].filter(Boolean).join("\n");
      session.render();
    }
  };
}
