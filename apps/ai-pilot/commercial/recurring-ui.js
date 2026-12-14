import { populateModels } from "./work-ui.js";
export function routinePanel({ api, usd, bind, node }) {
  const section = document.getElementById("recurring");
  const form = document.getElementById("schedule");
  const model = form.elements.model;
  const list = document.getElementById("schedules");
  const info = document.getElementById("scheduleInfo");
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let period,
    version = 0,
    listVersion = 0;
  function draw(data) {
    listVersion++;
    list.replaceChildren();
    for (const item of data.schedules) {
      const row = node(list, "section", "");
      node(row, "strong", item.prompt);
      node(row, "p", item.model);
      if (item.pauseReason) {
        const reason = {
          reconciliation_paused: "Đã dừng vì còn giao dịch AI đang đối soát.",
          budget_paused: "Đã dừng vì không đủ hạn mức AI.",
          quote_paused: "Đã dừng vì chi phí dự kiến vượt mức bạn đã duyệt.",
        }[item.pauseReason] ?? "Đã dừng.";
        node(row, "p", reason + " Còn " + item.remaining + " lượt chưa chạy. Lịch không tự chạy lại.");
        if (!form.hidden && item.timeZone === zone)
          bind(node(row, "button", "Điền lại lịch để xem mức chi"), () => {
            if (form.hidden || section.hidden || !row.isConnected) return;
            const hasDraft = model.value || form.elements.instruction.value || form.elements.time.value ||
              form.elements.runs.value !== form.elements.runs.defaultValue;
            if (hasDraft && !window.confirm("Thay nội dung đang soạn bằng lịch đã dừng?")) return;
            form.elements.instruction.value = item.prompt;
            form.elements.time.value = item.time;
            form.elements.runs.value = String(item.remaining);
            model.value = "";
            model.focus();
          });
        continue;
      }
      const active = item.active && item.remaining > 0 && item.nextAt < item.expires && Date.now() < item.expires;
      const pending = item.active && item.pendingDispatch;
      if (pending) node(row, "p", "Đang chờ gửi cho AI. Ngừng lịch chỉ hủy các lượt chưa gửi.");
      if (active || !pending) node(
        row,
        "p",
        active
          ? new Date(item.nextAt).toLocaleString("vi-VN") + " · " + item.remaining + " lần còn lại"
          : "Đã dừng",
      );
      if (active || pending)
        bind(node(row, "button", "Ngừng lịch"), async () => {
          const ticket = ++version;
          const result = await api("routine", { operation: "revoke", id: item.id, version: item.version });
          if (ticket === version) draw(result);
        });
    }
    for (const r of data.runs) {
      const labels = {
        completed: "Xong",
        incomplete: "Đã kết thúc nhưng câu trả lời không đầy đủ. Kiểm tra chi phí trong lịch sử.",
        skipped: "Bỏ qua",
        quote_paused: "Vượt mức chi đã duyệt. Lượt này chưa gọi AI và không bị tính phí.",
        budget_paused: "Không đủ hạn mức. Lượt này chưa gọi AI và không bị tính phí.",
        reconciliation_paused: "Đang đối soát giao dịch trước. Lượt này chưa gọi AI và không bị tính phí.",
        unconfirmed: "Chưa xác định",
        received: "Đang đối soát",
      };
      node(list, "p", new Date(r.due).toLocaleString("vi-VN") + " · " + (labels[r.status] ?? "Đang xử lý"));
      if (r.output) node(list, "pre", r.output);
    }
  }
  bind(
    form,
    async () => {
      if (!period || form.hidden || section.hidden || !model.value) return;
      const ticket = ++version;
      const input = {
        period,
        model: model.value,
        prompt: form.elements.instruction.value,
        time: form.elements.time.value,
        timeZone: zone,
        runs: form.elements.runs.valueAsNumber,
      };
      const unchanged = () =>
        input.model === model.value && input.prompt === form.elements.instruction.value &&
        input.time === form.elements.time.value && Object.is(input.runs, form.elements.runs.valueAsNumber);
      const quote = await api("routine", { ...input, operation: "quote" });
      if (ticket !== version || form.hidden || section.hidden || !unchanged()) return;
      if (quote.model !== input.model) throw new Error("Mô hình đã thay đổi. Vui lòng chọn lại.");
      if (
        !window.confirm(
          [
            input.prompt,
            quote.model,
            new Date(quote.nextAt).toLocaleString("vi-VN") + " · " + zone,
            input.runs + " lần · tối đa " + usd(quote.totalMicros),
            "Cho phép chạy khi đã đóng ứng dụng?",
          ].join("\n"),
        )
      )
        return;
      const result = await api("routine", {
        ...input,
        ...quote,
        id: crypto.randomUUID(),
        operation: "enable",
        consent: "schedule-commercial-ai",
      });
      if (ticket === version) {
        if (unchanged()) form.reset();
        draw(result);
      } else if (period === input.period) {
        await load();
      }
    },
    "submit",
  );
  async function load() {
    if (section.hidden || !section.open) return;
    const ticket = ++listVersion;
    const current = version;
    try {
      const data = await api("routine", { operation: "list" });
      if (ticket === listVersion && current === version) draw(data);
    } catch (error) {
      if (ticket === listVersion && current === version) info.textContent = error.message;
    }
  }
  section.ontoggle = load;
  return (account) => {
    const id = account?.period?.id;
    const selected = period === id ? model.value : "";
    if (period !== id || !account) {
      version++;
      list.replaceChildren();
      form.reset();
      section.open = false;
    }
    period = id;
    section.hidden = !account?.scheduling;
    const models = account?.models ?? [];
    populateModels(model, account);
    model.value = models.includes(selected) ? selected : "";
    form.hidden = !id || account.period.frozen || account.state !== "active" || !models.length;
    info.textContent =
      "Múi giờ " +
      zone +
      ". Chỉ gửi nội dung đã duyệt cho AI. Không đọc thiết bị hoặc tự gửi kết quả cho người khác.";
    void load();
  };
}
