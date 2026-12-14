const $ = (id) => document.getElementById(id);
const main = document.querySelector("main");
const labels = {
  heading: ["Mobile conversations", "Hội thoại trên điện thoại"],
  intro: [
    "Use the same email as on your phone. Only saved account chats appear here. Your computer stays private.",
    "Dùng email bạn đã đăng nhập trên điện thoại. Chỉ các cuộc trò chuyện đã lưu vào tài khoản xuất hiện ở đây. Tệp và công việc riêng trên máy vẫn ở máy.",
  ],
  codeLabel: ["Email code", "Mã xác minh qua email"],
  saving: ["Save chats to my account", "Lưu lịch sử chat vào tài khoản của tôi"],
  loginButton: ["Send code", "Gửi mã"],
  sign: ["Sign in", "Đăng nhập"],
  change: ["Change email or resend", "Đổi email hoặc gửi lại mã"],
  phoneOnly: [
    "Continue this personal OpenAI conversation on your phone.",
    "Hãy tiếp tục cuộc trò chuyện dùng khóa OpenAI cá nhân trên điện thoại.",
  ],
  historyFull: [
    "Your history is full. Manage saved chats on your phone.",
    "Lịch sử đã đầy. Hãy quản lý hội thoại đã lưu trên điện thoại.",
  ],
  create: ["New chat", "Chat mới"],
  budget: [
    "Shared AI budget reached. Your draft is here. Try again when the budget resets.",
    "Đã chạm hạn mức AI chung. Bản nháp vẫn còn. Hãy thử lại khi hạn mức được cấp lại.",
  ],
  quota: [
    "AI limit reached. Check your allowance or try again later.",
    "Đã chạm hạn mức AI. Kiểm tra số dư hoặc thử lại sau.",
  ],
  full: ["Start a new chat to continue.", "Hãy mở cuộc trò chuyện mới để tiếp tục."],
  refresh: ["Refresh", "Làm mới"],
  logout: ["Sign out", "Đăng xuất"],
  older: ["Earlier messages", "Tin nhắn trước"],
  terms: [
    "I agree to send this chat to the AI provider and use the configured account balance or personal key.",
    "Tôi đồng ý gửi hội thoại này cho nhà cung cấp AI và dùng số dư hoặc khóa cá nhân đã cấu hình.",
  ],
  send: ["Send", "Gửi"],
  prompt: ["Message", "Tin nhắn"],
  threads: ["Conversation", "Cuộc trò chuyện"],
  loading: ["Connecting…", "Đang kết nối…"],
  sending: ["Waiting for AI…", "Đang chờ AI…"],
  waiting: ["Waiting for an answer on another device…", "Đang chờ câu trả lời từ thiết bị khác…"],
  invalid: ["Check the email, code and required choices.", "Kiểm tra email, mã xác minh và các lựa chọn bắt buộc."],
  code: ["Check the code or request another.", "Kiểm tra lại mã hoặc yêu cầu mã mới."],
  denied: ["This account does not have access.", "Tài khoản này chưa được cấp quyền."],
  expired: [
    "Session ended. Reopen Mobile account to sign in.",
    "Phiên đã kết thúc. Mở lại Tài khoản di động để đăng nhập.",
  ],
  balance: [
    "Insufficient balance. Check usage on your phone.",
    "Không đủ số dư. Kiểm tra mức sử dụng trên điện thoại.",
  ],
  limit: ["Too many requests. Try again later.", "Quá nhiều yêu cầu. Vui lòng thử lại sau."],
  unavailable: [
    "Cannot connect. Check your network and try again.",
    "Chưa kết nối được. Kiểm tra mạng và thử lại.",
  ],
  uncertain: [
    "Delivery unconfirmed. Refresh, then retry the same message if missing.",
    "Chưa xác nhận được tin đã gửi. Làm mới, rồi gửi lại đúng tin đó nếu còn thiếu.",
  ],
  conflict: [
    "Conversation changed. Refresh before continuing.",
    "Hội thoại đã thay đổi. Hãy làm mới trước khi tiếp tục.",
  ],
  removed: [
    "This conversation is unavailable. Refresh to open the current one.",
    "Hội thoại này không còn khả dụng. Làm mới để mở hội thoại hiện tại.",
  ],
  offline: [
    "Live updates paused. Refresh to reconnect.",
    "Đã tạm dừng cập nhật trực tiếp. Bấm Làm mới để kết nối lại.",
  ],
  confirm: [
    "Sign out on this computer? This may pause scheduled AI tasks on your account. Close the window instead to clear only this local session.",
    "Đăng xuất trên máy này có thể tạm dừng các tác vụ AI đã lên lịch trong tài khoản. Nếu chỉ muốn xóa phiên cục bộ, hãy đóng cửa sổ. Bạn vẫn muốn đăng xuất?",
  ],
  opening: ["Open this action on your phone.", "Mở thao tác này trên điện thoại."],
  empty: ["Start a conversation here or on your phone.", "Bắt đầu trò chuyện tại đây hoặc trên điện thoại."],
};
let locale = 0,
  view,
  timer,
  busy = false,
  pending = false,
  signed = false,
  ended = false;
const t = (key) => (labels[key] ?? labels.unavailable)[locale];
const status = (key) => {
  $("status").textContent = key ? t(key) : "";
};
const drafts = new Map();
const receipts = new Map();
let sendError;
function expire() {
  if (ended) return;
  ended = true;
  signed = false;
  view = undefined;
  clearTimeout(timer);
  drafts.clear();
  receipts.clear();
  main.remove();
  $("login").remove();
  $("logout").hidden = true;
  status("expired");
}
function controls() {
  if (ended) return;
  for (const id of ["loginButton", "logout", "change", "threads", "refresh", "older", "otp", "save"])
    $(id).disabled = busy;
  $("email").readOnly = busy || !$("verify").hidden;
  $("loginButton").disabled = busy || (!$("verify").hidden && !$("save").checked);
  $("create").disabled = busy || !view;
  $("send").disabled = busy || !view || view.phoneOnly || !$("prompt").value.trim() || !$("consent").checked;
  $("prompt").disabled = !view || view.phoneOnly;
  $("consent").disabled = !view || view.phoneOnly;
}
function queue() {
  if (!signed || ended) return;
  pending = true;
  if (busy || document.hidden) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (pending && !busy && !document.hidden) run(() => read(view?.id), true);
  }, 250);
}
async function run(work, silent = false) {
  if (busy || ended) return;
  busy = true;
  controls();
  if (!silent) status("loading");
  try {
    await work();
  } catch (err) {
    if (ended) return;
    if (err.message === "expired") return expire();
    if (err.message === "removed") {
      sendError = undefined;
      drafts.clear();
      receipts.clear();
      view = undefined;
      $("prompt").value = "";
      $("transcript").replaceChildren();
      $("older").hidden = true;
      $("threads").replaceChildren();
    }
    status(err.message);
  } finally {
    busy = false;
    controls();
    if (pending) queue();
  }
}
async function call(op, args) {
  const result = await window.account.request(op, args);
  if (result.error) throw Error(result.error);
  return result;
}
async function read(threadId, before) {
  pending = false;
  const data = await call("read", { threadId, before });
  if (ended) return;
  const changed = data.viewId !== view?.viewId;
  const scroller = $("history");
  const follow = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 64;
  const oldHeight = scroller.scrollHeight;
  if (changed) {
    if (data.id === view?.id) {
      drafts.delete(view.viewId);
      receipts.delete(view.viewId);
    }
    sendError = undefined;
    $("prompt").value = drafts.get(data.viewId) || "";
    $("consent").checked = false;
  }
  if (!changed && view) {
    const first = view.messages.findIndex((m) => m.id === data.messages[0]?.id);
    if (before) data.messages.push(...view.messages);
    else if (first > 0 && data.before) {
      data.messages.unshift(...view.messages.slice(0, first));
      data.before = view.before;
    }
  }
  if (changed || JSON.stringify(data.messages) !== JSON.stringify(view.messages)) {
    $("transcript").replaceChildren(
      ...data.messages.map((m) => {
        const node = document.createElement("article");
        node.className = m.role === "user" ? "user" : "bot";
        node.textContent = m.text ?? t("opening");
        node.dir = "auto";
        return node;
      }),
    );
    $("older").hidden = !data.before;
    if (before) scroller.scrollTop += scroller.scrollHeight - oldHeight;
    else if (changed || follow) scroller.scrollTop = scroller.scrollHeight;
  }
  if (data.delivered) {
    const sent = receipts.get(data.viewId);
    receipts.delete(data.viewId);
    if (sent === $("prompt").value) {
      drafts.delete(data.viewId);
      $("prompt").value = "";
    }
    sendError = undefined;
  }
  view = data;
  $("threads").replaceChildren(
    ...data.threads.map((row) => new Option(row.title, row.id, false, row.id === data.id)),
  );
  if (view.phoneOnly) return status("phoneOnly");
  if (receipts.has(view.viewId)) return status("uncertain");
  if (sendError) return status(sendError);
  status(data.threads.find((row) => row.id === data.id)?.busy ? "waiting" : data.messages.length ? "" : "empty");
}
$("login").onsubmit = (event) => {
  event.preventDefault();
  run(async () => {
    if ($("verify").hidden) {
      await call("code", { email: $("email").value.trim() });
      $("verify").hidden = $("change").hidden = false;
      $("otp").required = true;
      $("loginButton").textContent = t("sign");
      status();
      requestAnimationFrame(() => $("otp").focus());
    } else {
      await call("login", { otp: $("otp").value.trim(), save: $("save").checked });
      $("otp").value = $("email").value = "";
      signed = true;
      $("login").hidden = true;
      main.hidden = $("logout").hidden = false;
      await read();
    }
  });
};
$("change").onclick = () => {
  $("verify").hidden = $("change").hidden = true;
  $("otp").required = $("save").checked = false;
  $("otp").value = "";
  $("loginButton").textContent = t("loginButton");
  status();
  controls();
  $("email").focus();
};
$("compose").onsubmit = (event) => {
  event.preventDefault();
  if ($("send").disabled) return;
  const text = $("prompt").value;
  if (receipts.has(view.viewId) && receipts.get(view.viewId) !== text) return status("uncertain");
  run(async () => {
    status("sending");
    sendError = undefined;
    receipts.set(view.viewId, text);
    try {
      await call("send", { viewId: view.viewId, threadId: view.id, text, consent: $("consent").checked });
    } catch (error) {
      if (error.message !== "uncertain" && view) receipts.delete(view.viewId);
      sendError = error.message;
      throw error;
    }
    receipts.delete(view.viewId);
    if ($("prompt").value === text) {
      $("prompt").value = "";
      drafts.delete(view.viewId);
    }
    await read(view.id);
  });
};
$("create").onclick = () =>
  run(async () => {
    const result = await call("create", { viewId: view.viewId });
    await read(result.id);
  });
$("threads").onchange = () => {
  const target = $("threads").value;
  $("threads").value = view.id;
  run(() => read(target));
};
$("logout").onclick = () => {
  if (confirm(t("confirm")))
    run(async () => {
      await call("logout");
      window.close();
    });
};
$("refresh").onclick = () => run(() => read(view?.id));
$("older").onclick = () => run(() => read(view.id, view.before));
$("save").onchange = $("consent").onchange = controls;
$("prompt").oninput = () => {
  if (sendError && sendError !== "uncertain") {
    sendError = undefined;
    status();
  }
  if (view) drafts.set(view.viewId, $("prompt").value);
  controls();
};
window.account.listen((event) => {
  if (event === "expired") expire();
  else if (event === "refresh") queue();
  else if (signed) status("offline");
});
document.addEventListener("visibilitychange", queue);
window.addEventListener("focus", queue);
call("info").then(({ language, host }) => {
  locale = (language || navigator.language).startsWith("vi") ? 1 : 0;
  document.documentElement.lang = locale ? "vi" : "en";
  for (const key of Object.keys(labels)) {
    if (!$(key)) continue;
    if (key === "prompt" || key === "threads") $(key).setAttribute("aria-label", t(key));
    else $(key).textContent = t(key);
  }
  $("prompt").placeholder = t("prompt");
  $("host").textContent = host;
  $("login").hidden = false;
  controls();
  $("email").focus();
});
