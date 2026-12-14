import { populateModels } from "./work-ui.js";
import { t } from "./billing-language.js";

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
          reconciliation_paused: t("Đã dừng vì còn giao dịch AI đang đối soát.", "Paused while a previous AI charge is being confirmed."),
          budget_paused: t("Đã dừng vì không đủ hạn mức AI.", "Paused because your remaining allowance is too low."),
          quote_paused: t("Đã dừng vì chi phí dự kiến vượt mức bạn đã duyệt.", "Paused because the estimate exceeds your approved limit."),
        }[item.pauseReason] ?? t("Đã dừng.", "Paused.");
        node(row, "p", reason + t(" Còn ", " ") + item.remaining +
          t(" lượt chưa chạy. Lịch không tự chạy lại.", item.remaining === 1
            ? " run left. This schedule will not restart automatically."
            : " runs left. This schedule will not restart automatically."));
        if (!form.hidden && item.timeZone === zone)
          bind(node(row, "button", t("Điền lại lịch để xem mức chi", "Review this schedule and its cost")), () => {
            if (form.hidden || section.hidden || !row.isConnected) return;
            const hasDraft = model.value || form.elements.instruction.value || form.elements.time.value ||
              form.elements.runs.value !== form.elements.runs.defaultValue;
            if (hasDraft && !window.confirm(t("Thay nội dung đang soạn bằng lịch đã dừng?", "Replace your draft with the paused schedule?"))) return;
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
      if (pending) node(row, "p", t("Đang chờ gửi cho AI. Ngừng lịch chỉ hủy các lượt chưa gửi.", "Waiting to send to AI. Stopping cancels only runs that have not been sent."));
      if (active || !pending) node(
        row,
        "p",
        active
          ? new Date(item.nextAt).toLocaleString(t("vi-VN", "en-US")) + " · " + item.remaining + t(" lần còn lại", item.remaining === 1 ? " run left" : " runs left")
          : t("Đã dừng", "Stopped"),
      );
      if (active || pending)
        bind(node(row, "button", t("Ngừng lịch", "Stop schedule")), async () => {
          const ticket = ++version;
          const result = await api("routine", { operation: "revoke", id: item.id, version: item.version });
          if (ticket === version) draw(result);
        });
    }
    for (const r of data.runs) {
      const labels = {
        completed: t("Xong", "Completed"),
        incomplete: t("Đã kết thúc nhưng câu trả lời không đầy đủ. Kiểm tra chi phí trong lịch sử.", "The response is incomplete. Check your usage history for charges."),
        skipped: t("Bỏ qua", "Skipped"),
        unconfirmed: t("Chưa xác định", "Unconfirmed"),
        received: t("Đang đối soát", "Checking cost"),
        quote_paused: t("Vượt mức chi đã duyệt. Lượt này chưa gọi AI và không bị tính phí.", "The estimate exceeded your limit. No AI request or charge was made."),
        budget_paused: t("Không đủ hạn mức. Lượt này chưa gọi AI và không bị tính phí.", "Insufficient allowance. No AI request or charge was made."),
        reconciliation_paused: t("Đang đối soát giao dịch trước. Lượt này chưa gọi AI và không bị tính phí.", "A prior charge is being confirmed. No new AI request or charge was made."),
      };
      node(list, "p", new Date(r.due).toLocaleString(t("vi-VN", "en-US")) + " · " + (labels[r.status] ?? t("Đang xử lý", "In progress")));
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
      if (quote.model !== input.model) throw new Error(t("Mô hình đã thay đổi. Vui lòng chọn lại.", "The model changed. Select it again."));
      if (
        !window.confirm(
          [
            input.prompt,
            quote.model,
            new Date(quote.nextAt).toLocaleString(t("vi-VN", "en-US")) + " · " + zone,
            input.runs + t(" lần · tối đa ", input.runs === 1 ? " run · maximum " : " runs · maximum ") + usd(quote.totalMicros),
            t("Cho phép chạy khi đã đóng ứng dụng?", "Allow this task to run while the app is closed?"),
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
      t("Múi giờ ", "Time zone · ") +
      zone +
      t(". Chỉ gửi nội dung đã duyệt cho AI. Không đọc thiết bị hoặc tự gửi kết quả cho người khác.", ". Only approved instructions go to AI. Scheduled tasks cannot read your device or send results to others.");
    void load();
  };
}
