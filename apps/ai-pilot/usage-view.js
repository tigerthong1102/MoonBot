export function showAccountUsage(root, data, t, locale, personalCurrency) {
  const total = new Intl.NumberFormat(locale);
  const money = new Intl.NumberFormat(locale,{maximumFractionDigits:6});
  const usd = n => Number.isSafeInteger(n) ? "USD " + money.format(n / 1_000_000) : "—";
  const count = n => Number.isSafeInteger(n) ? total.format(n) : "—";
  const node = (parent, tag, text) => {
    const el = root.ownerDocument.createElement(tag);
    if (text != null) el.textContent = text;
    parent.append(el);
    return el;
  };
  const field = (parent, label, value) => {
    const row = node(parent, "div");
    row.className = "usage-figure";
    node(row, "span", t(label));
    node(row, "bdi", value);
  };
  const metrics = (parent, row) => {
    if (row.reserved != null) field(parent,"reportPending",usd(row.reserved));
    else field(parent,"reportSettled",usd(row.cost));
    field(parent,"reportTokens",count(row.tokens));
    field(parent,"reportInput",count(row.input));
    field(parent,"reportOutput",count(row.output));
  };
  const group = (title) => {
    const part = node(root,"section");
    node(part,"h3",title).dir = "auto";
    return part;
  };
  root.replaceChildren();
  const plan = data.commercial;
  const quota = data.apiQuota;
  if (plan) {
    const panel = group(quota ? plan.name + " · " + t("reportTitle") : plan.name);
    field(panel,"reportAvailable",usd(plan.active ? plan.spendable ?? plan.remaining : 0));
    if (!data.breakdown?.some(row => row.source === "plan")) field(panel,"reportSettled",usd(plan.used));
    field(panel,"reportPending",usd(plan.pending));
  }
  if (!plan || data.available || data.expires) {
    const wallet = group(plan ? "StartupBot · Pilot" : quota ? "StartupBot · " + t("reportTitle") : "StartupBot");
    field(wallet,"reportAvailable",usd(data.available));
    if (data.expires) field(wallet,"reportExpires",new Date(data.expires).toLocaleString(locale));
  }
  const labels = {
    wallet:["StartupBot","reportLifetime"],plan:[plan?.name,"reportPeriod"],
    openrouter:["OpenRouter","reportToday"],"openai-direct":["OpenAI","reportToday"],
  };
  if (!data.breakdown) field(root,"reportModels",t("reportMissing"));
  const breakdown = section => {
    if (!Object.hasOwn(labels,section.source)) return;
    const [name, period] = labels[section.source];
    const panel = group(name + " · " + t(period));
    metrics(panel,section);
    if (section.models.length) {
      const details = node(panel,"details");
      node(details,"summary",t("reportModels"));
      for (const row of section.models) {
        node(details,"h4",row.model ?? "—").dir = "auto";
        metrics(details,row);
      }
    }
  };
  const personalSource = source => source === "openrouter" || source === "openai-direct";
  for (const section of data.breakdown ?? []) {
    if (!quota || !personalSource(section.source)) breakdown(section);
  }
  if (quota) {
    const panel = group(t("reportApi") + " · " + t("reportOwn"));
    const utc = new Intl.DateTimeFormat(locale, {
      timeZone:"UTC", timeZoneName:"short", year:"numeric", month:"short", day:"numeric", hour:"numeric", minute:"2-digit",
    });
    const validTime = value => Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
    const rows = Array.isArray(quota.engines) && validTime(quota.checkedAt) ? quota.engines.filter(row =>
      row && personalSource(row.engine) &&
      Number.isSafeInteger(row.cap) && row.cap > 0 && Number.isSafeInteger(row.available) &&
      row.available >= 0 && row.available <= row.cap && validTime(row.resetsAt) && row.resetsAt > quota.checkedAt) : [];
    if (!rows.length) node(panel,"p",t("reportNoQuota"));
    else node(panel,"p","StartupBot · " + t("reportCaps") + " · " + t("reportChecked").replace("{when}",utc.format(quota.checkedAt)));
    for (const row of rows) {
      node(panel,"h4",labels[row.engine][0]).dir = "auto";
      field(panel,"reportDaily",usd(row.cap));
      field(panel,"commercialRemaining",usd(row.available));
      field(panel,"reportReset",utc.format(row.resetsAt));
    }
    for (const section of data.breakdown ?? []) {
      if (personalSource(section.source)) breakdown(section);
    }
  }
  if (data.openaiPending?.length) {
    const panel = group("OpenAI · " + t("reportLifetime"));
    for (const row of data.openaiPending) {
      node(panel,"h4",row.model).dir = "auto";
      metrics(panel,row);
    }
  }
  if (personalCurrency && !data.breakdown) {
    const today = data.byokTodayUTC;
    node(root,"p",t("byokUsage") + " · " + personalCurrency(today.settled) + " / " + personalCurrency(today.pending));
    if (data.byokPendingBeforeTodayUTC > 0) {
      node(root,"p",t("byokCarried") + " · " + personalCurrency(data.byokPendingBeforeTodayUTC));
    }
    return;
  }
  const personal = group("OpenRouter · " + t("reportOwn"));
  if (!data.breakdown?.some(row => row.source === "openrouter")) {
    field(personal,"reportSettled",usd(data.byokTodayUTC.settled));
  }
  field(personal,"reportPending",usd(data.byokTodayUTC.pending));
  field(personal,"reportPrior",data.byokPendingBeforeTodayUTC == null ? t("reportMissing") : usd(data.byokPendingBeforeTodayUTC));
}
