import { t } from "./billing-language.js";

export function routinePanel({ api, usd, bind, node }) {
  const section = document.getElementById("recurring");
  const form = document.getElementById("schedule");
  const list = document.getElementById("schedules");
  const info = document.getElementById("scheduleInfo");
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let period,
    version = 0;
  function draw(data) {
    list.replaceChildren();
    for (const item of data.schedules) {
      const row = node(list, "section", "");
      node(row, "strong", item.prompt);
      const active = item.active && item.remaining > 0 && item.nextAt < item.expires && Date.now() < item.expires;
      node(
        row,
        "p",
        active
          ? new Date(item.nextAt).toLocaleString(t("vi-VN", "en-US")) + " · " + item.remaining + t(" lần còn lại", item.remaining === 1 ? " run left" : " runs left")
          : t("Đã dừng", "Stopped"),
      );
      if (active)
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
      };
      node(list, "p", new Date(r.due).toLocaleString(t("vi-VN", "en-US")) + " · " + (labels[r.status] ?? t("Đang xử lý", "In progress")));
      if (r.output) node(list, "pre", r.output);
    }
  }
  bind(
    form,
    async () => {
      if (!period || form.hidden || section.hidden) return;
      const ticket = ++version;
      const input = {
        period,
        prompt: form.elements.instruction.value,
        time: form.elements.time.value,
        timeZone: zone,
        runs: form.elements.runs.valueAsNumber,
      };
      const quote = await api("routine", { ...input, operation: "quote" });
      if (ticket !== version) return;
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
        form.reset();
        draw(result);
      }
    },
    "submit",
  );
  async function load() {
    if (section.hidden || !section.open) return;
    const ticket = ++version;
    try {
      const data = await api("routine", { operation: "list" });
      if (ticket === version) draw(data);
    } catch (error) {
      if (ticket === version) info.textContent = error.message;
    }
  }
  section.ontoggle = load;
  return (account) => {
    const id = account?.period?.id;
    if (period !== id || !account) {
      version++;
      list.replaceChildren();
      form.reset();
      section.open = false;
    }
    period = id;
    section.hidden = !account?.scheduling;
    form.hidden =
      !id ||
      account.period.frozen ||
      account.state !== "active" ||
      !account.models.includes("openai/gpt-4.1-mini");
    info.textContent =
      t("Múi giờ ", "Time zone · ") +
      zone +
      t(". Chỉ gửi nội dung đã duyệt cho AI. Không đọc thiết bị hoặc tự gửi kết quả cho người khác.", ". Only approved instructions go to AI. Scheduled tasks cannot read your device or send results to others.");
    void load();
  };
}
