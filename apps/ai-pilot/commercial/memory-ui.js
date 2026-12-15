import { t } from "./billing-language.js";
const el = (id) => document.getElementById(id);
const bytes = (text) => new TextEncoder().encode(text).length;

export function memoryPanel({ api, usd, refresh, bind, chat, insert }) {
  const form = el("memoryExtract"), submit = el("memorySubmit");
  const { model, budget, approved } = form.elements;
  const note = el("memoryText"), file = el("memoryFile"), status = el("memoryStatus");
  const suggestion = el("memorySuggestion"), result = el("memoryResult"), cost = el("memoryCost");
  const undo = el("memoryUndo"), restore = el("memoryRestore");
  let previousNote, previousSuggestion;
  let session, period, consent, active, revision = 0;

  const proposal = () => JSON.stringify([session, period, note.value, model.value, budget.value]);
  function display() {
    const locked = !!active;
    model.disabled = budget.disabled = file.disabled = el("memoryCopy").disabled = locked;
    undo.disabled = restore.disabled = suggestion.readOnly = note.readOnly = locked;
    undo.hidden = previousNote === undefined;
    restore.hidden = previousSuggestion === undefined;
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
    status.textContent = bytes(note.value) > 6000 ? t("Bạn có thể lưu trên máy. Rút gọn ghi chú xuống 6.000 byte trước khi gửi cho AI.", "You can save this locally. Shorten the note to 6,000 bytes before sending it to AI.") : "";
    revoke();
  }
  function replace(text) {
    if (!text.trim() || text.length > note.maxLength) {
      status.textContent = t("Chọn một đoạn có nội dung, tối đa 6.000 ký tự. Bạn có thể dán phần cần dùng.", "Choose nonempty text up to 6,000 characters or paste just the part you need.");
      return false;
    }
    if (note.value !== text) previousNote = note.value;
    note.value = text;
    changed();
    if (!status.textContent) status.textContent = t("Đã đưa vào ghi chú trên trang. Chưa gửi cho AI.", "Added to this page. Nothing has been sent to AI.");
    return true;
  }
  function clear() {
    active = previousNote = previousSuggestion = undefined;
    note.value = file.value = suggestion.value = cost.textContent = "";
    result.hidden = true;
    form.reset();
    changed();
  }
  note.oninput = () => {
    previousNote = undefined;
    changed();
  };
  suggestion.oninput = () => {
    previousSuggestion = undefined;
    display();
  };
  undo.onclick = () => {
    if (active || previousNote === undefined) return;
    note.value = previousNote;
    previousNote = undefined;
    changed();
  };
  restore.onclick = () => {
    if (active || previousSuggestion === undefined) return;
    suggestion.value = previousSuggestion;
    previousSuggestion = undefined;
    status.textContent = t("Đã khôi phục đề xuất trước. Chi phí hiển thị vẫn là lượt gần nhất.", "Previous suggestion restored. The cost shown is still for the most recent request.");
    display();
  };
  model.onchange = budget.oninput = revoke;
  approved.onchange = () => {
    consent = approved.checked ? proposal() : undefined;
    display();
  };
  el("memoryClear").onclick = clear;
  el("memoryCopy").onclick = () => {
    const text = chat();
    if (text) replace(text);
    else status.textContent = t("Mở một cuộc trò chuyện đã có câu trả lời hoặc dán đoạn cần dùng.", "Open a chat with a reply or paste the text you need.");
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
      if (ticket === revision) status.textContent = t("Chọn tệp .txt UTF-8 tối đa 24.000 byte.", "Choose a UTF-8 .txt file up to 24,000 bytes.");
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
      ? t("Đã chèn vào tin nhắn nháp. Chỉ gửi khi bạn bấm Gửi cho AI.", "Inserted in your draft. Nothing is sent until you choose Send to AI.")
      : t("Chọn Trò chuyện và kiểm tra tin nhắn sau khi chèn không vượt 6.000 byte.", "Choose Chat and keep the combined message within 6,000 bytes.");
  };
  el("memoryApply").onclick = () => {
    if (replace(suggestion.value)) {
      result.hidden = true;
      suggestion.value = "";
      previousSuggestion = undefined;
      display();
    }
  };
  bind(form, async () => {
    if (active || form.hidden || !period || !approved.checked || consent !== proposal() || approved.disabled) return;
    const task = crypto.randomUUID();
    const submittedView = session;
    const input = { task, period, step: 0, kind: "memory", operation: "step", approved: true,
      model: model.value, budget: Math.round(budget.valueAsNumber * 1e6), text: note.value };
    active = task;
    revision++;
    revoke();
    cost.textContent = t("Đang rút ý chính. Xóa khỏi trang không hủy lượt đã gửi.", "Summarizing. Clearing the page does not cancel a submitted request.");
    try {
      const response = await api("work", input);
      if (session !== submittedView || period !== input.period) return;
      if (active === task) {
        previousSuggestion = result.hidden ? undefined : suggestion.value;
        suggestion.value = response.reply;
        result.hidden = false;
        cost.textContent = t("Đã dùng ", "Used ") + usd(response.cost) + t(" · Tạm giữ ", " · On hold ") + usd(response.pending) +
          (response.pending ? t(" · Đang đối soát. Kiểm tra mức dùng trước khi tiếp tục.", " · Final cost pending. Check usage before continuing.") : "");
      }
      try {
        await refresh();
      } catch {
        if (active === task) cost.textContent += t(" Chưa cập nhật được số dư. Bấm Cập nhật để kiểm tra.", " Could not refresh the balance. Choose Refresh to check.");
      }
    } catch (error) {
      if (active === task) cost.textContent = error.message + t(" Kiểm tra mức dùng trước khi thử lại.", " Check usage before retrying.");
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
      option.textContent = id || t("Chọn mô hình", "Select a model");
      model.append(option);
    }
    if (account?.models.includes(selected)) model.value = selected;
    form.hidden = !grant || grant.frozen || account.state !== "active" || !account.models.length;
    revoke();
  };
}
