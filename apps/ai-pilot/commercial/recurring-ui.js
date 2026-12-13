export function routinePanel({ api, usd, bind, node }) {
  const section = document.getElementById("recurring");
  const form = document.getElementById("schedule");
  const model = form.elements.model;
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
      node(row, "p", item.model);
      const active = item.active && item.remaining > 0 && item.nextAt < item.expires && Date.now() < item.expires;
      node(
        row,
        "p",
        active
          ? new Date(item.nextAt).toLocaleString("vi-VN") + " · " + item.remaining + " lần còn lại"
          : "Đã dừng",
      );
      if (active)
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
      const quote = await api("routine", { ...input, operation: "quote" });
      if (ticket !== version || input.model !== model.value) return;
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
    model.replaceChildren();
    node(model, "option", "Chọn mô hình").value = "";
    for (const id of models) node(model, "option", id).value = id;
    model.value = models.includes(selected) ? selected : "";
    form.hidden = !id || account.period.frozen || account.state !== "active" || !models.length;
    info.textContent =
      "Múi giờ " +
      zone +
      ". Chỉ gửi nội dung đã duyệt cho AI. Không đọc thiết bị hoặc tự gửi kết quả cho người khác.";
    void load();
  };
}
