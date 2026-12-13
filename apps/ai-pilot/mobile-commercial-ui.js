export function commercialUsage(root, usage, { t, usd, current, api, locale }) {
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
      t("commercialPending") + " " + usd(g.pending),
      t("expires") + " " + new Date(g.end).toLocaleDateString(locale),
    ].join(" · ");
  }
  update(usage);
  if (!usage.active || !usage.remaining) return;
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
  const output = node("p", "");
  output.setAttribute("role", "status");
  button.onclick = async () => {
    if (!current() || button.disabled || !text.value.trim()) return;
    button.disabled = true;
    output.textContent = "";
    try {
      const id = crypto.randomUUID();
      const result = await (
        await api("commercial-draft", { period: usage.period, id, model: model.value, text: text.value })
      ).json();
      if (!current() || result.id !== id || result.commercial?.period !== usage.period) return;
      update(result.commercial);
      output.textContent = result.reply;
      button.disabled = !result.commercial.active || !result.commercial.remaining;
    } catch (error) {
      if (current()) output.textContent = error.message + " " + t("commercialCheck");
    }
  };
}
