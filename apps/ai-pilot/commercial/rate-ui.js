import { breakEvenCommission, estimatePeriod } from "./economics.js";

const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (cents) => currency.format(cents / 100);
const loss = (cents) => (cents < 0 ? "Lỗ " + money(-cents) : cents === 0 ? "Hòa vốn" : "Còn " + money(cents));

function hundredths(input) {
  const value = input.value.trim().replace(",", ".");
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(value))
    throw Error("Nhập số không âm với tối đa hai chữ số thập phân.");
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

export function rateEditor(group, plan, publish, { node, action, provider, commissionBps = 1000 }) {
  const dodo = provider === "dodo";
  const rate = node(group, "details", "");
  node(rate, "summary", "Đổi giá và hạn mức cho khách mới");
  const price = node(node(rate, "label", dodo ? "Mã sản phẩm Dodo mới (pdt_…)" : "Mã giá Paddle mới (pri_…)"), "input", "");
  const decimal = (parent, label, value) => {
    const input = node(node(parent, "label", label), "input", "");
    input.inputMode = "decimal";
    input.value = String(value);
    return input;
  };
  const monthly = decimal(rate, "Giá tháng USD trước thuế", plan.amount / 100);
  const credits = decimal(rate, "Hạn mức AI mỗi tháng (USD)", plan.allowance / 1e6);
  const aiBps = plan.version === "ai-v2" ? plan.aiBps : null;
  if (aiBps !== null) {
    if (!Number.isSafeInteger(aiBps) || aiBps <= 0 || aiBps > 10000)
      throw Error("Tỷ lệ hạn mức AI không hợp lệ.");
    credits.disabled = true;
    node(rate, "small", "Ngân sách OpenRouter tự tính bằng " + aiBps / 100 + "% giá tháng trước thuế.");
    credits.setAttribute("aria-label", "Hạn mức AI tự động theo tỷ lệ của gói");
  }
  const preview = node(rate, "div", "");
  preview.className = "rate-preview";
  node(preview, "small", "Ước tính mỗi tháng khi khách dùng hết hạn mức");
  const result = node(preview, "strong", "");
  result.setAttribute("role", "status");
  const note = node(preview, "small", "");
  const more = node(preview, "details", "");
  node(more, "summary", "Thử chi phí và mức sử dụng");
  const commission = (commissionBps / 100).toLocaleString("vi-VN") + "%";
  node(more, "p", dodo
    ? "Giả định thẻ ngoài Mỹ, phí Dodo 6% + $0.40 và hoa hồng " + commission + ". Hãy kiểm tra phí thực tế trước khi bán."
    : "Giả định cho một đơn có hoa hồng " + commission + ", phí Paddle 5% + $0.50. Chi phí thử chỉ dùng ở đây.");
  const funding = node(node(more, "label", "Phí nạp OpenRouter"), "select", "");
  node(funding, "option", "Standard · 5,5%").value = "550";
  node(funding, "option", "Business · 8%").value = "800";
  funding.value = "550";
  const fx = decimal(more, "Phí đổi tiền (%)", 0);
  const gateway = decimal(more, "Máy chủ mỗi khách (USD)", 0);
  const support = decimal(more, "Hỗ trợ mỗi khách (USD)", 0);
  const numbers = node(more, "dl", "");
  node(more, "small", "Chưa tính thuế, phí tranh chấp hay chi phí khác. Khi hoàn hết, giả định vẫn mất phí thanh toán và đã dùng hết AI. Bạn có thể phải nạp tiền trước khi nhận doanh thu.");
  function calculate() {
    const amount = hundredths(monthly);
    const allowance = aiBps === null ? hundredths(credits) * 10000 : amount * aiBps;
    if (aiBps !== null) credits.value = (allowance / 1e6).toFixed(6).replace(/\.?0+$/, "");
    if (!amount || !allowance) throw Error("Giá và hạn mức AI phải lớn hơn 0.");
    if (allowance > amount * 10000) throw Error("Hạn mức AI không được vượt giá tháng.");
    const fxBps = hundredths(fx);
    if (fxBps > 10000) throw Error("Phí đổi tiền tối đa 100%.");
    const costs = {
      fundingBps: Number(funding.value),
      provider,
      commissionBps,
      fxBps,
      support: hundredths(support),
      gateway: hundredths(gateway),
    };
    const estimate = (change) => estimatePeriod({ amount, allowance }, { ...costs, ...change });
    const full = estimate();
    const share = ((100 * full.contribution) / amount).toLocaleString("vi-VN", {
      maximumFractionDigits: 1,
    });
    const summary = loss(full.contribution) + " · " + share + "%";
    return { amount, allowance, full, estimate, summary };
  }
  function update() {
    numbers.replaceChildren();
    note.textContent = "";
    try {
      const { full, estimate, summary } = calculate();
      result.textContent = summary;
      result.classList.toggle("warning", full.contribution <= 0);
      note.textContent = [
        ...(aiBps === null ? [] : [
          "Bán trực tiếp · " + loss(full.contribution + full.referral),
          "Có giới thiệu " + commission + " · " + loss(full.contribution),
        ]),
        "Phí thanh toán " + money(full.processing),
        "Phí nạp AI " + money(full.funding),
        "Hoa hồng " + money(full.referral),
        ...(full.fx + full.support + full.gateway ? ["Chi phí khác " + money(full.fx + full.support + full.gateway)] : []),
      ].join(" · ");
      const line = (label, value) => {
        node(numbers, "dt", label);
        node(numbers, "dd", value);
      };
      for (const use of [25, 50, 75, 100])
        line("Dùng " + use + "% AI", loss(estimate({ use }).contribution));
      if (dodo && aiBps !== null) {
        const limit = breakEvenCommission(full);
        line("Hoa hồng tối đa để hòa vốn theo giả định trên", limit === null
          ? "Lỗ cả khi không trả hoa hồng" : (limit / 100).toLocaleString("vi-VN") + "%");
      }
      line("Cần trả trước cho AI", money(full.inference + full.funding));
      line("Nếu hoàn toàn bộ", loss(estimate({ refund: full.amount }).contribution));
    } catch (error) {
      result.classList.add("warning");
      result.textContent = error.message;
    }
  }
  rate.addEventListener("input", update);
  funding.addEventListener("change", update);
  update();
  action(rate, "Xác nhận riêng giá và hạn mức", async () => {
    const { amount, allowance, summary } = calculate();
    const proposed = { plan: plan.id, price: price.value.trim(), amount, allowance, ...(aiBps === null ? {} : { aiBps }) };
    if (dodo && !/^pdt_[A-Za-z0-9_-]{1,124}$/.test(proposed.price)) throw Error("Kiểm tra mã sản phẩm Dodo mới.");
    if (!dodo && !/^pri_[a-z0-9]{26}$/.test(proposed.price)) throw Error("Kiểm tra mã giá Paddle mới.");
    const confirm = [
      plan.name + " · " + proposed.price,
      "Giá tháng " + money(plan.amount) + " → " + money(amount),
      "Hạn mức AI " + money(plan.allowance / 10000) + " → " + money(allowance / 10000),
      "Ước tính nếu dùng hết AI · " + summary,
      "Chỉ áp dụng cho hợp đồng mới. Các chỉnh sửa khác chưa lưu sẽ mất.",
    ];
    if (window.confirm(confirm.join("\n"))) await publish(proposed);
  });
}
