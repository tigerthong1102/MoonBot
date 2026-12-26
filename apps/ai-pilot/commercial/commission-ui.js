import { t } from "./billing-language.js";

export function commissionQueue(root, { node, action, bind, api, control, cents }) {
  const box = node(root, "details", "");
  node(box, "summary", t("Duyệt hoa hồng", "Review commissions"));
  const filter = node(box, "select", "");
  filter.setAttribute("aria-label", t("Trạng thái hoa hồng", "Commission status"));
  const states = {
    pending: t("Chờ duyệt", "Pending"),
    recover: t("Cần đối soát", "Reconcile"),
    approved: t("Đã duyệt", "Approved"),
    withheld: t("Tạm giữ", "Withheld"),
    paid: t("Đã chi", "Paid"),
  };
  for (const [value, title] of Object.entries(states)) node(filter, "option", title).value = value;
  const status = node(box, "p", "");
  status.setAttribute("role", "status");
  const list = node(box, "div", "");
  const more = node(box, "button", t("Xem thêm", "Show more"));
  more.hidden = true;
  const batch = node(box, "div", "");
  const selected = new Map();
  let next, version = 0;

  function selection() {
    batch.replaceChildren();
    if (!selected.size) return;
    const rows = [...selected.values()];
    const first = rows[0];
    if (rows.some(r => r.affiliate !== first.affiliate || r.policy !== first.policy) || rows.length > 500) {
      node(batch, "p", t("Chọn tối đa 500 khoản cùng người nhận và chính sách.", "Select up to 500 items for one recipient and policy."));
      return;
    }
    const total = rows.reduce((sum, row) => sum + row.amount, 0);
    node(batch, "p", first.affiliate + " · " + rows.length + " · " + cents(total));
    action(batch, t("Ghi nhận tiền đã chuyển bên ngoài", "Record an external payment"), () =>
      control("paid", "", { payments: [...selected.keys()] }));
  }

  function render(row, state, now) {
    const card = node(list, "article", "");
    card.className = "receipt";
    node(card, "strong", row.payment + " · " + cents(row.amount));
    node(card, "p", t("Người nhận ", "Recipient ") + (row.affiliate || row.friendCode) + t(" · Chính sách ", " · Policy ") + row.policy +
      t(" · Doanh thu đủ điều kiện ", " · Eligible revenue ") + cents(row.eligible));
    if (!row.affiliate)
      node(card, "p", t("Chờ người mời đăng nhập để xác minh mã.", "Waiting for the inviter to sign in to verify the code."));
    if (row.reviewFlag)
      node(card, "p", t("Nhiều đăng ký cùng mạng hoặc cùng mã trong một giờ. Hãy kiểm tra từng giao dịch.",
        "Multiple signups from one network or code in an hour. Check each purchase."));
    if (row.reference)
      node(card, "p", t("Đã ghi nhận ", "Recorded ") + row.reference + (row.recorded == null ? "" : " · " + cents(row.recorded)));
    if (state === "pending") {
      node(card, "p", t("Có thể xét từ ", "Eligible for review on ") + new Date(row.releaseAt).toLocaleString(t("vi-VN", "en-US")));
      if (row.affiliate && row.releaseAt <= now && row.amount > 0)
        action(card, t("Duyệt ", "Approve ") + row.payment, () => control("approve", row.payment, { expected: row }));
    }
    if (state === "approved" && row.friendCode) {
      node(card, "small", t("Đã ghi nhận hoa hồng. Chưa mở rút tiền qua KYC/AML.",
        "Commission earned. KYC/AML verification for withdrawals is not available yet."));
      return;
    }
    if (state === "approved") {
      const label = node(card, "label", t("Chọn để ghi nhận đã chi ", "Select to record a payout "));
      const input = node(label, "input", "");
      input.type = "checkbox";
      input.addEventListener("change", () => {
        if (input.checked) selected.set(row.payment, row);
        else selected.delete(row.payment);
        selection();
      });
    }
  }

  async function load(cursor) {
    const ticket = ++version;
    if (!cursor) {
      list.replaceChildren();
      selected.clear();
      selection();
      next = null;
    }
    status.textContent = t("Đang tải…", "Loading…");
    more.hidden = true;
    const state = filter.value;
    try {
      const page = await api("admin", { action: "commissionQueue", state, cursor });
      if (ticket !== version) return;
      for (const row of page.rows) render(row, state, page.now);
      next = page.next;
      status.textContent = states[state] + " · " + list.childElementCount;
      more.hidden = !next;
    } catch (error) {
      if (ticket !== version) return;
      more.hidden = !cursor;
      status.textContent = error.message;
    }
  }
  box.addEventListener("toggle", () => { if (box.open) load(); });
  filter.addEventListener("change", () => load());
  bind(more, () => load(next));
  action(box, t("Tải lại danh sách", "Refresh commissions"), () => load());
}
