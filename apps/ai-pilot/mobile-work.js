export function beginUsage(session) {
  const prior = session.usageVersion;
  return (snapshot) => {
    if (prior !== session.usageVersion) {
      session.render();
      session.refresh?.();
      return;
    }
    session.usageVersion = Symbol();
    session.completed = snapshot;
    if (!snapshot?.models?.includes(session.model)) session.model = "";
    session.render(snapshot);
  };
}

export function saveTranscript(log) {
  const link = document.createElement("a");
  link.download = "StartupBot.txt";
  link.href = URL.createObjectURL(new Blob([log], { type: "text/plain;charset=utf-8" }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function mobileWork(root, usage, { t, usd, current, api, locale, session, authorized }, model) {
  const period = usage.period;
  if (session.work?.period !== period) session.work = { period, kind: "chat", text: "", log: "" };
  const w = session.work;
  const valid = () => authorized() && w === session.work;
  const mounted = () => valid() && current();
  const box = document.createElement("details");
  root.append(box);
  function add(tag, label) {
    const e = document.createElement(tag);
    e.textContent = label ?? "";
    if (tag === "button") {
      e.type = "button";
      e.className = "ui-button";
    }
    box.append(e);
    return e;
  }
  add("summary", t("commercialWork"));
  box.open = !!w.job;

  const mode = add("select");
  mode.setAttribute("aria-label", t("commercialWork"));
  for (const [kind, label] of [
    ["chat", "transcript"],
    ["team", "commercialTeam"],
    ["sheet", "commercialSheet"],
  ])
    mode.append(new Option(t(label), kind));
  mode.value = w.kind;
  const file = add("input"),
    column = add("input");
  file.type = "file";
  file.accept = ".xlsx";
  file.setAttribute("aria-label", t("commercialSheet"));
  column.setAttribute("aria-label", t("commercialColumn"));
  const columnLabel = add("label", t("commercialColumn"));
  column.dir = "ltr";
  column.maxLength = 3;
  column.value = "A";
  columnLabel.append(column);
  box.insertBefore(columnLabel, file);
  const text = add("textarea");
  text.maxLength = 6000;
  text.value = w.text;
  text.rows = 4;
  text.setAttribute("aria-label", t("commercialWork"));
  const cap = add("label", t("commercialScope"));
  const limit = document.createElement("input");
  limit.type = "number";
  limit.inputMode = "decimal";
  limit.min = limit.step = "0.001";
  cap.append(limit);
  limit.oninput = () => {
    if (!mounted() || w.job || w.pending) return;
    w.limitDraft = limit.value;
    validate();
  };
  const step = add("button"),
    reset = add("button", t("new")),
    download = add("button", t("commercialSave"));
  const rememberLabel = add("label", t("commercialRemember"));
  const remember = document.createElement("input");
  remember.type = "checkbox";
  remember.checked = !!w.remember;
  rememberLabel.prepend(remember);
  remember.onchange = () => {
    if (mounted() && !w.job && !w.pending) w.remember = remember.checked;
  };
  const back = add("button", t("commercialBack"));
  const recent = add("button", t("commercialSaved"));
  const saved = add("div");
  saved.setAttribute("aria-live", "polite");
  const status = add("p"),
    log = add("pre");
  status.setAttribute("role", "status");
  log.style.whiteSpace = "pre-wrap";
  const oversized = () => new TextEncoder().encode(w.text).length > 6000;
  const priorSnapshot = session.completed;
  const funded = () => {
    const snapshot =
      session.completed !== priorSnapshot && session.completed?.period === period ? session.completed : usage;
    return snapshot.active && (snapshot.spendable ?? snapshot.remaining) > 0 &&
      !!model?.value && snapshot.models.includes(model.value);
  };
  const validLimit = () => !!w.job || (!limit.validity.badInput && (limit.value === "" ||
    (limit.valueAsNumber >= Number(limit.min) && Math.round(limit.valueAsNumber * 1000) / 1000 === limit.valueAsNumber &&
      Number.isSafeInteger(Math.round(limit.valueAsNumber * 1e6)))));
  const blocked = () => !model || !validLimit() || !funded() || w.pending || w.settling || w.done || !w.text.trim() || w.check;
  const validate = () => {
    const large = oversized();
    status.textContent = large ? t("commercialTooLong") : (w.notice ?? "");
    step.disabled = large || !!blocked();
  };
  function recordSettlement(r, applyUsage) {
    w.settling = r.pending !== 0;
    w.notice = usd(r.cost) + " · " + t("commercialPending") + " " + usd(r.pending);
    applyUsage(r.commercial);
  }
  w.refreshSettlement = async (reopened = false) => {
    const job = w.job;
    const poll = (w.poll = {});
    const waiting = () => mounted() && w.poll === poll && job === w.job && w.settling;
    for (let n = 0; n < 32 && waiting(); n++) {
      if (!reopened || n > 0) await new Promise((resolve) => setTimeout(resolve, 6000));
      if (!waiting()) return;
      try {
        const applyUsage = beginUsage(session);
        const { task, kind, budget } = job;
        const r = await (await api("commercial-work", { operation: "status", task, kind, budget, period })).json();
        if (!waiting()) return;
        if (
          r.task !== task ||
          r.commercial?.period !== period ||
          r.steps !== job.step ||
          typeof r.stopped !== "boolean"
        )
          throw Error(t("error"));
        w.done ||= r.stopped;
        recordSettlement(r, applyUsage);
        validate();
      } catch (error) {
        if (!waiting()) return;
        w.notice = error.message + " " + t("commercialCheck");
        validate();
      }
    }
    if (waiting()) {
      w.notice = t("commercialCheck");
      validate();
    }
  };
  const paint = () => {
    if (!mounted()) return;
    log.textContent = w.log;
    cap.hidden = !model && !w.job;
    limit.disabled = !!w.job || !!w.pending;
    limit.value = w.job ? (w.job.budget == null ? "" : String(w.job.budget / 1e6)) : (w.limitDraft ?? "");
    back.hidden = !w.previous;
    back.disabled = recent.disabled = !!w.pending;
    remember.disabled = !!w.job || !!w.pending;
    remember.checked = !!w.remember;
    rememberLabel.hidden = !model;
    mode.value = w.kind;

    text.value = w.text;
    step.textContent = t(w.job && w.kind !== "chat" ? "commercialNext" : "send");
    text.readOnly = !!w.pending || (!!w.job && w.kind !== "chat");
    mode.disabled = column.disabled = file.disabled = !!w.job || !!w.pending;
    file.hidden = columnLabel.hidden = column.hidden = w.kind !== "sheet";
    reset.disabled = !!w.pending;
    download.hidden = !w.log;
    if (!model) {
      mode.hidden = columnLabel.hidden = column.hidden = file.hidden = step.hidden = reset.hidden = true;
      text.remove();
    }
    validate();
  };
  w.paint = paint;
  const discard = () => {
    Object.assign(w, {
      job: undefined,
      limitDraft: "",
      settling: false,
      check: false,
      done: false,
      log: "",
      text: "",
      notice: "",
      remember: false,
    });
    file.value = "";
  };
  w.restoreModel = (id, snapshot) => {
    session.model = snapshot?.models?.includes(id) ? id : "";
    if (model) {
      model.value = Array.from(model.options).some((o) => !o.disabled && o.value === session.model) ? session.model : "";
      session.model = model.value;
    }
  };
  function capture() {
    const { job, kind, text, log, notice, remember, settling, done, check } = w;
    if (!job && !text && !log && !w.limitDraft) return;
    return { limitDraft: w.limitDraft, job, kind, text, log, notice, remember, settling, done, check, modelId: model?.value, letter: column.value };
  }
  back.onclick = () => {
    if (!mounted() || w.pending || !w.previous) return;
    const previous = w.previous;
    w.previous = capture();
    file.value = "";
    column.value = previous.letter;
    Object.assign(w, previous);
    w.restoreModel(previous.modelId, session.completed?.period === period ? session.completed : usage);
    session.render();
    if (w.settling) void w.refreshSettlement(true);
    saved.replaceChildren();
    paint();
  };
  async function load(operation, info = {}) {
    const data = await (await api("commercial-work", { ...info, operation, period })).json();
    if (data.commercial?.period !== period || data.task !== info.task) throw Error(t("error"));
    return data;
  }
  function savedAction(row, info, op, key) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ui-button";
    b.textContent = t(key);
    row.append(b);
    b.onclick = async () => {
      if (!mounted() || w.pending) return;
      if (op === "forget" && !window.confirm(t("commercialConfirmRemove"))) return;
      w.pending = true;
      paint();
      try {
        const applyUsage = beginUsage(session);
        const r = await load(op, info);
        if (!valid()) return;
        if (op === "forget") {
          if (w.previous?.job?.task === info.task) w.previous = undefined;
          if (w.job?.task === info.task) discard();
          row.remove();
        } else if (op === "stop") {
          const stopped = { done: true, settling: r.pending > 0 };
          if (w.previous?.job?.task === info.task) Object.assign(w.previous, stopped);
          if (w.job?.task === info.task) {
            Object.assign(w, stopped);
            if (w.settling) void w.refreshSettlement();
          }
          b.remove();
          w.notice = t("commercialEnded");
        } else {
          w.previous = capture() ?? w.previous;
          discard();
          w.restoreModel(r.log.at(-1)?.model, r.commercial);
          w.kind = info.kind;
          w.job = { ...info, period, step: r.steps, continuation: r.continuation, saveProgress: true };
          w.remember = true;
          w.done = r.done;
          w.settling = r.pending > 0;
          if (w.settling) void w.refreshSettlement();
          w.text = w.kind === "chat" ? "" : (r.log[0]?.question ?? "");
          w.log = r.log
            .map(
              (p) => (p.question ? p.question + "\n\n" : "") + p.role + " · " + p.model + "\n" + p.reply + "\n\n",
            )
            .join("");
          w.notice = r.incomplete
            ? t("commercialMissing")
            : [r.done ? t("commercialEnded") : "", usd(r.cost), t("commercialPending") + " " + usd(r.pending)]
                .filter(Boolean)
                .join(" · ");
          saved.replaceChildren();
        }
        applyUsage(r.commercial);
      } catch (e) {
        if (valid()) w.notice = e.message;
      } finally {
        w.pending = false;
        w.paint();
      }
    };
  }
  recent.onclick = async () => {
    if (!mounted() || w.pending) return;
    w.pending = true;
    paint();
    saved.replaceChildren();
    try {
      const { jobs } = await load("recent");
      if (!mounted()) return;
      if (!jobs.length) saved.textContent = t("commercialSavedEmpty");
      for (const { kind, task, budget, cost, expires, stopped, steps, pending } of jobs) {
        const row = document.createElement("section");
        const info = { kind, task, budget };
        row.textContent = [
          t({ team: "commercialTeam", sheet: "commercialSheet", chat: "transcript" }[kind]),
          task.slice(0, 8),
          steps,
          usd(cost),
          t("commercialPending") + " " + usd(pending),
          t("expires") + " " + new Date(expires).toLocaleString(locale),
        ].join(" · ");
        saved.append(row);
        savedAction(row, info, "restore", "commercialOpen");
        if (!stopped) savedAction(row, info, "stop", "commercialStop");
        savedAction(row, info, "forget", "commercialRemove");
      }
    } catch (e) {
      if (valid()) w.notice = e.message;
    } finally {
      w.pending = false;
      w.paint();
    }
  };
  text.oninput = () => {
    if (!mounted()) return;
    w.text = text.value;
    validate();
  };
  mode.onchange = () => {
    if (!mounted()) return;
    w.kind = mode.value;
    w.text = file.value = w.notice = "";
    paint();
  };
  column.oninput = () => {
    if (!mounted()) return;
    w.text = file.value = "";
    paint();
  };
  file.onchange = async () => {
    if (!mounted() || w.job || w.pending) return;
    const choice = file.files[0],
      letter = column.value.toUpperCase();
    w.text = "";
    w.notice = t("commercialColumn");
    paint();
    if (
      !choice ||
      choice.size > 2000000 ||
      !/^[A-Z]{1,3}$/.test(letter) ||
      !choice.name.toLowerCase().endsWith(".xlsx")
    )
      return;
    w.pending = true;
    paint();
    let worker;
    try {
      const bytes = await choice.arrayBuffer();
      if (!valid()) return;
      worker = new Worker("/mobile/sheet-worker.js");
      const values = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error()), 5000);
        worker.onmessage = (e) => {
          clearTimeout(timeout);
          resolve(e.data);
        };
        worker.onerror = () => {
          clearTimeout(timeout);
          reject(Error());
        };
        worker.postMessage({ bytes, column: letter }, [bytes]);
      });
      if (valid() && values) {
        w.text = values;
        w.notice = t("commercialPreview");
      }
    } catch {
      w.notice = t("commercialColumn");
    } finally {
      worker?.terminate();
      w.pending = false;
      w.paint();
    }
  };
  reset.onclick = () => {
    if (!mounted() || w.pending) return;
    // Steps run only on explicit clicks.
    discard();
    paint();
  };
  download.onclick = () => {
    if (!mounted() || !w.log) return;
    saveTranscript(w.log);
  };
  step.onclick = async () => {
    if (!mounted() || oversized() || step.disabled || blocked()) return;
    session.model = model.value;
    w.job ??= {
      task: crypto.randomUUID(),
      step: 0,
      kind: w.kind,
      budget: limit.value === "" ? null : Math.round(limit.valueAsNumber * 1e6),
      saveProgress: !!w.remember,
      period,
    };
    w.pending = true;
    w.notice = "…";
    paint();
    const job = w.job;
    const applyUsage = beginUsage(session);
    try {
      const r = await (
        await api("commercial-work", { ...job, operation: "step", text: w.text, model: model.value })
      ).json();
      if (!valid()) return;
      if (
        r.task !== job.task ||
        r.commercial?.period !== period ||
        r.steps !== job.step + 1 ||
        typeof r.reply !== "string"
      )
        throw Error(t("error"));
      w.log +=
        (job.step === 0 || job.kind === "chat" ? w.text + "\n\n" : "") +
        r.steps +
        " · " +
        r.role +
        "\n" +
        r.reply +
        "\n\n";
      Object.assign(job, { step: r.steps, continuation: r.continuation });
      w.done = r.done;
      if (job.kind === "chat") w.text = "";
      recordSettlement(r, applyUsage);
      if (w.settling) void w.refreshSettlement();
    } catch (error) {
      if (!valid()) return;
      w.notice = error.message + " " + t("commercialCheck");
      w.check = true;
    } finally {
      if (valid()) {
        w.pending = false;
        w.paint();
      }
    }
  };
  paint();
  if (w.settling) void w.refreshSettlement(true);
}
