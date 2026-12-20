import { beginUsage, mobileWork, saveTranscript } from "./mobile-work.js";

export function showConfirmedResults(root, session, current, t) {
  session.usageVersion = Symbol();
  session.render = () => {
    if (!current()) return;
    root.replaceChildren();
    if (session.reply) {
      const reply = document.createElement("p");
      reply.textContent = session.reply;
      root.append(reply);
    }
    if (session.work?.log) {
      const log = document.createElement("pre");
      log.textContent = session.work.log;
      log.style.whiteSpace = "pre-wrap";
      const save = document.createElement("button");
      save.type = "button";
      save.className = "ui-button";
      save.textContent = t("commercialSave");
      save.onclick = () => {
        if (current()) saveTranscript(log.textContent);
      };
      root.append(log, save);
    }
  };
  session.render();
}

export function commercialUsage(root, usage, { t, usd, current, api, locale, session, authorized }) {
  session.usageVersion = Symbol();
  if (!usage?.models?.includes(session.model)) session.model = "";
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
  const alert = node("strong", "");
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  function updateNotice({ allowance, remaining, noticeAt }) {
    alert.textContent = "";
    alert.hidden = true;
    if (!Number.isSafeInteger(allowance) || allowance <= 0 ||
        !Number.isSafeInteger(remaining) || remaining < 0 || remaining > allowance) return "";
    const used = Number((BigInt(allowance - remaining) * 100n) / BigInt(allowance));
    const threshold = Number.isInteger(noticeAt) && noticeAt >= 0 && noticeAt <= used
      ? noticeAt : [95, 80, 50].find(n => used >= n);
    if (used === 100 || threshold) {
      alert.textContent = used === 100 ? t("commercialFull") : t("commercialAlert") + " · " + percent.format(threshold / 100);
      alert.hidden = false;
    }
    return t("commercialCommitted") + " " + percent.format(used / 100);
  }
  const windows = node("div", "");
  function update(g) {
    summary.textContent = [
      g.name,
      t("commercialRemaining") + " " + usd(g.remaining) + " / " + usd(g.allowance),
      t("commercialAvailable") + " " + usd(g.spendable ?? g.remaining),
      t("commercialPending") + " " + usd(g.pending),
      updateNotice(g),
      t("expires") + " " + new Date(g.end).toLocaleDateString(locale),
    ].filter(Boolean).join(" · ");
    windows.replaceChildren();
    for (const row of g.windows ?? []) {
      const week = row.hours === 168;
      const interval = new Intl.NumberFormat(locale, {
        style: "unit", unit: week ? "day" : "hour", unitDisplay: "long",
      }).format(week ? 7 : row.hours);
      const line = document.createElement("p");
      line.textContent = interval + " · " + t("commercialRemaining") + " " + usd(row.remaining) + " / " + usd(row.limit);
      if (row.nextAt)
        line.textContent += " · " + t("commercialWindowNext") + " " + new Date(row.nextAt).toLocaleString(locale);
      windows.append(line);
    }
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
        alert.remove();
        windows.remove();
        saved.replaceChildren();
        commercialUsage(saved, snapshot, { t, usd, current, api, locale, session, authorized });
      };
      mobileWork(saved, usage, { t, usd, current, api, locale, session, authorized });
    }
    return;
  }
  const model = node("select", "");
  model.setAttribute("aria-label", t("commercialModel"));
  let latest = usage;
  function choices() {
    model.replaceChildren(new Option(t("commercialChooseModel"), ""));
    for (const m of latest.models) model.append(new Option(m, m));
    model.value = latest.models.includes(session.model) ? session.model : "";
  }
  choices();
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
  model.onchange = () => {
    if (!current() || !authorized()) return;
    session.model = model.value;
    session.render();
    session.work?.paint?.();
  };
  const paintReply = session.render;
  session.render = (snapshot) => {
    if (!current()) return;
    paintReply();
    if (snapshot?.period === usage.period) {
      latest = snapshot;
      if (!latest.models.includes(session.model)) session.model = "";
      choices();
    }
    update(latest);
    model.disabled = text.hidden = button.hidden = !funded(latest);
    if (snapshot) session.work?.paint?.();
    button.disabled = !!session.pending || !!session.uncertain || !latest.active ||
      !(latest.spendable ?? latest.remaining) || !latest.models.includes(model.value);
  };
  mobileWork(root, usage, { t, usd, current, api, locale, session, authorized }, model);
  session.render();
  button.onclick = async () => {
    if (!current() || !authorized() || session.pending || button.disabled ||
        !latest.models.includes(model.value) || !text.value.trim()) return;
    const id = crypto.randomUUID();
    const applyUsage = beginUsage(session);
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
      session.reply = result.reply;
      session.pending = false;
      applyUsage(result.commercial);
    } catch (error) {
      if (!authorized()) return;
      session.pending = false;
      session.uncertain = true;
      session.reply = [session.reply, error.message + " " + t("commercialCheck")].filter(Boolean).join("\n");
      session.render();
    }
  };
}
