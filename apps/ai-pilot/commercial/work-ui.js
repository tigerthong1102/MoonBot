const byId = (id) => document.getElementById(id);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function workPanel({ api, usd, refresh, bind }) {
  const form = byId("work"),
    output = byId("workLog"),
    progress = byId("workStatus");
  const { kind, model, text, budget, book, column } = form.elements;
  const stop = byId("stopWork"),
    reset = byId("newWork"),
    save = byId("saveWork"),
    send = byId("runWork");
  let period,
    job,
    epoch = 0,
    busy = false,
    worker;
  const labels = {
    assistant: "Trợ lý",
    chief: "Điều hành",
    salesDesk: "Bán hàng",
    finance: "Tài chính",
    growth: "Tiếp thị",
    operations: "Vận hành",
    coordinator: "Tổng hợp",
    analyst: "Kiểm tra số liệu",
    report: "Báo cáo",
  };
  function display() {
    byId("workSheet").hidden = kind.value !== "sheet";
    kind.disabled = budget.disabled = !!job || busy;
    text.readOnly = busy || (!!job && kind.value !== "chat");
    stop.hidden = !job || job.done;
    send.disabled = busy || !!job?.done || !model.value;
    model.disabled = busy;
    reset.hidden = !job && !busy && !text.value;
    reset.disabled = busy;
    send.textContent = job && kind.value !== "chat" ? "Tiếp tục" : "Gửi cho AI";
    save.hidden = !output.textContent;
    book.disabled = column.disabled = busy || !!job;
  }
  function clear() {
    epoch++;
    worker?.terminate();
    form.reset();
    job = undefined;
    output.textContent = progress.textContent = "";
    busy = false;
    display();
  }
  model.onchange = display;
  bind(reset, clear);
  text.oninput = () => {
    worker?.terminate();
    display();
  };
  kind.onchange = () => {
    clearSelection();
    display();
  };
  function clearSelection() {
    text.value = book.value = "";
    progress.textContent = "";
    worker?.terminate();
    epoch++;
  }
  column.onchange = clearSelection;
  book.onchange = async () => {
    const file = book.files[0],
      ticket = ++epoch;
    worker?.terminate();
    text.value = "";
    progress.textContent =
      "Không đọc được cột. Chọn tệp .xlsx dưới 2 MB, dòng đầu là tiêu đề, sau đó tối đa 500 số nguyên, không có công thức.";
    if (!file || file.size > 2000000 || !file.name.toLowerCase().endsWith(".xlsx") || !column.checkValidity())
      return;
    const bytes = await file.arrayBuffer();
    if (epoch !== ticket) return;
    const reader = (worker = new Worker("/sheet-worker.js"));
    const timer = setTimeout(() => reader.terminate(), 5000);
    reader.onmessage = ({ data }) => {
      clearTimeout(timer);
      reader.terminate();
      if (epoch !== ticket || !data || job) return;
      text.value = data;
      progress.textContent =
        "Đã đọc " + data.split("\n").length + " dòng. Kiểm tra toàn bộ số liệu trước khi gửi.";
      display();
    };
    reader.postMessage({ bytes, column: column.value.toUpperCase() }, [bytes]);
  };
  bind(stop, async () => {
    if (!job) return;
    const current = job;
    current.done = true;
    progress.textContent = "Đã dừng các bước tiếp theo. Bước đã gửi vẫn có thể tính phí.";
    display();
    if (current.step) await api("work", { ...current, operation: "stop", continuation: undefined });
  });
  bind(save, () => {
    const link = document.createElement("a");
    link.download = "StartupBot.txt";
    link.href = URL.createObjectURL(new Blob([output.textContent], { type: "text/plain;charset=utf-8" }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  bind(
    form,
    async () => {
      if (busy || job?.done || !text.value.trim() || !period || !model.value) return;
      const selected = model.value;
      const ticket = epoch;
      job ??= {
        period,
        task: crypto.randomUUID(),
        kind: kind.value,
        budget: Math.round(budget.valueAsNumber * 1e6),
        step: 0,
      };
      const active = job;
      busy = true;
      display();
      try {
        do {
          progress.textContent = "Đang xử lý bước " + (active.step + 1) + "…";
          if (model.value !== selected) throw new Error("Mô hình đã thay đổi. Vui lòng chọn lại.");
          const question = text.value;
          const stream = active.kind === "chat";
          let draft = "";
          const result = await api(
            "work",
            { ...active, operation: "step", model: selected, text: question, stream },
            stream
              ? (delta) => {
                  if (ticket !== epoch || active.done) return;
                  draft += delta;
                  progress.textContent = draft;
                }
              : undefined,
          );
          if (ticket !== epoch) return;
          if (!active.step || active.kind === "chat") output.textContent += "Bạn\n" + question + "\n\n";
          output.textContent += labels[result.role] + " · " + selected + "\n" + result.reply + "\n\n";
          output.scrollTop = output.scrollHeight;
          active.step = result.steps;
          active.continuation = result.continuation;
          active.done ||= result.done;
          if (active.kind === "chat") text.value = "";
          const totals = await waitForSettlement({
            result,
            active,
            usd,
            current: () => ticket === epoch && !active.done,
            status: () => api("work", { ...active, continuation: undefined, operation: "status" }),
            show: (line) => {
              progress.textContent = line;
            },
          });
          if (ticket !== epoch || (!result.done && active.done)) return;
          active.done ||= totals.stopped;
          progress.textContent =
            active.step +
            " bước · Đã dùng " +
            usd(totals.cost) +
            " · Tạm giữ " +
            usd(totals.pending) +
            (totals.pending ? " · Đang đối soát. Kiểm tra mức dùng trước khi tiếp tục." : "");
          if (totals.pending || active.kind === "chat") break;
        } while (!active.done && ticket === epoch);
        if (ticket === epoch) await refresh();
      } catch (error) {
        if (ticket === epoch) progress.textContent = error.message + " Kiểm tra mức dùng trước khi tiếp tục.";
      } finally {
        if (ticket === epoch) {
          busy = false;
          queueMicrotask(display);
        }
      }
    },
    "submit",
  );
  return (account) => {
    const g = account?.period;
    if (period !== g?.id || !account) clear();
    period = g?.id;
    byId("workspace").hidden = !g || g.frozen || account.state !== "active" || !account.models.length;
    populateModels(model, account);
    display();
  };
}

export async function waitForSettlement({ result, active, current, status, show, usd, wait = pause }) {
  let totals = result;
  if (active.kind === "chat") return totals;
  for (let n = 0; n < 32 && totals.pending && !totals.stopped && current(); n++) {
    show(
      "Đang đối soát bước " +
        active.step +
        " · Tạm giữ " +
        usd(totals.pending) +
        ". Có thể mất vài phút. Bạn có thể lưu kết quả hoặc dừng bước tiếp theo.",
    );
    await wait(6000);
    if (!current()) return totals;
    totals = await status();
  }
  return totals;
}

export function populateModels(select, account) {
  const prior = select.value;
  const models = account?.models ?? [];
  const choose = select.options.length > 0 && !models.includes(prior);
  select.replaceChildren();
  if (choose) {
    const prompt = document.createElement("option");
    prompt.textContent = "Chọn mô hình";
    prompt.value = "";
    select.append(prompt);
  }
  for (const id of models) {
    const option = document.createElement("option");
    option.value = option.textContent = id;
    select.append(option);
  }
  select.value = choose ? "" : prior || models[0] || "";
}
