import { t } from "./billing-language.js";

const byId = (id) => document.getElementById(id);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const steps = (n) => n + t(" bước", n === 1 ? " step" : " steps");
export function workPanel({ api, usd, refresh, bind }) {
  const form = byId("work"),
    output = byId("workLog"),
    progress = byId("workStatus");
  const { kind, model, text, budget, book, column, saveProgress } = form.elements;
  const recent = byId("savedJobs"),
    list = byId("savedRefresh");
  const stop = byId("stopWork"),
    back = byId("backWork"),
    reset = byId("newWork"),
    save = byId("saveWork"),
    send = byId("runWork");
  let previous,
    period,
    job,
    epoch = 0,
    busy = false,
    worker;
  const labels = {
    assistant: t("Trợ lý", "Assistant"),
    chief: t("Điều hành", "Management"),
    salesDesk: t("Bán hàng", "Sales"),
    finance: t("Tài chính", "Finance"),
    growth: t("Tiếp thị", "Marketing"),
    operations: t("Vận hành", "Operations"),
    coordinator: t("Tổng hợp", "Summary"),
    analyst: t("Kiểm tra số liệu", "Data check"),
    report: t("Báo cáo", "Report"),
  };
  function display() {
    byId("workSheet").hidden = kind.value !== "sheet";
    kind.disabled = budget.disabled = saveProgress.disabled = !!job || busy;
    back.hidden = !previous;
    back.disabled = list.disabled = busy;
    text.readOnly = busy || (!!job && kind.value !== "chat");
    stop.hidden = !job || job.done;
    send.disabled = form.hidden || busy || !!job?.done || !model.value;
    model.disabled = busy;
    reset.hidden = !job && !busy && !text.value;
    reset.disabled = busy;
    send.textContent = job && kind.value !== "chat" ? t("Tiếp tục", "Continue") : t("Gửi cho AI", "Send to AI");
    save.hidden = !output.textContent;
    book.disabled = column.disabled = busy || !!job;
  }
  function clear() {
    epoch++;
    worker?.terminate();
    form.reset();
    recent.replaceChildren();
    byId("savedPanel").open = false;
    job = undefined;
    output.textContent = progress.textContent = "";
    busy = false;
    display();
  }
  model.onchange = display;
  const names = { chat: t("Trò chuyện", "Chat"), team: t("Nhóm phân tích", "Team review"), sheet: t("Báo cáo bảng tính", "Spreadsheet report") };
  function restoreModel(id) {
    model.value = Array.from(model.options).some((o) => !o.disabled && o.value === id) ? id : "";
  }
  function capture() {
    if (!job && !text.value && !output.textContent) return;
    return {
      job,
      kind: kind.value,
      model: model.value,
      budget: budget.value,
      text: text.value,
      column: column.value,
      remember: saveProgress.checked,
      log: output.textContent,
      progress: progress.textContent,
    };
  }
  bind(back, () => {
    if (busy || !previous) return;
    const target = previous;
    previous = capture();
    clear();
    job = target.job;
    kind.value = target.kind;
    restoreModel(target.model);
    budget.value = target.budget;
    text.value = target.text;
    column.value = target.column;
    saveProgress.checked = target.remember;
    output.textContent = target.log;
    progress.textContent = target.progress;
    display();
  });
  function savedRow(item, ticket) {
    const info = { task: item.task, period, kind: item.kind, budget: item.budget };
    const row = document.createElement("article");
    const expiry = new Date(item.expires).toLocaleString(t("vi-VN", "en-US"));
    row.textContent =
      names[item.kind] +
      " · " +
      item.task.slice(0, 8) +
      " · " +
      steps(item.steps) +
      " · " +
      usd(item.cost) +
      t(" · Tạm giữ ", " · On hold ") +
      usd(item.pending) +
      (item.stopped ? t(" · Đã dừng", " · Stopped") : "") +
      t(" · Đến ", " · Expires ") +
      expiry;
    const actions = document.createElement("div");
    row.append(actions);
    function button(label, operation) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      actions.append(b);
      bind(b, async () => {
        if (ticket !== epoch || busy) return;
        if (
          operation === "forget" &&
          !window.confirm(t("Dừng việc này và xóa bản lưu trên máy chủ? Lịch sử chi phí vẫn được giữ.", "Stop this task and delete its saved copy from the server? Your cost history will remain."))
        )
          return;
        if (operation === "restore" && previous && (job || text.value || output.textContent) &&
            !window.confirm(t("Thay bản dự phòng trước đó bằng nội dung đang mở?", "Replace the previous backup with your current work?"))) return;
        busy = true;
        display();
        try {
          const state = await api("work", { ...info, operation });
          if (ticket !== epoch) return;
          if (operation === "forget") {
            if (previous?.job?.task === item.task) previous = undefined;
            if (job?.task === item.task) clear();
            row.remove();
            return;
          }
          if (operation === "stop") {
            if (previous?.job?.task === item.task) previous.job.done = true;
            if (job?.task === item.task) job.done = true;
            item.stopped = true;
            row.replaceWith(savedRow(item, ticket));
            return;
          }
          previous = capture() ?? previous;
          clear();
          kind.value = item.kind;
          budget.value = String(item.budget / 1000000);
          saveProgress.checked = true;
          const last = state.log.at(-1);
          restoreModel(last?.model);
          job = {
            ...info,
            step: state.steps,
            continuation: state.continuation,
            done: state.done,
            saveProgress: true,
          };
          output.textContent = state.log
            .map(
              (part) =>
                (part.question ? t("Bạn\n", "You\n") + part.question + "\n\n" : "") +
                (labels[part.role] ?? part.role) +
                " · " +
                part.model +
                "\n" +
                part.reply +
                "\n\n",
            )
            .join("");
          text.value = info.kind === "chat" ? "" : (state.log[0]?.question ?? "");
          progress.textContent = state.incomplete
            ? t("Chưa nhận được đầy đủ kết quả. Kiểm tra mức dùng trước khi tạo việc mới.", "Some results are missing. Check usage before starting a new task.")
            : steps(state.steps) +
              t(" · Đã dùng ", " · Used ") +
              usd(state.cost) +
              t(" · Tạm giữ ", " · On hold ") +
              usd(state.pending) +
              (state.done ? t(" · Đã kết thúc", " · Finished") : t(" · Chỉ chạy tiếp khi bạn bấm gửi.", " · Select Send to AI or Continue to resume."));
          display();
        } finally {
          if (ticket === epoch) {
            busy = false;
            display();
          }
        }
      });
    }
    button(t("Mở", "Open"), "restore");
    if (!item.stopped) button(t("Dừng", "Stop"), "stop");
    button(t("Xóa bản lưu", "Delete saved copy"), "forget");
    return row;
  }
  bind(list, async () => {
    const ticket = epoch;
    recent.replaceChildren();
    const { jobs } = await api("work", { operation: "recent", period });
    if (ticket !== epoch) return;
    if (!jobs.length) recent.textContent = t("Chưa có việc đã lưu trong kỳ này.", "No saved tasks this period.");
    for (const item of jobs) recent.append(savedRow(item, ticket));
  });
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
    recent.replaceChildren();
  }
  column.onchange = clearSelection;
  book.onchange = async () => {
    const file = book.files[0],
      ticket = ++epoch;
    recent.replaceChildren();
    worker?.terminate();
    text.value = "";
    progress.textContent =
      t("Không đọc được cột. Chọn tệp .xlsx dưới 2 MB, dòng đầu là tiêu đề, sau đó tối đa 500 số nguyên, không có công thức.", "Could not read this column. Choose an .xlsx file under 2 MB with a header and up to 500 whole numbers. Remove formulas first.");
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
        t("Đã đọc ", "Rows read · ") + data.split("\n").length + t(" dòng. Kiểm tra toàn bộ số liệu trước khi gửi.", ". Review all numbers before sending.");
      display();
    };
    reader.postMessage({ bytes, column: column.value.toUpperCase() }, [bytes]);
  };
  const firstSteps = new WeakMap();
  async function persistStop(current) {
    const pending = !current.step && firstSteps.get(current);
    const stopWork = () => api("work", { ...current, operation: "stop", continuation: undefined });
    try {
      await stopWork();
    } catch (error) {
      if (!pending) throw error;
      await Promise.allSettled([pending]);
      if (job === current) await stopWork();
    }
  }
  bind(stop, async () => {
    if (!job || job.done) return;
    const current = job;
    current.done = true;
    progress.textContent = t("Đang yêu cầu dừng. Bước đã gửi vẫn có thể tính phí.", "Requesting a stop. Requests already sent may still be charged.");
    display();
    try {
      await persistStop(current);
      if (job === current) progress.textContent = t("Đã dừng các bước tiếp theo. Bước đã gửi vẫn có thể tính phí.", "Stopped future steps. Requests already sent may still be charged.");
    } catch (error) {
      if (job === current) progress.textContent = t("Chưa xác nhận dừng. Kiểm tra việc đã lưu trước khi tiếp tục.", "Stop not confirmed. Check saved work before continuing.");
      throw error;
    }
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
      if (form.hidden || busy || job?.done || !text.value.trim() || !period || !model.value) return;
      const selected = model.value;
      const ticket = epoch;
      job ??= {
        period,
        task: crypto.randomUUID(),
        kind: kind.value,
        ...(kind.value === "sheet" ? { reportLanguage: t("vi", "en") } : {}),
        budget: Math.round(budget.valueAsNumber * 1e6),
        saveProgress: saveProgress.checked,
        step: 0,
      };
      const active = job;
      busy = true;
      display();
      try {
        do {
          if (model.value !== selected) throw new Error(t("Mô hình đã thay đổi. Vui lòng chọn lại.", "The model changed. Select it again."));
          progress.textContent = t("Đang xử lý bước ", "Running step ") + (active.step + 1) + "…";
          const question = text.value;
          const stream = active.kind === "chat";
          let draft = "";
          const request = api(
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
          if (!active.step) firstSteps.set(active, request);
          const result = await request;
          if (ticket !== epoch) return;
          if (!active.step || active.kind === "chat") output.textContent += t("Bạn\n", "You\n") + question + "\n\n";
          output.textContent += labels[result.role] + " · " + selected + "\n" + result.reply + "\n\n";
          output.scrollTop = output.scrollHeight;
          active.step = result.steps;
          active.continuation = result.continuation;
          if (active.done) break;
          active.done = result.done;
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
            steps(active.step) +
            t(" · Đã dùng ", " · Used ") +
            usd(totals.cost) +
            t(" · Tạm giữ ", " · On hold ") +
            usd(totals.pending) +
            (totals.pending ? t(" · Đang đối soát. Kiểm tra mức dùng trước khi tiếp tục.", " · Final cost pending. Check usage before continuing.") : "");
          if (totals.pending || active.kind === "chat") break;
        } while (!active.done && ticket === epoch);
        if (ticket === epoch) await refresh();
      } catch (error) {
        if (ticket === epoch) progress.textContent = error.message + t(" Kiểm tra mức dùng trước khi tiếp tục.", " Check usage before continuing.");
      } finally {
        firstSteps.delete(active);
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
    if (period !== g?.id || !account) {
      previous = undefined;
      clear();
    }
    period = g?.id;
    byId("workspace").hidden = !g || g.frozen || account.state !== "active";
    form.hidden = byId("workspace").hidden || !account.models.length;
    populateModels(model, account);
    display();
  };
}

export async function waitForSettlement({ result, active, current, status, show, usd, wait = pause }) {
  let totals = result;
  if (active.kind === "chat") return totals;
  for (let n = 0; n < 32 && totals.pending && !totals.stopped && current(); n++) {
    show(
      t("Đang đối soát bước ", "Checking the cost of step ") +
        active.step +
        t(" · Tạm giữ ", " · On hold ") +
        usd(totals.pending) +
        t(". Có thể mất vài phút. Bạn có thể lưu kết quả hoặc dừng bước tiếp theo.", ". This may take a few minutes. You can save results or stop the next step."),
    );
    await wait(6000);
    if (!current()) return totals;
    totals = await status();
  }
  return totals;
}

export function populateModels(select, account) {
  const prior = select.value;
  const enabled = new Set(account?.models);
  const prices = new Map(account?.rates?.map(r => [r.id, r]));
  const all = new Set([...enabled, ...(account?.inventory ?? [])]);
  select.replaceChildren();
  const add = (value, text, disabled) => {
    const option = document.createElement("option");
    option.textContent = text;
    option.value = value;
    option.disabled = disabled;
    select.append(option);
  };
  add("", t("Chọn mô hình", "Choose a model"), false);
  for (const id of all) {
    const price = prices.get(id);
    const suffix = !enabled.has(id) ? t(" · Chưa khả dụng", " · Unavailable") :
      price ? " · USD/1M token ↑ " + price.prompt + " ↓ " + price.completion : "";
    add(id, id + suffix, !enabled.has(id));
  }
  select.value = enabled.has(prior) ? prior : "";
}
