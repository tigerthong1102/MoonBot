import { memoryPanel } from "./memory-ui.js";
import { sheetPanel } from "./sheet-ui.js";
const byId = (id) => document.getElementById(id);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function workPanel({ api, usd, refresh, bind }) {
  const form = byId("work"),
    output = byId("workLog"),
    progress = byId("workStatus");
  const { kind, model, text, budget, column, against, saveProgress } = form.elements;
  const parallel = form.elements.parallel;
  let canParallel = false;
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
    busy = false;
  const sheet = sheetPanel(form, progress, display);
  const memory = memoryPanel({ api, usd, refresh, bind,
    chat: () => !busy && job?.kind === "chat" ? output.textContent : "",
    insert(note) {
      if (busy || job?.done || kind.value !== "chat" || byId("workspace").hidden) return false;
      const draft = [text.value, note].filter(Boolean).join("\n\n");
      if (new TextEncoder().encode(draft).length > 6000) return false;
      text.value = draft;
      text.focus();
      display();
      return true;
    },
  });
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
    sheet.show(busy, job?.step);
    const workbook = kind.value === "workbook";
    if (workbook) saveProgress.checked = false;
    const eligible = canParallel && kind.value === "team";
    byId("parallelOption").hidden = !eligible;
    if (!eligible) parallel.checked = false;
    parallel.disabled = !!job || busy || saveProgress.checked;
    saveProgress.disabled = workbook || !!job || busy || parallel.checked;
    budget.min = parallel.checked ? "0.1" : "0.001";
    kind.disabled = budget.disabled = !!job || busy;
    back.hidden = !previous;
    back.disabled = list.disabled = busy || (workbook && !!job && !job.done);
    text.readOnly = busy || (!!job && job.kind !== "chat");
    stop.hidden = !job || job.done;
    send.disabled = form.hidden || busy || !!job?.done || !model.value || !sheet.ready(job?.step);
    model.disabled = busy;
    reset.hidden = !job && !busy && !text.value && !sheet.hasFile();
    reset.disabled = busy;
    send.textContent = job && job.kind !== "chat" ? "Tiếp tục" : "Gửi cho AI";
    if (workbook) send.textContent = job?.step ? "Gửi số liệu và viết báo cáo" : "Gửi câu hỏi để AI chọn cách tính";
    save.hidden = !output.textContent;
  }
  function clear() {
    epoch++;
    sheet.clear();
    form.reset();
    recent.replaceChildren();
    byId("savedPanel").open = false;
    job = undefined;
    output.textContent = progress.textContent = "";
    busy = false;
    display();
  }
  model.onchange = display;
  const names = { chat: "Trò chuyện", team: "Nhóm phân tích", sheet: "Báo cáo bảng tính" };
  function restoreModel(id) {
    model.value = Array.from(model.options).some((o) => !o.disabled && o.value === id) ? id : "";
  }
  function capture() {
    if (job?.kind === "workbook") return;
    if (!job && !text.value && !output.textContent && !sheet.hasFile()) return;
    return {
      job,
      kind: job?.step ? job.kind : kind.value,
      model: model.value,
      budget: budget.value,
      text: text.value,
      column: column.value,
      against: against.value,
      remember: saveProgress.checked,
      parallel: parallel.checked,
      log: output.textContent,
      progress: progress.textContent,
    };
  }
  bind(back, () => {
    if (busy || !previous || (job?.kind === "workbook" && !job.done)) return;
    const target = previous;
    previous = capture();
    clear();
    job = target.job;
    kind.value = target.kind;
    restoreModel(target.model);
    budget.value = target.budget;
    text.value = target.text;
    column.value = target.column;
    against.value = target.against;
    saveProgress.checked = target.remember;
    parallel.checked = !!target.parallel;
    output.textContent = target.log;
    progress.textContent = ["compare", "workbook"].includes(target.kind)
      ? "Chọn lại tệp và kiểm tra phần tổng hợp trước khi gửi."
      : target.progress;
    display();
  });
  function savedRow(item, ticket) {
    const info = { task: item.task, period, kind: item.kind, budget: item.budget };
    const row = document.createElement("article");
    const expiry = new Date(item.expires).toLocaleString("vi-VN");
    row.textContent =
      names[item.kind] +
      " · " +
      item.task.slice(0, 8) +
      " · " +
      item.steps +
      " bước · " +
      usd(item.cost) +
      " · Tạm giữ " +
      usd(item.pending) +
      (item.stopped ? " · Đã dừng" : "") +
      " · Đến " +
      expiry;
    const actions = document.createElement("div");
    row.append(actions);
    function button(label, operation) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      actions.append(b);
      bind(b, async () => {
        if (ticket !== epoch || busy || (job?.kind === "workbook" && !job.done)) return;
        if (
          operation === "forget" &&
          !window.confirm("Dừng việc này và xóa bản lưu trên máy chủ? Lịch sử chi phí vẫn được giữ.")
        )
          return;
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
                (part.question ? "Bạn\n" + part.question + "\n\n" : "") +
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
            ? "Chưa nhận được đầy đủ kết quả. Kiểm tra mức dùng trước khi tạo việc mới."
            : state.steps +
              " bước · Đã dùng " +
              usd(state.cost) +
              " · Tạm giữ " +
              usd(state.pending) +
              (state.done ? " · Đã kết thúc" : " · Chỉ chạy tiếp khi bạn bấm gửi.");
          display();
        } finally {
          if (ticket === epoch) {
            busy = false;
            display();
          }
        }
      });
    }
    button("Mở", "restore");
    if (!item.stopped) button("Dừng", "stop");
    button("Xóa bản lưu", "forget");
    return row;
  }
  bind(list, async () => {
    const ticket = epoch;
    recent.replaceChildren();
    const { jobs } = await api("work", { operation: "recent", period });
    if (ticket !== epoch) return;
    if (!jobs.length) recent.textContent = "Chưa có việc đã lưu trong kỳ này.";
    for (const item of jobs) recent.append(savedRow(item, ticket));
  });
  bind(reset, clear);
  parallel.onchange = saveProgress.onchange = display;
  kind.onchange = () => {
    sheet.clear();
    text.value = "";
    epoch++;
    recent.replaceChildren();
    display();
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
    progress.textContent = "Đang yêu cầu dừng. Bước đã gửi vẫn có thể tính phí.";
    display();
    try {
      await persistStop(current);
      if (job === current) progress.textContent = "Đã dừng các bước tiếp theo. Bước đã gửi vẫn có thể tính phí.";
    } catch (error) {
      if (job === current) progress.textContent = "Chưa xác nhận dừng. Kiểm tra việc đã lưu trước khi tiếp tục.";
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
      if (form.hidden || busy || job?.done || !text.value.trim() || !period || !model.value || !sheet.ready(job?.step)) return;
      if (new TextEncoder().encode(sheet.question(job?.step)).byteLength > 6000) {
        progress.textContent = "Rút ngắn nội dung gửi cho AI. Mỗi lượt tối đa 6.000 byte, kể cả phần tổng hợp.";
        return;
      }
      const selected = model.value;
      const ticket = epoch;
      job ??= {
        period,
        task: crypto.randomUUID(),
        kind: kind.value === "compare" ? "chat" : kind.value,
        budget: Math.round(budget.valueAsNumber * 1e6),
        saveProgress: saveProgress.checked,
        parallel: canParallel && kind.value === "team" && parallel.checked,
        step: 0,
      };
      const active = job;
      busy = true;
      display();
      try {
        do {
          if (model.value !== selected) throw new Error("Mô hình đã thay đổi. Vui lòng chọn lại.");
          progress.textContent =
            active.parallel && !active.step
              ? "Đang chờ 5 vai trò phân tích…"
              : "Đang xử lý bước " + (active.step + 1) + "…";
          const question = sheet.question(active.step);
          const stream = active.kind === "chat";
          const workbook = active.kind === "workbook";
          const content = workbook && active.step ? sheet.disclosure() : { text: question };
          let draft = "";
          const request = api(
            "work",
            { ...active, operation: "step", model: selected, ...content, stream },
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
          if (!active.step || active.kind === "chat") output.textContent += "Bạn\n" + question + "\n\n";
          for (const item of result.reviews ?? [result])
            output.textContent += labels[item.role] + " · " + selected + "\n" + item.reply + "\n\n";
          output.scrollTop = output.scrollHeight;
          active.step = result.steps;
          active.continuation = result.continuation;
          if (active.done) break;
          active.done = result.done;
          if (workbook && !active.done && active.step === 1) sheet.analyze(result.analysis);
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
          if (totals.stopped)
            progress.textContent += " · Đã dừng trước khi tổng hợp. Kiểm tra các bước đã tính phí.";
          if (workbook && !active.done && !totals.pending)
            progress.textContent += " · Đã tính tại máy. Kiểm tra số liệu trước khi gửi.";
          if (totals.pending || active.kind === "chat" || workbook) break;
        } while (!active.done && ticket === epoch);
        if (ticket === epoch) await refresh();
      } catch (error) {
        if (ticket !== epoch) return;
        progress.textContent = error.message + " Kiểm tra mức dùng trước khi tiếp tục.";
        if (error.code === "tool_result") {
          active.done = true;
          await refresh();
        }
      } finally {
        firstSteps.delete(active);
        if (ticket === epoch) {
          busy = false;
          display();
        }
      }
    },
    "submit",
    display,
  );
  return (account) => {
    const g = account?.period;
    memory(account);
    canParallel = g?.concurrency === 5;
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
  add("", "Chọn mô hình", false);
  for (const id of all) {
    const price = prices.get(id);
    const suffix = !enabled.has(id) ? " · Chưa khả dụng" :
      price ? " · USD/1M token ↑ " + price.prompt + " ↓ " + price.completion : "";
    add(id, id + suffix, !enabled.has(id));
  }
  select.value = enabled.has(prior) ? prior : "";
}
