const el = (id) => document.getElementById(id);
const bytes = (text) => new TextEncoder().encode(text).length;

export function memoryPanel({ api, usd, refresh, bind, chat, insert }) {
  const form = el("memoryExtract"), submit = el("memorySubmit");
  const { model, budget, approved } = form.elements;
  const note = el("memoryText"), file = el("memoryFile"), status = el("memoryStatus");
  const suggestion = el("memorySuggestion"), result = el("memoryResult"), cost = el("memoryCost");
  let session, period, consent, active, revision = 0;

  const proposal = () => JSON.stringify([session, period, note.value, model.value, budget.value]);
  function display() {
    const locked = !!active;
    model.disabled = budget.disabled = file.disabled = el("memoryCopy").disabled = locked;
    note.readOnly = locked;
    approved.disabled = locked || !model.value || !note.value.trim() || !budget.checkValidity() || bytes(note.value) > 6000;
    submit.disabled = approved.disabled || !approved.checked || consent !== proposal();
    el("memorySave").disabled = !note.value.trim() || note.value.length > note.maxLength;
    el("memoryInsert").disabled = el("memorySave").disabled || bytes(note.value) > 6000;
    el("memoryApply").disabled = locked || !suggestion.value.trim();
  }
  function revoke() {
    consent = undefined;
    approved.checked = false;
    display();
  }
  function changed() {
    revision++;
    status.textContent = bytes(note.value) > 6000 ? "Bạn có thể lưu trên máy. Rút gọn ghi chú xuống 6.000 byte trước khi gửi cho AI." : "";
    revoke();
  }
  function replace(text) {
    if (!text.trim() || text.length > note.maxLength) {
      status.textContent = "Chọn một đoạn có nội dung, tối đa 6.000 ký tự. Bạn có thể dán phần cần dùng.";
      return false;
    }
    if (note.value && note.value !== text && !window.confirm("Thay nội dung ghi chú đang soạn?")) return false;
    note.value = text;
    changed();
    if (!status.textContent) status.textContent = "Đã đưa vào ghi chú trên trang. Chưa gửi cho AI.";
    return true;
  }
  function clear() {
    active = undefined;
    note.value = file.value = suggestion.value = cost.textContent = "";
    result.hidden = true;
    form.reset();
    changed();
  }
  note.oninput = changed;
  suggestion.oninput = display;
  model.onchange = budget.oninput = revoke;
  approved.onchange = () => {
    consent = approved.checked ? proposal() : undefined;
    display();
  };
  el("memoryClear").onclick = clear;
  el("memoryCopy").onclick = () => {
    const text = chat();
    if (text) replace(text);
    else status.textContent = "Mở một cuộc trò chuyện đã có câu trả lời hoặc dán đoạn cần dùng.";
  };
  file.onchange = async () => {
    const selected = file.files[0];
    file.value = "";
    if (!selected) return;
    const ticket = ++revision;
    revoke();
    try {
      if (!/\.txt$/i.test(selected.name) || selected.size > 24000) throw Error();
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer());
      if (ticket === revision && !active) replace(text);
    } catch {
      if (ticket === revision) status.textContent = "Chọn tệp .txt UTF-8 tối đa 24.000 byte.";
    }
  };
  el("memorySave").onclick = () => {
    const link = document.createElement("a");
    link.download = "StartupBot-ghi-chu.txt";
    link.href = URL.createObjectURL(new Blob([note.value], { type: "text/plain;charset=utf-8" }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  el("memoryInsert").onclick = () => {
    status.textContent = insert(note.value)
      ? "Đã chèn vào tin nhắn nháp. Chỉ gửi khi bạn bấm Gửi cho AI."
      : "Chọn Trò chuyện và kiểm tra tin nhắn sau khi chèn không vượt 6.000 byte.";
  };
  el("memoryApply").onclick = () => {
    if (replace(suggestion.value)) {
      result.hidden = true;
      suggestion.value = "";
    }
  };
  bind(form, async () => {
    if (active || form.hidden || !period || !approved.checked || consent !== proposal() || approved.disabled) return;
    if (!result.hidden && !window.confirm("Thay bản AI đề xuất trước bằng kết quả mới?")) return revoke();
    const task = crypto.randomUUID();
    const submittedView = session;
    const input = { task, period, step: 0, kind: "memory", operation: "step", approved: true,
      model: model.value, budget: Math.round(budget.valueAsNumber * 1e6), text: note.value };
    active = task;
    revision++;
    revoke();
    cost.textContent = "Đang rút ý chính. Xóa khỏi trang không hủy lượt đã gửi.";
    try {
      const response = await api("work", input);
      if (session !== submittedView || period !== input.period) return;
      if (active === task) {
        suggestion.value = response.reply;
        result.hidden = false;
        cost.textContent = "Đã dùng " + usd(response.cost) + " · Tạm giữ " + usd(response.pending) +
          (response.pending ? " · Đang đối soát. Kiểm tra mức dùng trước khi tiếp tục." : "");
      }
      try {
        await refresh();
      } catch {
        if (active === task) cost.textContent += " Chưa cập nhật được số dư. Bấm Cập nhật để kiểm tra.";
      }
    } catch (error) {
      if (active === task) cost.textContent = error.message + " Kiểm tra mức dùng trước khi thử lại.";
    } finally {
      if (active === task) active = undefined;
    }
  }, "submit", display);
  return (account) => {
    const grant = account?.period;
    if (!account || session !== account.view || period !== grant?.id) {
      clear();
      el("memoryPanel").open = false;
    }
    session = account?.view;
    period = grant?.id;
    const selected = model.value;
    model.replaceChildren();
    for (const id of ["", ...(account?.models ?? [])]) {
      const option = document.createElement("option");
      option.value = id;
      option.textContent = id || "Chọn mô hình";
      model.append(option);
    }
    if (account?.models.includes(selected)) model.value = selected;
    form.hidden = !grant || grant.frozen || account.state !== "active" || !account.models.length;
    revoke();
  };
}
