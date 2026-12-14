import { rateEditor } from "./rate-ui.js";
import { vnd, payos, payosRateSettings } from "./payos-ui.js";
import { noticeSettings, allowanceProgress, renderAllowanceNotice, renderSandboxExposure, renderUsage } from "./usage-ui.js";
import { routinePanel } from "./recurring-ui.js";
import { workPanel, populateModels } from "./work-ui.js";
import { accountLookup } from "./account-lookup-ui.js";
const el = (id) => document.getElementById(id);
const usd = (n) =>
  n == null ? "đang đối soát" : "$" + (n / 1000000).toLocaleString("en-US", { maximumFractionDigits: 6 });
const date = (n) => (n ? new Date(n).toLocaleDateString("vi-VN") : "—");
const msg = (t) => {
  el("notice").textContent = t;
};
const node = (parent, tag, text) => {
  const e = document.createElement(tag);
  e.textContent = text;
  parent.append(e);
  return e;
};
const errors = {
  subscription_changed: "Thông tin thuê bao đã thay đổi. Hãy cập nhật và xem lại trước khi xác nhận.",
  stale_notices: "Mốc cảnh báo vừa thay đổi. Hãy tải lại trước khi lưu.",
  invalid_notices: "Nhập ba số nguyên tăng dần từ 1 đến 99.",
  invalid_otp: "Mã không đúng hoặc đã hết hạn. Kiểm tra mã mới nhất hoặc gửi lại mã.",
  invalid_email: "Kiểm tra lại địa chỉ email.",
  otp_limited: "Bạn đã yêu cầu mã nhiều lần. Vui lòng chờ một phút rồi thử lại.",
  team_capacity: "Gói hiện tại chưa bật năm lượt đồng thời. Chọn nhóm tuần tự.",
  opc_busy: "Máy chủ đang bận. Bước này chưa gọi AI. Có thể tiếp tục sau.",
  invalid_column: "Mỗi dòng cần một số nguyên, tối đa 500 dòng.",
  tool_result: "AI không chọn được phép tính hợp lệ. Lượt này có thể đã tính phí. Chọn Việc mới để bắt đầu lại.",
  invalid_work: "Kiểm tra độ dài nội dung, số bước và ngân sách.",
  task_budget: "Đã dừng vì ngân sách của việc này không đủ cho bước tiếp theo.",
  work_changed: "Bước này đã gửi hoặc trạng thái công việc thay đổi.",
  rate_limit: "Đã đạt giới hạn lượt gọi trong một phút. Hãy chờ trước khi tiếp tục.",
  invalid_draft: "Nội dung quá dài hoặc chưa hợp lệ. Rút ngắn yêu cầu hoặc bắt đầu việc mới.",
  stale_catalog: "Danh mục đã thay đổi. Hãy cập nhật và kiểm tra lại trước khi chọn gói.",
  renewal_shortfall: "Tạm ngừng nhận đơn mới và nâng gói. Hạn mức đã mua không thay đổi.",
  sale_paused: "Gói đang tạm dừng bán.",
  price_reused: "Hãy tạo mã giá mới trên Paddle cho phiên bản này.",
  price_review: "Kiểm tra giá tháng USD, mã sản phẩm và trạng thái giá trên Paddle.",
  paddle_id: "Kiểm tra mã giá Paddle bắt đầu bằng pri_.",
  invalid_catalog: "Kiểm tra tên, mô hình đã chọn và giới hạn từng gói.",
  five_hour_limit: "Đã chạm giới hạn 5 giờ của Plus. Kiểm tra lúc hạn mức bắt đầu phục hồi.",
  daily_limit: "Đã chạm giới hạn trong 24 giờ gần nhất của kỳ này.",
  weekly_limit: "Đã chạm giới hạn trong 7 ngày gần nhất của kỳ này.",
  stale_referral_policy: "Chính sách đã thay đổi. Hãy cập nhật và kiểm tra lại trước khi xác nhận.",
  payout_method: "Phương thức chưa được phê duyệt cho khoản này.",
  payout_amount: "Tổng tiền không khớp hoặc chưa đạt ngưỡng.",
  router_429: "Nhà cung cấp đang giới hạn tốc độ. Lần này chưa tính phí. Hãy chờ rồi thử lại.",
  identity_unavailable: "Dịch vụ tài khoản đang bận. Hãy cập nhật lại sau.",
  service_paused: "Tạm dừng dịch vụ.",
  pending_reconciliation: "Đang đối soát yêu cầu trước. Hãy kiểm tra lại sau.",
  allowance_exhausted: "Hạn mức khả dụng không đủ.",
  funding_unknown:
    "Chưa xác minh được ngân sách workspace thử. Cập nhật trạng thái trước khi gửi lượt Managed mới.",
  funding_low:
    "Ngân sách đã kiểm tra chưa đủ để trang trải các cam kết hiện tại. Hãy chờ hoặc dùng BYOK hay mô hình cục bộ.",
  staging_limit: "Đã đạt giới hạn cấp phát của môi trường thử. Không thể mở thêm lượt Managed lúc này.",
  workspace_budget: "Đã chạm giới hạn chi của workspace thử. Hãy chờ hoặc dùng BYOK hay mô hình cục bộ.",
  no_active_period: "Chưa có kỳ sử dụng hoạt động.",
  model_unavailable: "Mô hình chưa khả dụng. Bạn có thể chọn mô hình khác.",
  staging_only: "Tài khoản chưa được mời.",
  payos_disabled: "Kênh payOS chưa mở.",
  payos_review: "Đang đối soát đơn payOS. Không thanh toán lại.",
  payos_unavailable: "Chưa xác nhận được trạng thái từ payOS. Kiểm tra đơn trước khi thử lại.",
  invalid_vnd: "Giá VND không hợp lệ. Hãy cập nhật bảng giá.",
  checkout_domain: "Chưa mở được trang thanh toán. Kiểm tra đơn trước khi tiếp tục.",
  checkout_in_review: "Đơn đang chờ kiểm tra. Không thanh toán lại.",
};
let checkingCheckout = new URLSearchParams(location.search).get("checkout") === "returned";
let checkoutTimer,
  polls = 0,
  latestRefresh = 0;
let view,
  epoch = 0;
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("startupbot-commercial") : null;
function clearView() {
  clearTimeout(checkoutTimer);
  checkingCheckout = false;
  latestRefresh++;
  epoch++;
  view = undefined;
  el("member").hidden = true;
  el("preview").hidden = true;
  el("logout").hidden = true;
  el("login").hidden = false;
  panel();
  schedules();
  resetTask();
  el("draft").elements.text.value = "";
  for (const id of ["identity", "answer", "summary", "plans", "history", "referral", "admin"])
    el(id).replaceChildren();
}
channel?.addEventListener("message", () => {
  clearView();
  location.reload();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    clearView();
    location.reload();
  }
});
async function checkoutRequest(path, data) {
  const ticket = epoch;
  try {
    return await api(path, data);
  } catch (error) {
    if (ticket === epoch && view) await refresh();
    throw error;
  }
}
async function api(path, data = {}, onDelta) {
  const ticket = epoch;
  const response = await fetch("/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...data, view }),
    redirect: "error",
  });
  let result;
  if (onDelta && response.headers.get("content-type")?.startsWith("application/x-ndjson")) {
    let buffer = "";
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (ticket !== epoch) throw Error("Phiên đã thay đổi.");
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop();
        for (const line of lines) {
          const part = JSON.parse(line);
          if (part.error === "signed_out" || part.error === "view_changed") {
            clearView();
            throw new Error("Vui lòng đăng nhập.");
          }
          if (part.error) throw Error(errors[part.error] ?? errors.pending_reconciliation);
          if (part.text) onDelta(part.text);
          if (part.result) result = part.result;
        }
      }
      if (buffer || !result) throw Error(errors.pending_reconciliation);
    } finally {
      await reader.cancel().catch(() => {});
    }
  } else result = await response.json();
  if (ticket !== epoch) throw new Error("Phiên đã thay đổi.");
  if (result.error === "view_changed") {
    clearView();
    location.reload();
    throw new Error("Tài khoản đã thay đổi.");
  }
  if (response.status === 401) {
    clearView();
    throw new Error("Vui lòng đăng nhập.");
  }
  if (!response.ok)
    throw Object.assign(new Error(errors[result.error] ?? "Chưa hoàn tất. Kiểm tra trạng thái trước khi thử lại."), { code: result.error });
  if (path === "account") view = result.view;
  return result;
}
function bind(e, fn, type = "click", render) {
  e.addEventListener(type, async (event) => {
    event.preventDefault();
    const button = e.querySelector("button") ?? e;
    if (button.disabled) return;
    button.disabled = true;
    msg("");
    try {
      await fn();
    } catch (error) {
      msg(error.message);
    } finally {
      button.disabled = false;
      if (e === el("draft")) e.elements.model.onchange?.();
      render?.();
    }
  });
}
function action(parent, title, fn) {
  bind(node(parent, "button", title), fn);
}
const panel = workPanel({ api, usd, refresh, bind });
const schedules = routinePanel({ api, usd, bind, node });
const fields = (id) => Object.fromEntries(new FormData(el(id)));
const sign = el("sign");
const authNotice = el("loginStatus");
const sendCode = async (verify) => {
  if (el("submit").disabled) return;
  const { email, otp } = sign.elements;
  for (const id of ["submit", "resend", "editEmail"]) el(id).disabled = true;
  email.readOnly = otp.readOnly = true;
  authNotice.textContent = verify ? "Đang xác minh…" : "Đang gửi mã…";
  try {
    if (verify) {
      await api("login", fields("sign"));
      otp.value = "";
      channel?.postMessage("changed");
      location.reload();
      return;
    }
    await api("otp", { email: email.value });
    for (const id of ["code", "resend", "editEmail"]) el(id).hidden = false;
    otp.required = true;
    otp.value = "";
    el("submit").textContent = "Đăng nhập";
    authNotice.textContent = "Kiểm tra email và nhập mã mới nhất trong 10 phút.";
  } catch (error) {
    authNotice.textContent = error.message;
    if (verify) otp.select();
  } finally {
    email.readOnly = !el("code").hidden;
    otp.readOnly = false;
    for (const id of ["submit", "resend", "editEmail"]) el(id).disabled = false;
    if (!el("code").hidden) otp.focus();
  }
};
sign.addEventListener("submit", (event) => {
  event.preventDefault();
  void sendCode(!el("code").hidden);
});
el("resend").addEventListener("click", () => void sendCode(false));
el("editEmail").addEventListener("click", () => {
  for (const id of ["code", "resend", "editEmail"]) el(id).hidden = true;
  sign.elements.otp.value = "";
  sign.elements.otp.required = false;
  sign.elements.email.readOnly = false;
  el("submit").textContent = "Nhận mã";
  authNotice.textContent = "";
  sign.elements.email.select();
});
bind(el("logout"), async () => {
  const result = await api("logout");
  clearView();
  channel?.postMessage("changed");
  location.replace(result.issuerUnavailable ? "/?logout=local" : "/");
});
bind(el("refresh"), refresh);
let previous = "";
function resetTask() {
  previous = "";
  el("answer").replaceChildren();
  el("resetTask").hidden = true;
  el("draft").reset();
  el("draft").elements.task.disabled = false;
  el("draft").elements.model.onchange?.();
}
bind(el("resetTask"), resetTask);
bind(
  el("draft"),
  async () => {
    const { text, model } = fields("draft");
    const form = el("draft").elements;
    const task = form.task.value;
    if (!model || !text.trim() || new TextEncoder().encode(text + previous).length > 12000)
      throw new Error(errors.invalid_draft);
    el("resetTask").disabled = form.task.disabled = form.model.disabled = form.text.readOnly = true;
    try {
      const { reply, cost, pending } = await api("draft", {
        task,
        previous,
        text,
        model,
        id: crypto.randomUUID(),
      });
      previous = reply;
      form.text.value = "";
      const log = el("answer");
      if (log.childElementCount >= 8) log.firstElementChild.remove();
      const turn = node(log, "section", "");
      node(turn, "strong", "Bạn");
      node(turn, "p", text);
      node(turn, "strong", model + " · " + usd(pending ? null : cost));
      node(turn, "p", reply);
      el("resetTask").hidden = false;
      await refresh();
    } finally {
      el("resetTask").disabled = form.model.disabled = form.text.readOnly = false;
      form.task.disabled = Boolean(previous);
    }
  },
  "submit",
);
function dollars(cents) {
  return "$" + (cents / 100).toFixed(cents % 100 ? 2 : 0);
}
function monthlyTerms(p) {
  return p.name + " · " + dollars(p.amount) + "/tháng trước thuế · Hạn mức AI " + usd(p.allowance);
}
function renderReceipt(parent, p) {
  if (p.currency === "VND") {
    node(parent, "p", date(p.start) + " · " + p.plan + " · payOS · " + vnd(p.amount) + (p.frozen ? " · Tạm giữ" : ""));
    return;
  }
  const card = node(parent, "article", "");
  card.className = "receipt";
  node(card, "strong", p.name ?? p.plan);
  node(card, "small", date(p.start) + " · " + (p.invoice ?? "Chờ hóa đơn"));
  const lines = node(card, "dl", "");
  function line(label, cents) {
    node(lines, "dt", label);
    node(lines, "dd", dollars(cents));
  }
  if (Number.isSafeInteger(p.amount)) {
    line("Giá trước thuế", p.amount);
    if (Number.isSafeInteger(p.tax)) {
      line("Thuế", p.tax);
      line("Tổng ban đầu", p.amount + p.tax);
    }
  }
  if (p.resolution) {
    const label = {
      partial: "Hoàn một phần",
      pending: "Đang chờ",
      review: "Đang kiểm tra",
      refunded: "Đã hoàn toàn bộ",
      disputed: "Đang tranh chấp",
      restored: "Đã khôi phục",
    }[p.resolution];
    node(card, "strong", label ?? "Đang kiểm tra");
    if (["partial", "refunded", "restored"].includes(p.resolution) && Number.isSafeInteger(p.subtotal)) {
      if (Number.isSafeInteger(p.retainedTax)) {
        node(card, "p", "Còn lại " + dollars(p.subtotal + p.retainedTax) + " (đã gồm thuế)");
      } else node(card, "p", "Còn lại trước thuế " + dollars(p.subtotal));
    }
  }
  if (p.frozen) node(card, "p", "Tạm giữ");
}
async function manage(action, account, plan) {
  const { url } = await api("manage", {
    action,
    plan: plan?.id,
    amount: plan?.amount,
    revision: account?.revision,
    subscriptionView: account?.subscriptionView,
  });
  if (url) location.assign(url);
  else await refresh();
}
function commissionRow(root, row) {
  const card = node(root, "article", "");
  card.className = "receipt";
  const label = {
    approved: "Đã duyệt",
    pending: "Chờ duyệt",
    withheld: "Tạm giữ",
    recover: "Cần đối soát",
    paid: "Đã chi",
  }[row.state] ?? "Chờ xác minh";
  node(card, "strong", label + " · " + dollars(row.amount));
  const policy = row.policy == null ? "Chờ xác minh chính sách" : "Chính sách " + row.policy;
  node(card, "small", policy + " · " + row.n + " khoản");
  if (row.recorded != null) node(card, "p", "Đã ghi nhận chi " + dollars(row.recorded));
  if (row.state !== "approved") return;
  if (row.minimumCents == null || !Array.isArray(row.methods)) {
    node(card, "small", "Chưa xác định điều kiện chi trả.");
    return;
  }
  const gap = row.minimumCents - row.amount;
  const status = gap > 0 ? "Còn thiếu " + dollars(gap) : "Đã đạt mức tối thiểu";
  node(card, "p", status + " · Tối thiểu " + dollars(row.minimumCents) + " mỗi đợt");
  if (row.n > 500) node(card, "small", "Mỗi đợt tối đa 500 khoản và phải đạt mức tối thiểu riêng.");
  const labels = { bank_transfer: "Chuyển khoản", paypal: "PayPal" };
  const methods = row.methods.map((method) => labels[method]).filter(Boolean);
  node(
    card,
    "small",
    methods.length ? "Xét chi thủ công · " + methods.join(", ") : "Tạm dừng chi trả theo chính sách này.",
  );
}
function referralSettings(root, terms, control) {
  if (!terms) return;
  const section = node(root, "details", "");
  node(section, "summary", "Chính sách giới thiệu · phiên bản " + terms.version);
  node(
    section,
    "p",
    "10% giá chưa thuế. Thay đổi áp dụng cho lượt xác nhận mới. Bỏ chọn phương thức để dừng ghi nhận chi trả theo phương thức đó.",
  );
  function field(label, value, kind = "number") {
    const input = node(node(section, "label", label), "input", "");
    input.type = kind;
    if (kind === "checkbox") input.checked = value;
    else input.value = value;
    return input;
  }
  const periodCount = field("Số kỳ tính từ lần trả đầu tiên, gồm gia hạn (1–120)", terms.periods);
  const days = field("Số ngày chờ xét duyệt", terms.holdDays);
  const minimum = field("Chi trả tối thiểu mỗi đợt (cent USD)", terms.minimumCents);
  const review = field("Yêu cầu xác nhận kiểm tra gian lận", terms.fraudReview, "checkbox");
  const selects = (values, chosen) =>
    values.map(([id, label]) => [id, field(label, chosen.includes(id), "checkbox")]);
  const methods = selects(
    [
      ["bank_transfer", "Chuyển khoản"],
      ["paypal", "PayPal"],
    ],
    terms.methods,
  );
  const eligible = selects(
    [
      ["plus", "Plus"],
      ["super", "Super"],
      ["ultra", "Ultra"],
    ],
    terms.eligiblePlans,
  );
  const selected = (entries) => entries.filter(([, input]) => input.checked).map(([id]) => id);
  action(section, "Lưu phiên bản mới", () =>
    control("policy", terms.version, {
      terms: {
        periods: periodCount.valueAsNumber,
        renewals: periodCount.valueAsNumber > 1,
        holdDays: days.valueAsNumber,
        minimumCents: minimum.valueAsNumber,
        methods: selected(methods),
        eligiblePlans: selected(eligible),
        fraudReview: review.checked,
      },
    }),
  );
}
function catalogSettings(root, data, control) {
  const section = node(root, "details", "");
  const { revision, plans } = data.catalog;
  node(section, "summary", "Danh mục gói · phiên bản " + revision);
  node(
    section,
    "p",
    "Điều kiện mới chỉ áp dụng cho hợp đồng mới. Dừng bán cũng chặn chuyển vào gói. Tạo giá tháng USD mới trên cùng sản phẩm Paddle trước khi đổi giá. Giữ giá cũ cho hợp đồng hiện tại. Không bao gồm cloud.",
  );
  const rows = plans.map((p) => {
    const group = node(section, "fieldset", "");
    node(group, "legend", p.id + " · $" + p.amount / 100 + "/tháng · AI " + usd(p.allowance));
    function field(label, value, type) {
      const input = node(node(group, "label", label), "input", "");
      input.type = type;
      if (type === "checkbox") input.checked = value;
      else input.value = value ?? "";
      return input;
    }
    rateEditor(group, p, (rate) => control("rate", revision, { rate }), { node, action });
    const name = field("Tên gói", p.name, "text");
    const available = field("Mở bán", p.available, "checkbox");
    const follow = field("Tất cả mô hình tương thích của workspace, kể cả mô hình mới", p.models.includes("*"), "checkbox");
    const choices = data.models.map((m) => [m, field(m, p.models.includes(m), "checkbox")]);
    const toggle = () => { for (const [, input] of choices) input.disabled = follow.checked; };
    follow.onchange = toggle;
    toggle();
    const maximum = p.id === "ultra" ? 5 : 3;
    const parallel = field("Số yêu cầu đồng thời (1–" + maximum + ")", p.concurrency, "number");
    parallel.min = "1";
    parallel.max = String(maximum);
    if (maximum === 5)
      node(group, "small", "Mức 5 cho phép năm vai trò chạy song song khi máy chủ đủ tài nguyên.");
    function budget(label, micros) {
      const input = field(label, micros === null ? "" : micros / 1e6, "number");
      input.step = "0.000001";
      input.min = "0.000001";
      input.max = p.allowance / 1e6;
      return () => {
        if (!input.reportValidity()) throw Error("Kiểm tra giới hạn USD.");
        return input.value ? Math.round(input.valueAsNumber * 1e6) : null;
      };
    }
    const daily = budget("USD trong 24 giờ, để trống nếu không giới hạn thêm", p.daily);
    const weekly = budget("USD trong 7 ngày, để trống nếu không giới hạn thêm", p.weekly);
    return () => ({
      ...p,
      name: name.value.trim(),
      available: available.checked,
      models: follow.checked ? ["*"] : choices.filter(([, input]) => input.checked).map(([m]) => m),
      concurrency: parallel.valueAsNumber,
      daily: daily(),
      weekly: weekly(),
    });
  });
  action(section, "Lưu phiên bản danh mục mới", () =>
    control("catalog", revision, { plans: rows.map((read) => read()) }),
  );
}
function renderAdmin(data) {
  const root = el("admin");
  root.replaceChildren();
  const cents = (value) => (value === null ? "chưa xác định" : usd(value * 10000));
  el("ops").querySelector("h2").textContent = data.environment === "live"
    ? "Quản trị thuê bao · Thanh toán thật"
    : "Quản trị thuê bao · Thử nghiệm";
  accountLookup(root, { node, bind, api, date, usd, vnd });
  const f = data.totals;
  const excess = data.holds.reduce((sum, row) => sum + Math.max(0, (row.observed ?? 0) - row.held), 0);
  if (excess)
    node(root, "strong", "Chi phí đang đối soát vượt khoản giữ " + usd(excess) +
      ". Kiểm tra biên lai trước khi bật lại AI. Chưa trừ phần vượt vào hạn mức khách.");
  if (data.exposure) {
    const { customers, contracts, plans, usage, funding, failures } = data.exposure;
    node(root, "h3", "Nghĩa vụ trong kỳ");
    node(
      root,
      "p",
      customers +
        " tài khoản khách trong sổ · Hợp đồng hiện tại " +
        (contracts.map((c) => c.state + " " + c.n).join(" · ") || "0"),
    );
    for (const p of plans)
      node(
        root,
        "p",
        p.plan +
          " · " +
          p.customers +
          " khách · Hoạt động " +
          p.active +
          " · Không gia hạn " +
          p.ending +
          " · Tạm ngưng " +
          p.suspended +
          " · Chưa dùng " +
          usd(p.outstanding),
      );
    node(
      root,
      "p",
      "Dự phòng AI theo hạn mức và rủi ro đối soát " +
        usd(funding) +
        " gồm tiền đang giữ và cả kỳ bị tạm ngưng. Chưa gồm phí nạp. Các trạng thái có thể trùng nhau.",
    );
    node(root, "p", "Chi phí đã chốt của yêu cầu tạo trong 24 giờ qua " + usd(usage.recent));
    if (usage.overdue || usage.overruns)
      node(
        root,
        "strong",
        "Khoản giữ quá 5 phút " +
          usage.overdue +
          " · Trong đó thiếu mã đối soát " +
          usage.missing +
          " · Lượt vượt dự phòng từ trước đến nay " +
          usage.overruns,
      );
    const failed = node(root, "details", "");
    node(
      failed,
      "summary",
      "Giao dịch từng thanh toán lỗi, tối đa 50 giao dịch gần nhất (" + failures.length + ")",
    );
    for (const item of failures)
      node(failed, "p", item.resource + " · " + item.lastFailure + " · " + item.events + " thông báo");
    renderSandboxExposure(root, data.exposure, { node, usd, date });
  }
  node(
    root,
    "p",
    (data.environment === "live" ? "Doanh thu trước thuế " : "Doanh thu thử trước thuế ") +
      cents(f.gross) +
      " · Sau điều chỉnh " +
      cents(f.retained) +
      " · Phí giao dịch " +
      cents(f.processing) +
      " · Hoa hồng ghi nhận " +
      cents(f.referral),
  );
  node(root, "p", "AI đã đối soát " + usd(f.total) + " · Đang giữ " + usd(f.pending));
  node(root, "p", "Ước tính còn lại với phí nạp 5,5%, chưa trừ vận hành và hỗ trợ · " + cents(f.estimate));
  if (data.payosSummary) {
    const summary = node(root, "details", "");
    node(summary, "summary", "Thanh toán payOS · tổng riêng bằng VND");
    if (data.payosSummary.length) {
      for (const row of data.payosSummary)
        node(
          summary,
          "p",
          ({ paid: "Đã nhận", pending: "Đang chờ", closed: "Đã đóng" }[row.status] ?? row.status) +
            " · " +
            row.orders +
            " đơn · " +
            Number(row.vnd ?? 0).toLocaleString("vi-VN") +
            " ₫",
        );
    } else node(summary, "p", "Chưa có đơn payOS.");
  }
  function liveBudget(live) {
    if (live.status === "unknown") return "Chưa xác minh được số dư. Hãy kiểm tra lại trước khi mở bán.";
    const label = live.status === "low" ? "Thiếu vốn cho kỳ đã mua hoặc đơn đang chờ."
      : live.shortfall ? "Tạm ngừng nhận đơn mới và nâng gói. Kỳ đã mua vẫn dùng được."
      : "Đủ vốn cho các đơn hiện tại và một kỳ gia hạn dự kiến.";
    return label + " Đã cam kết " + usd(live.committed) + " · Dự phòng gia hạn " + usd(live.renewals) +
      " · Còn thiếu " + usd(live.shortfall) + " · Có thể dành cho đơn mới " + usd(live.headroom);
  }
  const live = data.exposure?.live;
  const funding = node(root, "p", live ? liveBudget(live) : "Chưa kiểm tra ngân sách OpenRouter.");
  action(root, live ? "Kiểm tra vốn và gia hạn" : "Kiểm tra ngân sách thử", async () => {
    funding.textContent = "Đang kiểm tra…";
    try {
      const result = await api("admin", { action: "funding" });
      funding.textContent = result.live ? liveBudget(result.live) :
        "Trần toàn thời gian $" +
        result.limit +
        " · " +
        {
          funded: "Số dư tài khoản đủ cho trần thử",
          low: "Số dư dưới trần thử",
          unknown: "Không xác minh được số dư tài khoản",
        }[result.status] +
        " · " +
        new Date(result.at).toLocaleString("vi-VN") +
        ". Chi phí đang chờ có thể chưa cập nhật.";
    } catch (error) {
      funding.textContent = "Không xác minh được trần chi. Tạm dừng suy luận để kiểm tra.";
      throw error;
    }
  });
  for (const item of data.controls) {
    const actionName = item.paused ? "resume" : "pause";
    action(root, (item.paused ? "Bật " : "Tạm dừng ") + item.scope, () => control(actionName, item.scope));
  }
  catalogSettings(root, data, control);
  if (data.payosRates) payosRateSettings(root, data.payosRates, data.catalog.revision, control, node, action);
  if (data.notices) noticeSettings(root, data.notices, { node, action, control });
  referralSettings(root, data.policy, control);
  const subject = node(root, "input", "");
  subject.placeholder = "owner:ID, model:ID, mã giao dịch hoặc mã lần chạy";
  for (const op of ["pause", "resume", "disable", "recover", "reconcile", "approve", "paid"])
    action(root, op, () => control(op, subject.value));
  async function control(op, target, extra = {}) {
    if (op === "approve") {
      extra.reviewed = window.confirm("Đã kiểm tra điều kiện và gian lận của giao dịch này?");
      if (!extra.reviewed) return;
    }
    if (op === "paid") {
      extra.payments = target.split(",").map((p) => p.trim());
      extra.method = window.prompt("Phương thức đã dùng · bank_transfer hoặc paypal");
      extra.amount = Number(window.prompt("Tổng tiền đã chuyển ngoài hệ thống, tính bằng cent USD"));
      target = extra.reference = window.prompt("Mã thanh toán đã thực hiện bên ngoài");
      if (!target) return;
    }
    const confirm = op + ":" + target;
    if (window.prompt("Nhập chính xác để xác nhận " + confirm) !== confirm) return;

    renderAdmin(await api("admin", { action: op, subject: target, confirm, ...extra }));
  }
  for (const row of data.adjustments) {
    if (row.resolution !== "partial" || row.reviewedBy) continue;
    node(
      root,
      "p",
      row.payment +
        " · Còn lại trước thuế " +
        cents(row.subtotal) +
        " · AI đã dùng hoặc đang giữ " +
        usd(row.spent),
    );
    action(root, "Giữ nguyên hạn mức kỳ này sau khi hoàn một phần", () =>
      control("preserve", row.payment, { evidence: row.evidence }),
    );
  }
  for (const [key, title] of Object.entries({
    accounts: "Chi phí cao nhất · tối đa 200 kỳ và đơn hàng",
    holds: "Chờ đối soát",
    events: "Thông báo Paddle cần xử lý",
    adjustments: "Hoàn tiền và tranh chấp · số tiền tính bằng cent, chi phí AI tính bằng phần triệu USD",
    commissions: "Hoa hồng",
    payouts: "Đợt chi đã ghi nhận, không tự động chuyển tiền",
    history: "Nhật ký thao tác",
  })) {
    const section = node(root, "details", "");
    node(section, "summary", title + " (" + data[key].length + ")");
    for (const row of data[key]) {
      node(section, "pre", JSON.stringify(row, null, 2));
      if (key === "events" && row.retryable)
        action(section, "Đối soát lại với Paddle · " + row.id, () =>
          control("retryPayment", row.id, { attempts: row.attempts }),
        );
    }
  }
}
function offerCard(parent, p) {
  const card = node(parent, "section", "");
  node(card, "h2", p.name);
  node(card, "strong", "$" + p.amount / 100 + " / tháng");
  node(card, "p", "Hạn mức AI " + usd(p.allowance));
  node(
    card,
    "p",
    "Mô hình · " +
      (p.models.length > 5 ? String(p.models.length) : p.models.join(", ")) +
      " · Tối đa " +
      p.concurrency +
      " yêu cầu đồng thời",
  );
  for (const w of p.windows ?? [])
    node(card, "p", (w.hours===168?"7 ngày":w.hours+" giờ")+" gần nhất trong kỳ · "+usd(w.limit));
  if (p.models.length > 5) {
    const list = node(card, "details", "");
    node(list, "summary", "Xem tất cả mô hình");
    node(list, "p", p.models.join(", "));
  }
  if (!p.models.length) node(card, "p", "Chưa có mô hình khả dụng.");
  if (!p.available) node(card, "p", "Tạm dừng bán mới");
  return card;
}
async function refresh() {
  clearTimeout(checkoutTimer);
  const request = ++latestRefresh;
  const a = await api("account");
  if (request !== latestRefresh) return;
  if (!a.paddlePending) checkingCheckout = false;
  panel(a);
  schedules(a);
  el("preview").hidden = true;
  el("login").hidden = true;
  el("member").hidden = false;
  el("logout").hidden = false;
  el("identity").textContent = a.email;
  const summary = el("summary"),
    g = a.period;
  summary.replaceChildren();
  node(summary, "h2", g ? a.plans.find((p) => p.id === g.plan).name : "Chưa có hạn mức trong kỳ này");
  node(
    summary,
    "p",
    {
      active: "Đang hoạt động",
      pending: "Chờ xác minh",
      past_due: "Thanh toán quá hạn",
      canceled: "Đã hủy",
      paused: "Tạm dừng",
      none: "Chưa đăng ký",
    }[a.state] ?? a.state,
  );
  const renewal = a.payos?.prepaid || a.subscribed === false || a.state === "canceled" || (a.state === "active" && a.scheduledAction === "cancel")
    ? "Không tự gia hạn"
    : a.scheduledAction === "pause" ? "Đã hẹn tạm dừng. Gói có thể tự hoạt động lại."
    : a.state === "paused" || a.scheduledAction === "resume" ? "Kiểm tra ngày mở lại và khoản thu tiếp theo trên Paddle."
    : a.renew ? "Gia hạn " + date(a.nextAt) : "Kiểm tra tình trạng gia hạn trên Paddle.";
  if (!g && a.subscribed && a.state === "paused") node(summary, "p", renewal);
  if (g) {
    const pending = g.pending ?? 0;
    const { committed, percent: pct } = allowanceProgress(g.used, pending, g.allowance);
    node(
      summary,
      "p",
      date(g.start) +
        " – " +
        date(g.end) +
        " · " +
        (g.frozen ? "Tạm giữ để kiểm tra" : renewal),
    );
    const bar = node(summary, "progress", "");
    bar.max = g.allowance;
    bar.value = committed;
    bar.setAttribute("aria-label", "Đã sử dụng hoặc đang giữ");
    node(
      summary,
      "p",
      "Đã chốt " +
        usd(g.used) +
        " · Đang giữ " +
        usd(pending) +
        " / " +
        usd(g.allowance) +
        " · Đã dùng hoặc đang giữ " +
        pct +
        "%" +
        " · Còn " +
        usd(g.remaining),
    );
    for (const w of g.windows ?? []) {
      const label=w.hours===168?"7 ngày":w.hours+" giờ";
      node(summary,"p",label+" gần nhất · Còn "+usd(w.remaining)+" / "+usd(w.limit)+
        (w.nextAt?" · Bắt đầu phục hồi "+new Date(w.nextAt).toLocaleString("vi-VN"):""));
    }
    const available = g.spendable ?? g.remaining;
    node(
      summary,
      "p",
      (a.environment === "live" ? "Hạn mức còn dùng được · " : "Có thể dùng trong bản thử sau các giới hạn cá nhân và thử nghiệm · ") +
        usd(g.frozen || a.state !== "active" ? 0 : available),
    );
    if (g.pending)
      node(summary, "p", "Đang đối soát " + usd(g.pending) + ". Phần này đang tạm giữ trong hạn mức.");
    renderAllowanceNotice(summary, pct, node, g.noticeAt);
    if (a.renew) {
      const next = a.plans.find((p) => p.id === (a.nextPlan ?? g.plan));
      if (next)
        node(summary, "p", (a.nextPlan ? "Đã yêu cầu chuyển sang " : "Gia hạn với ") + monthlyTerms(next));
    }
    const limit = node(node(summary, "label", "Giới hạn cá nhân cho kỳ này (USD)"), "input", "");
    limit.type = "number";
    limit.step = "0.01";
    limit.min = "0";
    limit.max = g.allowance / 1e6;
    limit.value = (g.ceiling ?? g.allowance) / 1e6;
    action(summary, "Lưu giới hạn", async () => {
      if (limit.value && limit.reportValidity()) {
        await api("budget", { period: g.id, micros: Math.round(limit.valueAsNumber * 1e6) });
        await refresh();
      }
    });
  }
  const waiting = a.paddlePending;
  if (waiting) {
    const selected = a.plans.find((p) => p.id === waiting.plan);
    const status = node(summary, "p", "");
    status.setAttribute("role", "status");
    const title = (selected ? monthlyTerms(selected) : "Gói AI") + " · Paddle. ";
    const advice =
      "Nếu đã trả tiền, đừng thanh toán lần nữa. Chọn Cập nhật để kiểm tra hoặc liên hệ hỗ trợ kèm mã giao dịch.";
    if (checkingCheckout && polls < 6) {
      status.textContent =
        title + "Đang chờ máy chủ xác nhận thanh toán. Trang sẽ tự cập nhật. Không thanh toán lại.";
      const wait = [1500, 2500, 4000, 6000, 10000, 15000][polls++];
      checkoutTimer = setTimeout(async () => {
        if (request !== latestRefresh || !checkingCheckout) return;
        try {
          await refresh();
        } catch {
          if (status.isConnected && checkingCheckout)
            status.textContent = title + "Không thể cập nhật. " + advice;
        }
      }, wait);
    } else {
      status.textContent = title + "Chưa xác nhận kích hoạt. " + advice;
      if (!checkingCheckout && waiting.canResume && selected?.available)
        action(summary, "Tiếp tục đơn Paddle nếu chưa trả tiền", async () => {
          const result = await checkoutRequest("checkout", { plan: selected.id, revision: a.revision, checkoutGeneration: a.checkoutGeneration, checkoutView: a.checkoutView });
          location.assign(result.url);
        });
      if (!checkingCheckout && a.checkoutView)
        action(summary, "Hủy đơn chưa thanh toán", async () => {
          if (!window.confirm(title + "Hủy đơn này để chọn lại gói? Nếu đã trả tiền, hãy quay lại và cập nhật trạng thái.")) return;
          await checkoutRequest("cancel-checkout", { checkoutView: a.checkoutView });
          await refresh();
        });
    }
  }
  const payosPending = a.payos?.pending;
  const payosPrepaid = a.payos?.prepaid === true;
  const paddlePayments = a.payments.some((payment) => payment.currency !== "VND");
  const hasPaddleBilling = a.subscribed && (!a.payments.length || paddlePayments);
  if (!payosPending && !payosPrepaid && (hasPaddleBilling || paddlePayments)) {
    action(summary, "Hóa đơn và hỗ trợ thanh toán", () => manage("portal"));
    if (a.renew)
      action(summary, "Hủy gia hạn", () => {
        if (window.confirm("Ngừng gia hạn và dùng đến hết kỳ đã trả?")) return manage("cancel", a);
      });
  }
  if (payosPending) {
    node(
      summary,
      "p",
      "Đơn payOS đang chờ xác nhận · " +
        payosPending.orderCode +
        " · " +
        vnd(payosPending.amount) +
        ". Không tạo đơn khác khi đang đối soát.",
    );
    action(summary, "Tiếp tục hoặc kiểm tra đơn payOS", async () => {
      const result = await api("payos", { orderCode: payosPending.orderCode });
      if (result.url) location.assign(result.url);
      else await refresh();
    });
  }
  const select = el("draft").elements.model;
  el("draft").hidden = !!waiting || !a.models.length;
  if (!a.models.length) node(summary, "p", "Tạm dừng trợ lý. Chưa có mô hình khả dụng.");
  populateModels(select, a);
  const updateDraft = () => {
    el("draft").querySelector("button").disabled = select.disabled || !select.value;
  };
  select.onchange = updateDraft;
  updateDraft();
  el("plans").replaceChildren();
  if (a.accepting === false) node(el("plans"), "p", "Tạm dừng nhận đơn và đổi gói. Bạn vẫn có thể quản lý thuê bao hiện tại.");
  for (const p of a.plans) {
    const card = offerCard(el("plans"), p);
    if (a.accepting === false || !p.available || payosPending || waiting) continue;
    const canBuy = !a.subscribed || a.restart;
    if (canBuy && !payosPrepaid)
      action(card, a.restart ? "Đăng ký lại qua Paddle" : "Chọn gói qua Paddle", async () =>
        location.assign((await checkoutRequest("checkout", { plan: p.id, revision: a.revision, checkoutGeneration: a.checkoutGeneration })).url),
      );
    const payosPrice = a.payos?.prices?.[p.id];
    if (canBuy && !payosPrepaid && Number.isSafeInteger(payosPrice) && payosPrice > 0) {
      node(card, "strong", vnd(payosPrice) + " · payOS");
      node(card, "p", "Thanh toán một lần cho một tháng, không tự gia hạn.");
      action(card, "Mua một tháng qua payOS", () =>
        payos(p, payosPrice, a.revision, a.payos.version, api, refresh),
      );
    }
    if (!canBuy && !payosPrepaid && a.renew && p.id !== g?.plan && !a.nextPlan)
      action(card, "Đổi từ kỳ sau", () => {
        if (
          window.confirm(
            "Đổi từ kỳ sau sang " +
              monthlyTerms(p) +
              "? Kỳ hiện tại giữ nguyên. Hạn mức mới chỉ có sau khi thanh toán thành công.",
          )
        )
          return manage("change", a, p);
      });
  }
  const ref = el("referral");
  ref.replaceChildren();
  ref.parentElement.hidden = a.environment === "live";
  if (a.code) node(ref, "p", location.origin + "/?ref=" + a.code);
  const terms = a.referralTerms;
  node(
    ref,
    "p",
    "Lượt giới thiệu mới · Chính sách " +
      terms.version +
      " · 10% doanh thu đủ điều kiện trong " +
      terms.periods +
      " kỳ đầu. Gói áp dụng · " +
      (terms.eligiblePlans.join(", ") || "tạm dừng") +
      ". Chờ " +
      terms.holdDays +
      " ngày để xét duyệt. Tối thiểu $" +
      terms.minimumCents / 100 +
      " mỗi đợt. Không trả tiền tự động. Đơn payOS chưa áp dụng hoa hồng.",
  );
  if (a.referrals.length) node(ref, "p", "Mỗi đợt chi chỉ cộng các khoản đã duyệt cùng phiên bản chính sách.");
  for (const row of a.referrals) commissionRow(ref, row);
  const code = new URLSearchParams(location.search).get("ref");
  if (a.environment !== "live" && code && !a.attributed && a.state === "none")
    action(ref, "Xác nhận người giới thiệu", async () => {
      await api("referral", { code, version: terms.version });
      await refresh();
    });
  const history = el("history");
  history.replaceChildren();
  for (const p of a.payments) renderReceipt(history, p);
  renderUsage(node(history, "section", ""), a.usage, { node, usd, date });
  el("ops").hidden = !a.admin;
  if (a.admin) renderAdmin(await api("admin"));
}
refresh().catch(async (error) => {
  if (new URLSearchParams(location.search).get("logout") === "local")
    authNotice.textContent =
      "Bạn đã đăng xuất trên máy này. Chưa xác nhận được việc đóng phiên tại dịch vụ tài khoản.";
  else msg(error.message);
  if (view || !el("member").hidden) return;
  try {
    const response = await fetch("/plans", { redirect: "error" });
    if (!response.ok) return;
    const data = await response.json();
    if (view || !el("member").hidden) return;
    el("offers").replaceChildren();
    for (const plan of data.plans) offerCard(el("offers"), plan);
    el("preview").hidden = false;
  } catch {
    el("preview").hidden = true;
  }
});
