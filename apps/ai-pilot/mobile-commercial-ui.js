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
  if (!usage.active || !(usage.spendable ?? usage.remaining)) {
    if (usage.active || session.work?.log) mobileWork(root, usage, { t, usd, current, api, session, authorized });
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
  if (usage.models.includes(session.model)) model.value = session.model;
  const paintReply = session.render;
  session.render = (snapshot) => {
    if (!current()) return;
    paintReply();
    const g = snapshot?.period === usage.period ? snapshot : usage;
    update(g);
    if (snapshot) session.work?.paint?.();
    button.disabled = session.pending || session.uncertain || !g.active || !(g.spendable ?? g.remaining);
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
