import { renderManagedTerms } from "./managed-terms-ui.js";
import { commissionQueue } from "./commission-ui.js";
import { billingLogin } from "./billing-login.js";
import { rateEditor } from "./rate-ui.js";
import { billingLanguage, t } from "./billing-language.js";
import { vnd, payos, payosRateSettings } from "./payos-ui.js";
import { noticeSettings, allowanceProgress, renderAllowanceNotice, renderSandboxExposure, renderUsage } from "./usage-ui.js";
import { routinePanel } from "./recurring-ui.js";
import { workPanel, populateModels } from "./work-ui.js";
import { accountLookup } from "./account-lookup-ui.js";
import { checkoutActionLabel, checkoutDestination, checkoutPendingCopy, checkoutProviderName, checkoutResumeLabel } from "./dodo-checkout-ui.js";
import { planPicker } from "./plan-picker.js";
billingLanguage();
const el = (id) => document.getElementById(id);
const usd = (n) =>
  n == null ? t("đang đối soát", "pending confirmation") : "$" + (n / 1000000).toLocaleString("en-US", { maximumFractionDigits: 6 });
const date = (n) => (n ? new Date(n).toLocaleDateString(t("vi-VN", "en-US")) : "—");
const msg = (text) => {
  el("notice").textContent = text;
};
const node = (parent, tag, text) => {
  const e = document.createElement(tag);
  e.textContent = text;
  parent.append(e);
  return e;
};
const errors = {
  model_terms_required: t("Xem và xác nhận điều khoản dùng AI ở đầu trang.", "Review the AI terms at the top of this page."),
  subscription_changed: t("Thông tin thuê bao đã thay đổi. Hãy cập nhật và xem lại trước khi xác nhận.", "Your subscription changed. Refresh and review it before confirming."),
  stale_notices: t("Mốc cảnh báo vừa thay đổi. Hãy tải lại trước khi lưu.", "Your alert thresholds changed. Refresh before saving."),
  invalid_notices: t("Nhập ba số nguyên tăng dần từ 1 đến 99.", "Enter three increasing whole numbers from 1 to 99."),
  invalid_otp: t("Mã không đúng hoặc đã hết hạn. Kiểm tra mã mới nhất hoặc gửi lại mã.", "This code is incorrect or expired. Check your latest email or request another code."),
  invalid_email: t("Kiểm tra lại địa chỉ email.", "Check your email address."),
  otp_limited: t("Bạn đã yêu cầu mã nhiều lần. Vui lòng chờ một phút rồi thử lại.", "Please wait a minute before requesting another code."),
  team_capacity: t("Gói hiện tại chưa bật năm lượt đồng thời. Chọn nhóm tuần tự.", "Your plan does not support five simultaneous requests. Run the team sequentially."),
  tool_result: t("AI không chọn được phép tính hợp lệ. Lượt này có thể đã tính phí. Chọn Việc mới để bắt đầu lại.", "AI could not select a valid calculation. This request may have incurred a charge. Choose New task to start over."),
  opc_busy: t("Máy chủ đang bận. Bước này chưa gọi AI. Có thể tiếp tục sau.", "The service is busy. No AI request was sent for this step. Try again later."),
  invalid_column: t("Mỗi dòng cần một số nguyên, tối đa 500 dòng.", "Enter one whole number per row, up to 500 rows."),
  invalid_work: t("Kiểm tra độ dài nội dung, số bước và ngân sách.", "Check your input length, number of steps and task budget."),
  task_budget: t("Đã dừng vì ngân sách của việc này không đủ cho bước tiếp theo.", "The next step would exceed this task’s budget."),
  work_changed: t("Bước này đã gửi hoặc trạng thái công việc thay đổi.", "This step was already submitted or the task changed."),
  rate_limit: t("Đã đạt giới hạn lượt gọi trong một phút. Hãy chờ trước khi tiếp tục.", "You have reached the request limit. Wait a minute and try again."),
  invalid_draft: t("Nội dung quá dài hoặc chưa hợp lệ. Rút ngắn yêu cầu hoặc bắt đầu việc mới.", "Shorten the request or start a new task."),
  stale_catalog: t("Danh mục đã thay đổi. Hãy cập nhật và kiểm tra lại trước khi chọn gói.", "Pricing has changed. Refresh and review the new terms before choosing a plan."),
  renewal_shortfall: t("Tạm ngừng nhận đơn mới và nâng gói. Hạn mức đã mua không thay đổi.", "New orders and upgrades are paused. Your existing allowance is unchanged."),
  sale_paused: t("Gói đang tạm dừng bán.", "This plan is temporarily unavailable."),
  price_reused: "Hãy tạo mã giá hoặc sản phẩm mới cho phiên bản này.",
  price_review: t("Kiểm tra giá tháng USD và trạng thái sản phẩm.", "Check the monthly USD price and product status."),
  paddle_id: "Kiểm tra mã giá Paddle bắt đầu bằng pri_.",
  invalid_catalog: "Kiểm tra tên, mô hình đã chọn và giới hạn từng gói.",
  five_hour_limit: t("Đã chạm giới hạn 5 giờ của Plus. Kiểm tra lúc hạn mức bắt đầu phục hồi.", "You reached the Plus five-hour limit. Check when usage recovers."),
  daily_limit: t("Đã chạm giới hạn trong 24 giờ gần nhất của kỳ này.", "You reached the 24-hour limit for this period."),
  weekly_limit: t("Đã chạm giới hạn 7 ngày. Xem thời điểm có thể dùng tiếp trong tài khoản.", "You reached the 7-day limit for this period."),
  commission_changed: t("Số liệu đã thay đổi. Hãy tải lại danh sách trước khi duyệt.", "The amounts changed. Refresh before approving."),
  commission_review: t("Kiểm tra lại điều kiện và trạng thái hoa hồng.", "Check the commission status and eligibility."),
  stale_referral_policy: "Chính sách đã thay đổi. Hãy cập nhật và kiểm tra lại trước khi xác nhận.",
  payout_method: "Phương thức chưa được phê duyệt cho khoản này.",
  payout_amount: "Tổng tiền không khớp hoặc chưa đạt ngưỡng.",
  router_429: t("Nhà cung cấp đang giới hạn tốc độ. Lần này chưa tính phí. Hãy chờ rồi thử lại.", "Too many requests. You were not charged for this attempt. Try again later."),
  identity_unavailable: t("Dịch vụ tài khoản đang bận. Hãy cập nhật lại sau.", "The account service is busy. Try again later."),
  service_paused: t("Tạm dừng dịch vụ.", "Service is paused."),
  pending_reconciliation: t("Đang đối soát yêu cầu trước. Hãy kiểm tra lại sau.", "We are checking your last request. Check back later."),
  allowance_exhausted: t("Hạn mức khả dụng không đủ.", "There is not enough available allowance for this request."),
  funding_unknown:
    t("Chưa xác minh được ngân sách workspace thử. Cập nhật trạng thái trước khi gửi lượt Managed mới.", "We cannot verify service availability. Check back later."),
  funding_low:
    t("Ngân sách đã kiểm tra chưa đủ để trang trải các cam kết hiện tại. Hãy chờ hoặc dùng BYOK hay mô hình cục bộ.", "There is not enough capacity for this request. Try again later."),
  staging_limit: "Đã đạt giới hạn cấp phát của môi trường thử. Không thể mở thêm lượt Managed lúc này.",
  workspace_budget: "Đã chạm giới hạn chi của workspace thử. Hãy chờ hoặc dùng BYOK hay mô hình cục bộ.",
  no_active_period: t("Chưa có kỳ sử dụng hoạt động.", "There is no active billing period."),
  model_unavailable: t("Mô hình chưa khả dụng. Bạn có thể chọn mô hình khác.", "This model is unavailable. Try a different model."),
  staging_only: t("Tài khoản chưa được mời.", "This account has not been invited."),
  payos_disabled: "Kênh payOS chưa mở.",
  payos_review: "Đang đối soát đơn payOS. Không thanh toán lại.",
  payos_unavailable: "Chưa xác nhận được trạng thái từ payOS. Kiểm tra đơn trước khi thử lại.",
  invalid_vnd: "Giá VND không hợp lệ. Hãy cập nhật bảng giá.",
  checkout_expired: t("Đơn chưa thanh toán đã hết hạn. Hãy chọn lại gói.", "Your unpaid checkout has expired. Select a plan again."),
  dodo_unavailable: t("Chưa kết nối được với Dodo. Kiểm tra lại trạng thái trước khi thử tiếp.", "Dodo is unavailable. Check your subscription before retrying."),
  change_pending: t("Đang xác nhận thay đổi với Dodo. Hãy cập nhật trạng thái.", "Confirming the change with Dodo. Refresh to check its status."),
  change_rejected: t("Dodo từ chối thay đổi này. Hãy cập nhật và kiểm tra lại thuê bao.", "Dodo declined this change. Refresh and check your subscription."),
  checkout_domain: t("Chưa mở được trang thanh toán. Kiểm tra đơn trước khi tiếp tục.", "Checkout could not open. Check your order before continuing."),
  checkout_in_review: t("Đơn đang chờ kiểm tra. Không thanh toán lại.", "Your payment is under review. Do not pay again."),
};
let returned = new URLSearchParams(location.search).get("checkout") === "returned";
let checkingCheckout = returned;
const dodoPage = document.body.dataset.merchant === "dodo";
if (dodoPage) {
  el("matchAccount").hidden = false;
  el("emailHelp").after(el("matchAccount"));
  el("offers").classList.add("plan-grid");
  el("standardPlans").hidden = true;
  el("choose").href = "#plans";
}
const picker = planPicker({
  node, t, price: planPrice, modal: el("orderReview"), api, checkout: checkoutRequest,
  navigate: url => location.assign(url), refresh, notify: msg, invalid: errors.checkout_domain,
});
function planScreen() {
  const hub = el("planHub");
  const visible = hub.hasChildNodes() && (location.hash === "#plans" || (returned && !location.hash));
  hub.hidden = !visible;
  el("member").classList.toggle("show-plans", visible);
}
window.addEventListener("hashchange", () => {
  if (!dodoPage || el("member").hidden) return;
  planScreen();
  const heading = el("member").querySelector(el("planHub").hidden ? ".row h1" : "#planHub h1");
  heading.tabIndex = -1;
  heading.focus();
  window.scrollTo(0, 0);
});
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
  picker.close();
  el("planHub").replaceChildren();
  planScreen();
  el("managedTerms").replaceChildren();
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
class SignedOut extends Error {}
function handleExpired(error) {
  if (!dodoPage || error.code !== "checkout_expired") return;
  returned = checkingCheckout = false;
  const url = new URL(location.href);
  url.searchParams.delete("checkout");
  url.hash = "plans";
  history.replaceState(null, "", url);
  msg(error.message);
}
async function checkoutRequest(path, data) {
  const ticket = epoch;
  try {
    return await api(path, data);
  } catch (error) {
    if (ticket === epoch && view) {
      handleExpired(error);
      await refresh();
    }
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
        if (ticket !== epoch) throw Error(t("Phiên đã thay đổi.", "Your session has changed."));
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop();
        for (const line of lines) {
          const part = JSON.parse(line);
          if (part.error === "signed_out" || part.error === "view_changed") {
            clearView();
            throw new Error(t("Vui lòng đăng nhập.", "Please sign in."));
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
  if (ticket !== epoch) throw new Error(t("Phiên đã thay đổi.", "Your session has changed."));
  if (result.error === "view_changed") {
    clearView();
    location.reload();
    throw new Error(t("Tài khoản đã thay đổi.", "Your account has changed."));
  }
  if (response.status === 401) {
    clearView();
    const message = t("Vui lòng đăng nhập.", "Please sign in.");
    if (path === "account" && result.error === "signed_out") throw new SignedOut(message);
    throw new Error(message);
  }
  if (!response.ok)
    throw Object.assign(new Error(errors[result.error] ?? t("Chưa hoàn tất. Kiểm tra trạng thái trước khi thử lại.", "Check your account status before trying again.")), { code: result.error });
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
const authNotice = el("loginStatus");
billingLogin({ el, api, channel, authNotice });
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
      node(turn, "strong", t("Bạn", "You"));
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
function renderReceipt(parent, p) {
  if (p.currency === "VND") {
    node(parent, "p", date(p.start) + " · " + p.plan + " · payOS · " + vnd(p.amount) + (p.frozen ? t(" · Tạm giữ", " · On hold") : ""));
    return;
  }
  const card = node(parent, "article", "");
  card.className = "receipt";
  node(card, "strong", p.name ?? p.plan);
  node(card, "small", date(p.start) + " · " + (p.invoice ?? t("Chờ hóa đơn", "Invoice pending")));
  const lines = node(card, "dl", "");
  function line(label, cents) {
    node(lines, "dt", label);
    node(lines, "dd", planPrice(cents));
  }
  if (Number.isSafeInteger(p.amount)) {
    line(t("Giá trước thuế", "Price before tax"), p.amount);
    if (Number.isSafeInteger(p.tax)) {
      line(t("Thuế", "Tax"), p.tax);
      line(t("Tổng ban đầu", "Original total"), p.amount + p.tax);
    }
  }
  if (p.resolution) {
    const label = {
      partial: t("Hoàn một phần", "Partially refunded"),
      pending: t("Đang chờ", "Pending"),
      review: t("Đang kiểm tra", "Under review"),
      refunded: t("Đã hoàn toàn bộ", "Refunded"),
      disputed: t("Đang tranh chấp", "Disputed"),
      restored: t("Đã khôi phục", "Restored"),
    }[p.resolution];
    node(card, "strong", label ?? t("Đang kiểm tra", "Under review"));
    if (["partial", "refunded", "restored"].includes(p.resolution) && Number.isSafeInteger(p.subtotal)) {
      if (Number.isSafeInteger(p.retainedTax)) {
        node(card, "p", t("Còn lại ", "Remaining ") + planPrice(p.subtotal + p.retainedTax) + t(" (đã gồm thuế)", " including tax"));
      } else node(card, "p", t("Còn lại trước thuế ", "Remaining before tax ") + planPrice(p.subtotal));
    }
  }
  if (p.frozen) node(card, "p", t("Tạm giữ", "On hold"));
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
function referralSettings(root, terms, plans, control) {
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
  const eligible = selects(plans.map(({ id, name }) => [id, name]), terms.eligiblePlans);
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
    data.billingProvider === "dodo" ? "Giá tháng bằng USD được đối chiếu với sản phẩm trên Dodo. Thay đổi chỉ áp dụng cho hợp đồng mới." :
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
    rateEditor(group, p, (rate) => control("rate", revision, { rate }), { node, action, provider: data.billingProvider });
    const name = field("Tên gói", p.name, "text");
    const available = field("Mở bán", p.available, "checkbox");
    const follow = field("Tất cả mô hình tương thích của workspace, kể cả mô hình mới", p.models.includes("*"), "checkbox");
    const choices = data.models.map((m) => [m, field(m, p.models.includes(m), "checkbox")]);
    const toggle = () => { for (const [, input] of choices) input.disabled = follow.checked; };
    follow.onchange = toggle;
    toggle();
    const maximum = ["ultra", "max"].includes(p.id) ? 5 : 3;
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
  node(root, "p", "AI đã đối soát " + usd(f.total) + t(" · Đang giữ ", " · On hold ") + usd(f.pending));
  node(root, "p", "Ước tính còn lại với phí nạp 5,5%, chưa trừ vận hành và hỗ trợ · " + cents(f.estimate));
  if (data.payosSummary) {
    const summary = node(root, "details", "");
    node(summary, "summary", "Thanh toán payOS · tổng riêng bằng VND");
    if (data.payosSummary.length) {
      for (const row of data.payosSummary)
        node(
          summary,
          "p",
          ({ paid: "Đã nhận", pending: t("Đang chờ", "Pending"), closed: "Đã đóng" }[row.status] ?? row.status) +
            " · " +
            row.orders +
            " đơn · " +
            Number(row.vnd ?? 0).toLocaleString(t("vi-VN", "en-US")) +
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
        new Date(result.at).toLocaleString(t("vi-VN", "en-US")) +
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
  if (data.environment !== "live" && data.policy) {
    referralSettings(root, data.policy, data.catalog.plans, control);
    commissionQueue(root, { node, action, bind, api, control, cents });
  }
  const subject = node(root, "input", "");
  subject.placeholder = "owner:ID, model:ID, mã giao dịch hoặc mã lần chạy";
  for (const op of ["pause", "resume", "disable", "recover", "reconcile"])
    action(root, op, () => control(op, subject.value));
  async function control(op, target, extra = {}) {
    if (op === "approve") {
      extra.reviewed = window.confirm("Đã kiểm tra điều kiện và gian lận của giao dịch này?");
      if (!extra.reviewed) return;
    }
    if (op === "paid") {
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
    events: data.billingProvider === "dodo" ? "Thông báo Dodo cần xử lý" : "Thông báo Paddle cần xử lý",
    adjustments: "Hoàn tiền và tranh chấp · số tiền tính bằng cent, chi phí AI tính bằng phần triệu USD",
    payouts: "Đợt chi đã ghi nhận, không tự động chuyển tiền",
    history: "Nhật ký thao tác",
  })) {
    const section = node(root, "details", "");
    node(section, "summary", title + " (" + data[key].length + ")");
    for (const row of data[key]) {
      node(section, "pre", JSON.stringify(row, null, 2));
      if (key === "events" && row.retryable)
        action(section, t("Đối soát lại · ", "Check payment again · ") + row.id, () =>
          control("retryPayment", row.id, { attempts: row.attempts }),
        );
    }
  }
}
function planPrice(cents) {
  return "$" + (cents / 100).toFixed(cents % 100 ? 2 : 0);
}
function monthlyTerms(p) {
  if (dodoPage) return p.name + " · " + planPrice(p.amount) + t("/tháng trước thuế", "/month before tax");
  return p.name + " · " + planPrice(p.amount) +
    t("/tháng trước thuế · Hạn mức AI ", "/month before tax · AI allowance ") + usd(p.allowance);
}
function offerCard(parent, p) {
  const card = node(parent, "section", "");
  node(card, "h2", p.name);
  node(card, "strong", planPrice(p.amount) + t(" / tháng", " / month"));
  node(card, "p", t("Hạn mức AI ", "AI allowance ") + usd(p.allowance));
  node(
    card,
    "p",
    t("Mô hình · ", "Models · ") +
      (p.models.length > 5 ? String(p.models.length) : p.models.join(", ")) +
      t(" · Tối đa ", " · Up to ") +
      p.concurrency +
      t(" yêu cầu đồng thời", p.concurrency === 1 ? " request at a time" : " concurrent requests"),
  );
  const windows = p.windows ?? [
    { hours: 24, limit: p.daily },
    { hours: 168, limit: p.weekly },
  ];
  for (const w of windows) {
    if (!w.limit) continue;
    const span = w.hours === 168 ? t("7 ngày", "7 days") : w.hours + t(" giờ", " hours");
    const label = w.fixed
      ? t("Đặt lại mỗi 7 ngày từ đầu kỳ, chia theo số ngày thực tế. Tối đa", "Resets every 7 days from period start, prorated by days. Maximum")
      : t(span + " gần nhất trong kỳ", "Last " + span + " this period");
    node(card, "p", label + " · " + usd(w.limit));
  }
  if (p.models.length > 5) {
    const list = node(card, "details", "");
    node(list, "summary", t("Xem tất cả mô hình", "Show all models"));
    node(list, "p", p.models.join(", "));
  }
  if (!p.models.length) node(card, "p", t("Chưa có mô hình khả dụng.", "No models available."));
  if (!p.available) node(card, "p", t("Tạm dừng bán mới", "Unavailable for new orders"));
  return card;
}
async function refresh() {
  clearTimeout(checkoutTimer);
  const request = ++latestRefresh;
  const a = await api("account");
  if (request !== latestRefresh) return;
  picker.close();
  const isDodo = a.billingProvider === "dodo";
  const paymentProvider = checkoutProviderName(a.billingProvider, a.environment);
  if (!a.paddlePending) checkingCheckout = false;
  panel(a);
  schedules(a);
  el("preview").hidden = true;
  el("login").hidden = true;
  el("member").hidden = false;
  el("logout").hidden = false;
  el("identity").textContent = a.email;
  const ticket = epoch, accountView = view;
  renderManagedTerms({
    box: el("managedTerms"), terms: a.modelTerms, t, node, notify: msg,
    models: [...a.models, ...a.plans.filter(p => p.available).flatMap(p => p.models)],
    accept: async (choice) => {
      if (ticket !== epoch || accountView !== view) return;
      await api("model-terms", choice);
      await refresh();
    },
  });
  const summary = el("summary"),
    g = a.period;
  summary.replaceChildren();
  node(summary, "h2", g ? a.plans.find((p) => p.id === g.plan).name : t("Chưa có hạn mức trong kỳ này", "No active allowance"));
  node(
    summary,
    "p",
    {
      active: t("Đang hoạt động", "Active"),
      pending: t("Chờ xác minh", "Awaiting verification"),
      past_due: t("Thanh toán quá hạn", "Past due"),
      canceled: t("Đã hủy", "Canceled"),
      paused: t("Tạm dừng", "Paused"),
      none: t("Chưa đăng ký", "No subscription"),
    }[a.state] ?? a.state,
  );
  const renewal = a.payos?.prepaid || a.subscribed === false || a.state === "canceled" || (a.state === "active" && a.scheduledAction === "cancel")
    ? t("Không tự gia hạn", "Auto-renewal off")
    : a.scheduledAction === "pause"
      ? t("Đã hẹn tạm dừng. Gói có thể tự hoạt động lại.", "A pause is scheduled. Your plan may resume automatically.")
      : a.state === "paused" || a.scheduledAction === "resume"
        ? isDodo
          ? t("Kiểm tra ngày mở lại và khoản thu trên biên lai " + paymentProvider + ".", "Check the restart date and next charge on your " + paymentProvider + " receipt.")
          : t("Kiểm tra ngày mở lại và khoản thu tiếp theo trên Paddle.", "Check the restart date and next charge on Paddle.")
        : a.renew && a.nextAt
          ? t("Gia hạn ", "Renews on ") + date(a.nextAt)
          : isDodo
            ? t("Kiểm tra tình trạng gia hạn trên biên lai " + paymentProvider + ".", "Check your next billing date on your " + paymentProvider + " receipt.")
            : t("Kiểm tra tình trạng gia hạn trên Paddle.", "Check your next billing date on Paddle.");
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
        (g.frozen ? t("Tạm giữ để kiểm tra", "On hold for review") : renewal),
    );
    const bar = node(summary, "progress", "");
    bar.max = isDodo ? 100 : g.allowance;
    bar.value = isDodo ? pct : committed;
    bar.setAttribute("aria-label", t("Đã sử dụng hoặc đang giữ", "Used or on hold"));
    node(
      summary,
      "p",
      isDodo ? t("Đã dùng hoặc đang giữ ", "Used or on hold ") + pct + "%" : t("Đã chốt ", "Used ") +
        usd(g.used) +
        t(" · Đang giữ ", " · On hold ") +
        usd(pending) +
        " / " +
        usd(g.allowance) +
        t(" · Đã dùng hoặc đang giữ ", " · Used or on hold ") +
        pct +
        "%" +
        t(" · Còn ", " · Remaining ") +
        usd(g.remaining),
    );
    for (const w of g.windows ?? []) {
      const span = w.hours === 168 ? t("7 ngày", "7 days") : w.hours + t(" giờ", " hours");
      const windowLabel = w.fixed
        ? t("Đợt hiện tại · Còn ", "Current interval · Remaining ")
        : t(span + " gần nhất · Còn ", "Last " + span + " · Remaining ");
      const recovery = w.nextAt
        ? (w.fixed ? t(" · Đặt lại ", " · Resets ") : t(" · Bắt đầu phục hồi ", " · Starts to recover ")) + new Date(w.nextAt).toLocaleString(t("vi-VN", "en-US"))
        : "";
      const remaining = isDodo ? Math.floor(100 * w.remaining / Math.max(1, w.limit)) + "%" : usd(w.remaining) + " / " + usd(w.limit);
      node(summary, "p", windowLabel + remaining + recovery);
    }
    const available = g.spendable ?? g.remaining;
    node(
      summary,
      "p",
      isDodo ? t("Dùng được ngay · ", "Available now · ") +
        Math.floor(100 * (g.frozen || a.state !== "active" ? 0 : available) / g.allowance) + t("% hạn mức tháng", "% of monthly allowance") :
      (a.environment === "live" ? t("Hạn mức còn dùng được · ", "Available now · ") : "Có thể dùng trong bản thử sau các giới hạn cá nhân và thử nghiệm · ") +
        usd(g.frozen || a.state !== "active" ? 0 : available),
    );
    if (g.pending && !isDodo)
      node(summary, "p", t("Đang đối soát ", "Reconciling ") + usd(g.pending) + t(". Phần này đang tạm giữ trong hạn mức.", ". This amount is on hold."));
    renderAllowanceNotice(summary, pct, node, g.noticeAt);
    if (a.planChangePending) node(summary, "p", errors.change_pending);
    else if (a.renew) {
      const next = a.plans.find(p => p.id === (a.nextPlan ?? g.plan));
      const label = a.nextPlan ? t("Đã yêu cầu chuyển sang ", "Requested for next period · ") : t("Gia hạn với ", "Renew with ");
      if (next) node(summary, "p", label + monthlyTerms(next));
    }
    const unit = isDodo ? g.allowance / 100 : 1e6;
    const limit = node(node(summary, "label", isDodo ? t("Giới hạn cá nhân cho kỳ này (%)", "Personal limit this period (%)")
      : t("Giới hạn cá nhân cho kỳ này (USD)", "Personal limit for this period (USD)")), "input", "");
    limit.type = "number";
    limit.step = "0.01";
    limit.min = "0";
    limit.max = isDodo ? 100 : g.allowance / unit;
    limit.value = isDodo ? ((g.ceiling ?? g.allowance) / unit).toFixed(2) : (g.ceiling ?? g.allowance) / unit;
    action(summary, t("Lưu giới hạn", "Save limit"), async () => {
      if (limit.value && limit.reportValidity()) {
        await api("budget", { period: g.id, micros: Math.round(limit.valueAsNumber * unit) });
        await refresh();
      }
    });
  }
  const waiting = a.paddlePending;
  el("choose").hidden = !!waiting || (a.subscribed && !a.restart) || a.accepting === false || !a.plans.some(p => p.available);
  const current = () => ticket === epoch && accountView === view;
  const hub = el("planHub");
  hub.replaceChildren();
  if (isDodo) el("choose").hidden = true;
  if (isDodo && !waiting && !a.admin) {
    picker.show(hub, a, current, returned);
    el("choose").hidden = false;
    el("choose").textContent = t("Gói AI và thanh toán", "AI plans and billing");
  }
  planScreen();
  if (waiting) {
    const selected = a.plans.find((p) => p.id === waiting.plan);
    const status = node(summary, "p", "");
    status.setAttribute("role", "status");
    const { title, waiting: waitingCopy, advice } = checkoutPendingCopy({
      billingProvider: a.billingProvider,
      environment: a.environment,
      plan: selected ? monthlyTerms(selected) : t("Gói AI", "AI plan"),
      t,
    });
    if (checkingCheckout && polls < 6) {
      status.textContent = title + waitingCopy;
      const verify = isDodo && waiting.canCheckStatus && a.checkoutView && polls === 0;
      const wait = [1500, 2500, 4000, 6000, 10000, 15000][polls++];
      checkoutTimer = setTimeout(async () => {
        if (request !== latestRefresh || !checkingCheckout) return;
        if (verify) {
          // Read back a delayed webhook once. A browser return is never payment evidence.
          try {
            await api("checkout-status", { checkoutView: a.checkoutView });
          } catch (error) {
            if (request === latestRefresh && checkingCheckout) handleExpired(error);
          }
          if (request !== latestRefresh) return;
        }
        try {
          await refresh();
        } catch {
          if (status.isConnected && checkingCheckout)
            status.textContent = title + t("Không thể cập nhật. ", "Could not refresh. ") + advice;
        }
      }, wait);
    } else {
      status.textContent = title + t("Chưa xác nhận kích hoạt. ", "Activation is pending. ") + advice;
      if (isDodo && waiting.canCheckStatus && a.checkoutView)
        action(summary, t("Kiểm tra trạng thái đơn", "Check order status"), async () => {
          await checkoutRequest("checkout-status", { checkoutView: a.checkoutView });
          await refresh();
        });
      if (!checkingCheckout && waiting.canResume && selected?.available && a.accepting !== false)
        action(summary, checkoutResumeLabel({ billingProvider: a.billingProvider, environment: a.environment, t }), async () => {
          if (isDodo) return picker.review(a, selected, current, true);
          const result = await checkoutRequest("checkout", { plan: selected.id, revision: a.revision, checkoutGeneration: a.checkoutGeneration, checkoutView: a.checkoutView });
          location.assign(checkoutDestination(result.url, a.billingProvider, a.environment, errors.checkout_domain));
        });
      if (!checkingCheckout && a.checkoutView && !isDodo)
        action(summary, t("Hủy đơn chưa thanh toán", "Cancel unpaid order"), async () => {
          if (!window.confirm(title + t("Hủy đơn này để chọn lại gói? Nếu đã trả tiền, hãy quay lại và cập nhật trạng thái.", "Cancel this order to choose another plan? If you have paid, go back and refresh your payment status."))) return;
          await checkoutRequest("cancel-checkout", { checkoutView: a.checkoutView });
          await refresh();
        });
    }
  }
  const payosPending = a.payos?.pending;
  const payosPrepaid = a.payos?.prepaid === true;
  if (isDodo && a.subscribed && !payosPrepaid)
    node(summary, "p", t("Quản lý hoặc hủy thuê bao từ biên lai do " + paymentProvider + " gửi.", "Manage or cancel your subscription from the receipt sent by " + paymentProvider + "."));
  const paddlePayments = a.payments.some((payment) => payment.currency !== "VND");
  const hasPaddleBilling = !isDodo && a.subscribed && (!a.payments.length || paddlePayments);
  if (!isDodo && !payosPending && !payosPrepaid && (hasPaddleBilling || paddlePayments)) {
    action(summary, t("Hóa đơn và hỗ trợ thanh toán", "Invoices and billing support"), () => manage("portal"));
    if (a.renew)
      action(summary, t("Hủy gia hạn", "Cancel renewal"), () => {
        if (window.confirm(t("Ngừng gia hạn và dùng đến hết kỳ đã trả?", "Stop renewal and keep access until the end of your paid period?"))) return manage("cancel", a);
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
  el("draft").closest("section").hidden = !!waiting;
  if (!a.models.length) node(summary, "p", t("Tạm dừng trợ lý. Chưa có mô hình khả dụng.", "The assistant is paused. No models are available."));
  populateModels(select, a);
  const updateDraft = () => {
    el("draft").querySelector("button").disabled = select.disabled || !select.value;
  };
  select.onchange = updateDraft;
  updateDraft();
  el("plans").replaceChildren();
  if (a.accepting === false) node(el("plans"), "p", t("Tạm dừng nhận đơn và đổi gói. Bạn vẫn có thể quản lý thuê bao hiện tại.", "New orders and plan changes are paused. You can still manage your subscription."));
  if (!isDodo) for (const p of a.plans) {
    const card = offerCard(el("plans"), p);
    if (a.accepting === false || !p.available || payosPending || waiting) continue;
    const canBuy = !a.subscribed || a.restart;
    if (canBuy && !payosPrepaid)
      action(
        card,
        checkoutActionLabel({ billingProvider: a.billingProvider, environment: a.environment, restart: a.restart, t }),
        async () => {
          const result = await checkoutRequest("checkout", { plan: p.id, revision: a.revision, checkoutGeneration: a.checkoutGeneration });
          location.assign(checkoutDestination(result.url, a.billingProvider, a.environment, errors.checkout_domain));
        },
      );
    const payosPrice = a.payos?.prices?.[p.id];
    if (canBuy && !payosPrepaid && Number.isSafeInteger(payosPrice) && payosPrice > 0) {
      node(card, "strong", vnd(payosPrice) + " · payOS");
      node(card, "p", "Thanh toán một lần cho một tháng, không tự gia hạn.");
      action(card, "Mua một tháng qua payOS", () =>
        payos(p, payosPrice, a.revision, a.payos.version, api, refresh),
      );
    }
    if (!isDodo && !canBuy && !payosPrepaid && a.renew && p.id !== g?.plan && !a.nextPlan)
      action(card, t("Đổi từ kỳ sau", "Change next period"), () => {
        if (
          window.confirm(
            t("Đổi từ kỳ sau sang ", "Change next period to ") +
              monthlyTerms(p) +
              t("? Kỳ hiện tại giữ nguyên. Hạn mức mới chỉ có sau khi thanh toán thành công.",
                "? Your current period stays the same. The new allowance starts only after payment succeeds."),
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
      t("Bạn đã đăng xuất trên máy này. Chưa xác nhận được việc đóng phiên tại dịch vụ tài khoản.", "Signed out on this device. We could not confirm sign-out with the account service.");
  else if (!(error instanceof SignedOut) || new URLSearchParams(location.search).get("checkout") === "returned")
    msg(error.message);
  if (view || !el("member").hidden) return;
  try {
    const response = await fetch("/plans", { redirect: "error" });
    if (!response.ok) return;
    const data = await response.json();
    if (view || !el("member").hidden) return;
    el("offers").replaceChildren();
    if (dodoPage) picker.cards(el("offers"), data.plans);
    else for (const plan of data.plans) offerCard(el("offers"), plan);
    el("preview").hidden = false;
    if (dodoPage) {
      el("preview").querySelector("h2").textContent = t("Các gói AI của StartupBot", "StartupBot AI plans");
      el("preview").querySelector("p").textContent = t("Đăng nhập để xem gói hiện tại và kiểm tra các lựa chọn cho tài khoản của bạn.",
        "Sign in to check your subscription and see the options for your account.");
    }
  } catch {
    el("preview").hidden = true;
  }
});
