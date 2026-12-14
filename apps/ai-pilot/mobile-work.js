export function mobileWork(root, usage, { t, usd, current, api, session, authorized }, model) {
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
  add("p", t("commercialScope") + " " + usd(50000));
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
  column.placeholder = t("commercialColumn");
  column.maxLength = 3;
  column.value = "A";
  box.insertBefore(column, file);
  const text = add("textarea");
  text.maxLength = 6000;
  text.value = w.text;
  text.rows = 4;
  text.setAttribute("aria-label", t("commercialWork"));
  const step = add("button"),
    reset = add("button", t("new")),
    download = add("button", t("commercialSave"));
  const status = add("p"),
    log = add("pre");
  status.setAttribute("role", "status");
  log.style.whiteSpace = "pre-wrap";
  const oversized = () => new TextEncoder().encode(w.text).length > 6000;
  const priorSnapshot = session.completed;
  const funded = () => {
    const snapshot =
      session.completed !== priorSnapshot && session.completed?.period === period ? session.completed : usage;
    return snapshot.active && (snapshot.spendable ?? snapshot.remaining) > 0 && snapshot.models.includes(model.value);
  };
  const blocked = () => !model || !funded() || w.pending || w.settling || w.done || !w.text.trim() || w.check;
  const validate = () => {
    const large = oversized();
    status.textContent = large ? t("commercialTooLong") : (w.notice ?? "");
    step.disabled = large || !!blocked();
  };
  function applyUsage(r) {
    w.settling = r.pending !== 0;
    w.notice = usd(r.cost) + " · " + t("commercialPending") + " " + usd(r.pending);
    session.completed = r.commercial;
    session.render(r.commercial);
  }
  w.refreshSettlement = async (reopened = false) => {
    const job = w.job;
    const waiting = () => mounted() && job === w.job && w.settling;
    for (let n = 0; n < 32 && waiting(); n++) {
      if (!reopened || n > 0) await new Promise((resolve) => setTimeout(resolve, 6000));
      if (!waiting()) return;
      try {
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
        applyUsage(r);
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

    text.value = w.text;
    step.textContent = t(w.job && w.kind !== "chat" ? "commercialNext" : "send");
    text.readOnly = !!w.pending || (!!w.job && w.kind !== "chat");
    mode.disabled = column.disabled = file.disabled = !!w.job || !!w.pending;
    file.hidden = column.hidden = w.kind !== "sheet";
    reset.disabled = !!w.pending;
    download.hidden = !w.log;
    if (!model) {
      mode.hidden = column.hidden = file.hidden = text.hidden = step.hidden = reset.hidden = true;
    }
    validate();
  };
  w.paint = paint;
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
    // Steps run only on explicit clicks. Forgetting the sealed continuation ends local work.
    Object.assign(w, { job: undefined, settling: false, check: false, done: false, log: "", text: "", notice: "" });
    file.value = "";
    paint();
  };
  download.onclick = () => {
    if (!mounted() || !w.log) return;
    const link = document.createElement("a");
    link.download = "StartupBot.txt";
    link.href = URL.createObjectURL(new Blob([w.log], { type: "text/plain;charset=utf-8" }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  step.onclick = async () => {
    if (!mounted() || oversized() || step.disabled || blocked()) return;
    session.model = model.value;
    w.job ??= { task: crypto.randomUUID(), step: 0, kind: w.kind, budget: 50000, period };
    w.pending = true;
    w.notice = "…";
    paint();
    const job = w.job;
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
      applyUsage(r);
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
  w.check = false;
  paint();
  if (w.settling) void w.refreshSettlement(true);
}
