import { breakEvenCommission, estimatePeriod } from "./economics.js";

const planNames = ["Starter", "Plus", "Pro", "Super", "Max", "Ultra"];
const maxUses = 2147483647;

function localTime(ms) {
  const date = new Date(ms);
  const wall = new Date(ms - date.getTimezoneOffset() * 60000);
  return Number.isFinite(wall.getTime()) ? wall.toISOString().slice(0, -1) : "";
}

function whole(input, maximum) {
  const value = Number(input.value);
  return /^\d+$/.test(input.value) && Number.isSafeInteger(value) && value > 0 && value <= maximum ? value : 0;
}

function percentage(input) {
  const match = /^(\d{1,2})(?:\.(\d{1,2}))?$/.exec(input.value);
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : 0;
}

export function renderPromotionAdmin({ root, policy, catalog = [], aiBps, commissionBps = 1000, node, t, submit, notify }) {
  if (!policy) return;
  const { revision, campaigns } = policy;
  const section = node(root, "details", "");
  section.lang = t("vi", "en");
  node(section, "summary", t("Mã khuyến mãi", "Promo codes") + " (" + campaigns.length + ") · " +
    t("Phiên bản ", "Revision ") + revision);
  const picker = node(node(section, "label", t("Chiến dịch", "Campaign")), "select", "");
  picker.name = "campaign";
  node(picker, "option", t("Tạo chiến dịch mới", "Create a campaign")).value = "";
  for (const c of campaigns) {
    const state = c.active ? t("Đã bật", "Enabled") : t("Tạm dừng", "Paused");
    node(picker, "option", c.code + " · " + state).value = c.code;
  }
  const hint = node(section, "small", t("Hãy lưu hoặc bỏ thay đổi trước khi chọn chiến dịch khác.",
    "Save or discard your changes before switching campaigns."));
  const editor = node(section, "div", "");
  picker.addEventListener("change", () => {
    if (!picker.disabled) edit(campaigns.find(c => c.code === picker.value));
  });
  edit();

  function edit(original) {
    editor.replaceChildren();
    hint.hidden = true;
    picker.disabled = false;
    const box = node(editor, "fieldset", "");
    node(box, "legend", original ? t("Chỉnh sửa ", "Edit ") + original.code : t("Chiến dịch mới", "New campaign"));
    const field = (parent, name, label, type, value) => {
      const input = node(node(parent, "label", label), "input", "");
      input.name = name;
      input.type = type;
      if (type === "checkbox") input.checked = Boolean(value);
      else {
        input.value = value ?? "";
        input.required = true;
        if (type === "number") input.min = "1";
      }
      return input;
    };
    const code = field(box, "code", original ? t("Mã khuyến mãi", "Promo code") : t("Tiền tố mã", "Code prefix"), "text", original?.code);
    code.readOnly = Boolean(original);
    code.autocomplete = "off";
    code.spellcheck = false;
    node(box, "small", original
      ? t("Mã và số lượt đã dùng được giữ nguyên khi chỉnh sửa.", "Editing keeps the same code and redemption history.")
      : t("Nhập 3–11 ký tự A–Z, 0–9, _ hoặc -. Sau khi lưu, sao chép mã đầy đủ có đuôi ngẫu nhiên từ danh sách chiến dịch.",
        "Use 3–11 characters from A–Z, 0–9, _ or -. After saving, copy the full code with its random suffix from the campaign list."));
    const dates = node(box, "div", "");
    dates.className = "cards";
    function dateField(name, title) {
      const ms = original?.[name];
      const input = field(dates, name, title, "datetime-local", ms == null ? "" : localTime(ms));
      input.step = "0.001";
      const initial = input.value;
      return { input, read() {
        if (initial && input.value === initial) return ms;
        const when = Date.parse(input.value);
        if (!Number.isSafeInteger(when) || when < 0 ||
          Date.parse(localTime(when) + "Z") !== Date.parse(input.value + "Z")) return NaN;
        return when;
      } };
    }
    const start = dateField("start", t("Bắt đầu", "Starts"));
    const end = dateField("end", t("Hết hiệu lực", "Expires"));
    node(box, "small", t("Giờ trên thiết bị", "Device time") + " · " + Intl.DateTimeFormat().resolvedOptions().timeZone);

    const offer = node(box, "div", "");
    offer.className = "cards";
    const kind = node(node(offer, "label", t("Cách giảm giá", "Discount type")), "select", "");
    kind.name = "discountType";
    node(kind, "option", t("Theo phần trăm", "Percentage")).value = "bps";
    node(kind, "option", t("Số tiền cố định", "Fixed amount")).value = "cents";
    kind.value = original?.cents != null ? "cents" : "bps";
    const amount = node(offer, "div", "");
    let discount;
    function discountField(value) {
      amount.replaceChildren();
      const percent = kind.value === "bps";
      discount = field(amount, "discount", percent ? t("Mức giảm (%)", "Discount (%)") :
        t("Mức giảm (cent USD)", "Discount (US cents)"), "number", value);
      discount.min = discount.step = percent ? "0.01" : "1";
      discount.max = percent ? "99.99" : "99999999";
    }
    discountField(original?.bps != null ? original.bps / 100 : original?.cents);
    kind.addEventListener("change", () => discountField());
    node(box, "small", t("Sau khi giảm, số tiền trước thuế phải còn ít nhất 1 USD.",
      "The subtotal after discount must be at least $1 before tax."));

    const choices = node(box, "div", "");
    choices.className = "cards";
    function group(name, title, options) {
      const list = node(choices, "fieldset", "");
      node(list, "legend", title);
      const checks = options.map(([id, label]) => {
        const input = field(list, name, label, "checkbox", original?.[name].includes(id));
        input.value = id;
        return input;
      });
      return { first: checks[0], read: () => checks.filter(c => c.checked).map(c => c.value) };
    }
    const plans = group("plans", t("Gói áp dụng", "Eligible plans"), planNames.map(n => [n.toLowerCase(), n]));
    const actions = group("actions", t("Dùng khi", "Apply to"), [
      ["checkout", t("Mua gói mới", "New subscriptions")], ["upgrade", t("Nâng gói", "Upgrades")],
    ]);
    const limits = node(box, "div", "");
    limits.className = "cards";
    const uses = field(limits, "maxUses", t("Tổng số lượt tối đa", "Total redemption limit"), "number", original?.maxUses);
    const buyer = field(limits, "perBuyer", t("Số lượt tối đa mỗi khách", "Limit per buyer"), "number", original?.perBuyer ?? 1);
    uses.max = buyer.max = String(maxUses);
    const referral = field(box, "allowReferral", t("Cho phép dùng cùng mã giới thiệu", "Allow referrals"),
      "checkbox", original?.allowReferral ?? true);
    node(box, "small", t("Hoa hồng tính trên số tiền thực trả sau giảm giá, trước thuế.",
      "Referral commission is based on the discounted subtotal before tax."));
    const funded = field(box, "funded", t("Dùng ngân sách tiếp thị để giữ nguyên hạn mức AI",
      "Use marketing funds to keep the full AI allowance"), "checkbox", original?.funded);
    node(box, "small", t("Nếu bỏ chọn, hạn mức AI tính theo tỷ lệ của hợp đồng trên giá gói sau giảm giá, trước thuế.",
      "When unchecked, the plan’s AI budget rate applies to its price after promotional discounts, before tax."));
    if (Number.isSafeInteger(aiBps)) {
      const warning = node(box, "small", "");
      warning.setAttribute("role", "status");
      warning.hidden = true;
      const model = node(box, "details", "");
      model.className = "rate-preview campaign-preview";
      node(model, "summary", t("Ước tính lãi lỗ khi dùng mã", "Estimate campaign margin"));
      const subtotal = field(model, "sampleSubtotal", t("Số tiền trước ưu đãi sau khi trừ gói cũ (USD)",
        "Subtotal after any plan credit (USD)"), "number", 150);
      subtotal.step = "0.01";
      const result = node(model, "output", "");
      result.setAttribute("aria-live", "polite");
      const headroom = node(model, "small", "");
      node(model, "small", t(
        "Giả định dùng hết ngân sách AI " + aiBps / 100 + "% theo giá hiện tại, thuế 10%, phí thẻ quốc tế 6% + $0.40 và phí nạp AI 5,5%. Chưa tính chi phí vận hành. Số thử này không được lưu.",
        "Assumes full use of the current " + aiBps / 100 + "% AI budget, sample tax of 10%, international card fees of 6% + $0.40 and 5.5% AI funding fees. Excludes overhead. This example is not saved."));
      const money = n => (n < 0 ? "−" : "") + "$" + (Math.abs(n) / 100).toFixed(2);
      const breakdown = node(model, "dl", "");
      const estimate = base => {
        const deduction = kind.value === "bps" ? Math.floor(base * percentage(discount) / 10000) : whole(discount, 99999999);
        const net = base - deduction;
        if (!Number.isSafeInteger(base) || base > 99999999 || deduction < 1 || net < 100) return;
        const tax = Math.round(net / 10);
        return estimatePeriod({ amount: net + tax, allowance: (funded.checked ? base : net) * aiBps },
          { provider: "dodo", tax, commissionBps });
      };
      const limitLabel = cost => {
        const limit = breakEvenCommission(cost);
        return limit === null ? t("Lỗ cả khi không có hoa hồng", "Loss even without commission")
          : t("Hoa hồng tối đa để hòa vốn ", "Break-even commission ceiling ") + (limit / 100).toFixed(2) + "%";
      };
      const marginOf = cost => cost.contribution + (referral.checked ? 0 : cost.referral);
      const recalculate = () => {
        const cost = estimate(Math.round(subtotal.valueAsNumber * 100));
        const percent = commissionBps / 100 + "%";
        result.textContent = cost ? t("Thực thu trước thuế ", "Before tax ") + money(cost.eligible) +
          t(" · Còn lại ", " · Margin ") + money(cost.contribution + cost.referral) +
          (referral.checked ? t(" · Nếu trả hoa hồng " + percent + " còn ", " · With a " + percent + " referral fee ") + money(cost.contribution) : "")
          : t("Nhập số tiền và mức giảm hợp lệ.", "Enter a valid subtotal and discount.");
        result.classList.toggle("warning", !!cost && marginOf(cost) <= 0);
        headroom.textContent = cost && referral.checked ? limitLabel(cost) : "";
        breakdown.replaceChildren();
        const risk = [];
        const scope = actions.read();
        const selected = plans.read();
        if (scope.includes("checkout")) {
          for (const plan of catalog.filter(p => selected.includes(p.id))) {
            const sale = estimate(plan.amount);
            node(breakdown, "dt", t("Mua mới ", "New ") + plan.name);
            const label = sale ? money(marginOf(sale)) + (referral.checked ? " · " + limitLabel(sale) : "")
              : t("Không đủ điều kiện giảm", "Discount unavailable");
            const amountLine = node(breakdown, "dd", label);
            if (sale && marginOf(sale) <= 0) amountLine.className = "warning";
            if (sale && marginOf(sale) <= 0) risk.push(plan.name);
          }
        }
        if (scope.includes("upgrade") && cost && marginOf(cost) <= 0)
          risk.push(t("ví dụ nâng gói", "sample upgrade"));
        warning.hidden = !risk.length;
        warning.className = "campaign-warning";
        warning.textContent = risk.length ? t("Ước tính không còn lãi khi dùng hết AI cho ", "Estimated margin is zero or negative at full usage for ") +
          risk.join(", ") + t(". Xem chi phí bên dưới trước khi bật mã.", ". Review estimated costs before enabling.") : "";
      };
      for (const event of ["input", "change"]) {
        box.addEventListener(event, recalculate);
        model.addEventListener(event, e => { e.stopPropagation(); recalculate(); });
      }
      recalculate();
    }
    const active = field(box, "active", t("Bật mã trong thời gian đã chọn", "Enable for the selected dates"),
      "checkbox", original?.active);
    const error = node(box, "p", "");
    error.setAttribute("role", "alert");
    const save = node(box, "button", t("Lưu chiến dịch", "Save campaign"));
    const discard = node(box, "button", t("Bỏ thay đổi", "Discard changes"));
    save.type = discard.type = "button";
    const markEdited = () => {
      picker.disabled = true;
      hint.hidden = false;
    };
    box.addEventListener("input", markEdited);
    box.addEventListener("change", markEdited);
    discard.addEventListener("click", () => {
      if (box.disabled) return;
      edit(original);
      picker.focus();
    });
    function invalid(input, message) {
      error.textContent = message;
      input.focus();
    }
    save.addEventListener("click", async () => {
      if (box.disabled || !root.contains(box)) return;
      const token = original?.code ?? code.value.trim().toUpperCase();
      if (!original && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{2,10}$/.test(code.value.trim()))
        return invalid(code, t("Kiểm tra lại định dạng mã.", "Check the code format."));
      if (!original && campaigns.some(c => c.code === token || c.code.slice(0, -21) === token))
        return invalid(code, t("Mã này đã tồn tại.", "This code already exists."));
      const since = start.read(), until = end.read();
      if (!Number.isFinite(since)) return invalid(start.input, t("Chọn thời điểm bắt đầu hợp lệ.", "Choose a valid start time."));
      if (!(until > since)) return invalid(end.input, t("Thời điểm kết thúc phải sau khi bắt đầu.", "Expiry must follow the start time."));
      const value = kind.value === "bps" ? percentage(discount) : whole(discount, 99999999);
      if (!value) return invalid(discount, t("Kiểm tra lại mức giảm.", "Check the discount amount."));
      const selectedPlans = plans.read(), selectedActions = actions.read();
      if (!selectedPlans.length) return invalid(plans.first, t("Chọn ít nhất một gói.", "Select at least one plan."));
      if (!selectedActions.length) return invalid(actions.first, t("Chọn ít nhất một hình thức áp dụng.", "Select at least one action."));
      const total = whole(uses, maxUses), perBuyer = whole(buyer, total);
      if (!total) return invalid(uses, t("Nhập số lượt tối đa hợp lệ.", "Enter a valid redemption limit."));
      if (!perBuyer) return invalid(buyer, t("Mỗi khách được dùng từ 1 lượt đến tổng số lượt tối đa.",
        "The per-buyer limit must be between 1 and the total limit."));
      const next = {
        code: token, active: active.checked, start: since, end: until,
        plans: selectedPlans, actions: selectedActions, [kind.value]: value,
        maxUses: total, perBuyer, allowReferral: referral.checked, funded: funded.checked,
      };
      const updated = original ? campaigns.map(c => c === original ? next : c) : [...campaigns, next];
      error.textContent = "";
      markEdited();
      box.disabled = true;
      try {
        await submit({ revision, campaigns: updated });
      } catch {
        if (!root.contains(box)) return;
        error.textContent = t("Chưa lưu được. Hãy tải lại để kiểm tra phiên bản chiến dịch trước khi thử lại.",
          "Couldn’t save. Reload and check the campaign revision before trying again.");
        notify(error.textContent);
      } finally {
        box.disabled = false;
      }
    });
  }
}
