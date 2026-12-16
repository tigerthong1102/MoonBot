const labels = new Map([
  ["owner", "Tài khoản"],
  ["providerName", "Tên khóa OpenRouter"],
  ["invoice", "Hóa đơn"],
  ["payment", "Giao dịch"],
  ["subscription", "Thuê bao"],
  ["order", "Đơn hàng"],
]);
const states = new Map([
  ["pending", "Đang chờ"],
  ["active", "Đang hoạt động"],
  ["canceled", "Đã hủy"],
  ["paused", "Tạm dừng"],
  ["past_due", "Quá hạn"],
  ["partial", "Hoàn một phần"],
  ["refunded", "Đã hoàn toàn bộ"],
  ["disputed", "Đang tranh chấp"],
  ["restored", "Đã khôi phục"],
  ["review", "Cần kiểm tra"],
  ["creating", "đang tạo"],
  ["assigning", "đang cấp"],
  ["ready", "sẵn sàng"],
  ["disabling", "đang tắt"],
  ["disabled", "đã tắt"],
  ["orphan", "cần đối soát"],
]);
const state = (value) => states.get(value) ?? value;

export function accountLookup(root, { node, bind, api, date, usd, vnd }) {
  const box = node(root, "section", "");
  box.className = "account-lookup";
  node(box, "h3", "Tra cứu khách hàng và hóa đơn");
  const current = node(box, "button", "Xem tất cả tài khoản trong kỳ");
  current.type = "button";
  node(box, "p", "Tra cứu theo mã chính xác hoặc tên khóa trên OpenRouter, kể cả các kỳ trước.");
  const form = node(box, "form", "");
  const field = node(node(form, "label", "Tìm theo"), "select", "");
  for (const [key, title] of labels) node(field, "option", title).value = key;
  const input = node(node(form, "label", "Mã cần tìm"), "input", "");
  input.required = true;
  input.autocomplete = "off";
  input.maxLength = 256;
  input.spellcheck = false;
  node(form, "button", "Tra cứu").type = "submit";
  const status = node(box, "p", "");
  status.setAttribute("role", "status");
  const results = node(box, "div", "");
  const more = node(box, "button", "Xem thêm");
  more.type = "button";
  more.hidden = true;
  let version = 0,
    next, all = false;

  function clear() {
    version++;
    all = false;
    next = undefined;
    more.hidden = true;
    results.replaceChildren();
    status.textContent = "";
  }
  field.addEventListener("change", clear);
  input.addEventListener("input", clear);
  bind(
    form,
    () => {
      clear();
      return search();
    },
    "submit",
  );
  bind(current, () => {
    clear();
    input.value = "";
    all = true;
    return search();
  });
  bind(more, () => search(next));

  async function search(cursor) {
    const value = input.value.trim();
    if (!all && !value) {
      status.textContent = "Nhập mã cần tra cứu.";
      return;
    }
    const ticket = ++version;
    more.hidden = true;
    status.textContent = "Đang tra cứu…";
    try {
      const selector = all ? { field: "current" } : { field: field.value, value };
      const page = await api("admin", { action: "lookup", ...selector, cursor });
      if (ticket !== version) return;
      for (const row of page.rows) render(row);
      next = page.next;
      more.hidden = !next;
      status.textContent = results.childElementCount
        ? "Đã hiển thị " + results.childElementCount + " kết quả, mới nhất trước."
        : "Không tìm thấy đơn hàng hoặc kỳ sử dụng khớp với mã này.";
    } catch (error) {
      if (ticket !== version) return;
      status.textContent = "Chưa tải được kết quả. Hãy thử lại.";
      more.hidden = !cursor;
      throw error;
    }
  }

  function render(row) {
    const card = node(results, "article", "");
    const money = (n) => (n == null ? "chưa xác định" : row.currency === "VND" ? vnd(n) : usd(n * 10000));
    node(card, "h4", row.name + " · " + row.owner);
    if (row.invoice) node(card, "small", "Hóa đơn " + row.invoice);
    node(
      card,
      "p",
      state(row.state) +
        (row.retired ? " · Hợp đồng cũ" : "") +
        (row.scheduledAction === "cancel"
          ? " · Đã hẹn hủy"
          : row.scheduledAction === "pause"
            ? " · Đã hẹn tạm dừng"
            : ""),
    );
    if (row.paused) node(card, "strong", "Quản trị đã tạm dừng tài khoản");
    if (row.frozen) node(card, "p", "Kỳ này đang bị tạm giữ");
    if (row.payment) {
      const period = row.current ? "Kỳ hiện tại" : "Kỳ sử dụng";
      node(card, "p", period + " · " + date(row.start) + " – " + date(row.end));
      if (row.credits > 0) {
        const meter = node(card, "progress", "");
        meter.setAttribute("aria-label", "Hạn mức AI đã dùng và đang giữ");
        meter.max = row.credits;
        meter.value = row.used + row.pending;
      }
      node(
        card,
        "p",
        "Hạn mức AI " +
          usd(row.credits) +
          " · Đã dùng " +
          usd(row.used) +
          " · Đang giữ " +
          usd(row.pending) +
          " · Còn lại trong kỳ " +
          usd(row.remaining),
      );
      node(
        card,
        "p",
        row.currency === "USD"
          ? "Giá trước thuế " + money(row.amount) + " · Thuế " + money(row.tax) + " · Phí " + money(row.fee)
          : "Giá đơn hàng " + money(row.amount),
      );
      if (row.resolution) {
        const final = ["partial", "refunded", "restored"].includes(row.resolution);
        let adjustment = "Điều chỉnh · " + state(row.resolution);
        if (final && Number.isSafeInteger(row.subtotal)) {
          adjustment += " · Còn lại trước thuế " + money(row.subtotal);
          if (Number.isSafeInteger(row.retainedTax))
            adjustment += " · Sau thuế " + money(row.subtotal + row.retainedTax);
        }
        node(card, "p", adjustment);
      }
      node(
        card,
        "p",
        "Cấp quyền AI · " +
          (state(row.provisioning) ?? "chưa có thông tin") +
          (row.hash ? " · Mã khóa " + row.hash : ""),
      );
      if (row.week) {
        const reset = row.week.nextAt ? " · Đặt lại " + new Date(row.week.nextAt).toLocaleString("vi-VN") : " · Đợt cuối kỳ";
        node(card, "p", "Đợt 7 ngày · Còn " + usd(row.week.remaining) + " / " + usd(row.week.limit) + reset);
      }
      if (row.providerName) {
        node(card, "p", "OpenRouter · " + row.providerName + " · Trần " + usd(row.providerLimit));
        node(card, "p", "Còn trong trần sau tạm giữ " + usd(Math.max(0, row.providerLimit - row.spent)) +
          " · Chưa tính giới hạn cá nhân và theo thời gian.");
        if (row.hash) {
          const refresh = node(card, "button", "Đối soát OpenRouter");
          refresh.type = "button";
          const result = node(card, "p", "");
          result.setAttribute("role", "status");
          bind(refresh, async () => {
            result.textContent = "Đang đối soát…";
            try {
              const info = await api("admin", { action: "providerUsage", name: row.providerName });
              result.textContent = [
                info.disabled ? "Đã tắt" : "Đang bật",
                "OpenRouter ghi nhận " + usd(info.used),
                "Trần " + usd(info.limit),
                info.matches ? "Trần khớp" : "Trần không khớp, cần kiểm tra",
                new Date(info.at).toLocaleString("vi-VN"),
              ].join(" · ");
            } catch {
              result.textContent = "Chưa lấy được số liệu OpenRouter. Hãy thử lại.";
            }
          });
        }
      }
    } else node(card, "p", "Chưa cấp kỳ sử dụng · Giá đơn hàng " + money(row.amount));
    node(card, "p", row.attributed ? "Đã ghi nhận giới thiệu" : "Chưa ghi nhận giới thiệu");
    const details = node(card, "details", "");
    node(details, "summary", "Mã đối soát");
    for (const [key, title] of labels) {
      if (key === "providerName") continue;
      const id = row[key === "order" ? "orderId" : key];
      if (id) node(details, "p", title + " · " + id);
    }
  }
}
