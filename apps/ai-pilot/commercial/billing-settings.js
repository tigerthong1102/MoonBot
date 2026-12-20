const retryAfterRefresh = new WeakMap();

function cancellationIdentity(a) {
  return JSON.stringify([a.view, a.email, a.subscriptionView, a.revision, a.period?.plan, a.period?.id, a.period?.end]);
}

function portalLogin(a) {
  if (a.billingProvider !== "dodo" || !a.subscribed || typeof a.billingBusiness !== "string" ||
      !/^bus_[A-Za-z0-9_-]{1,124}$/.test(a.billingBusiness)) return;
  if (a.environment === "live") return "https://customer.dodopayments.com/login/" + a.billingBusiness;
  if (a.environment === "sandbox") return "https://test.customer.dodopayments.com/login/" + a.billingBusiness;
}

function paymentHistory(root, payments, { node, t, price, date, button, review }) {
  const title = t("Lịch sử giao dịch", "Transaction history");
  node(root, "h2", title).className = "billing-row";
  if (!payments.length) {
    node(root, "p", t("Chưa có giao dịch.", "No transactions yet."));
    return;
  }
  const table = node(root, "table", "");
  table.setAttribute("aria-label", title);
  const header = node(node(table, "thead", ""), "tr", "");
  const headings = [t("Loại", "Type"), t("Ngày", "Date"), t("Trạng thái", "Status"),
    t("Số tiền", "Amount"), t("Hành động", "Action")];
  for (const name of headings) {
    const th = node(header, "th", "");
    th.scope = "col";
    node(th, "span", name).className = "billing-sr";
  }
  const body = node(table, "tbody", "");
  for (const row of payments) {
    const name = (row.upgrade ? t("Nâng cấp · ", "Upgrade · ") : "") + (row.name || row.plan);
    const paidOn = date(row.start);
    const status = row.frozen ? t("Tạm giữ", "On hold")
      : row.resolution === "disputed" ? t("Đang tranh chấp", "Disputed")
      : ["pending", "review"].includes(row.resolution) ? t("Đang kiểm tra", "Under review")
      : row.resolution && row.resolution !== "restored" ? t("Đã điều chỉnh", "Adjusted")
      : t("Đã thanh toán", "Paid");
    const vnd = row.currency === "VND";
    const money = n => vnd ? n.toLocaleString("vi-VN") + " ₫" : price(n) + " USD";
    const tax = !vnd && Number.isSafeInteger(row.tax);
    const total = !Number.isSafeInteger(row.amount) ? t("Đang kiểm tra", "Under review")
      : tax ? money(row.amount + row.tax)
      : money(row.amount) + (vnd ? "" : t(" trước thuế", " before tax"));
    const tr = node(body, "tr", "");
    for (const text of [name, paidOn, status, total]) node(tr, "td", text);
    const details = t("Chi tiết hóa đơn", "Invoice details");
    const show = button(node(tr, "td", ""), t("Chi tiết", "Details"), () => {
      review(details, box => {
        const lines = node(box, "dl", "");
        function line(label, value) {
          node(lines, "dt", label);
          node(lines, "dd", value);
        }
        line(headings[0], name);
        line(headings[1], paidOn);
        line(headings[2], status);
        if (row.invoice) line(t("Số hóa đơn", "Invoice number"), row.invoice);
        if (row.end) line(t("Hết kỳ", "Period ends"), date(row.end));
        if (row.breakdown) {
          const { from, list, credit, elapsedBps, usageBps, promoAmount, promoCode } = row.breakdown;
          const pct = value => (value / 100).toLocaleString(t("vi-VN","en-US")) + "%";
          if (Number.isSafeInteger(list)) line(row.upgrade ? t("Giá tháng mới", "New month") :
            t("Giá tháng đầu", "First month"), money(list));
          if (row.upgrade && from) {
            if (Number.isSafeInteger(elapsedBps)) line(t("Thời gian đã qua", "Time elapsed"), pct(elapsedBps));
            if (Number.isSafeInteger(usageBps)) line(t("Hạn mức AI đã dùng", "AI allowance used"), pct(usageBps));
            if (Number.isSafeInteger(credit)) line(t("Trừ phần còn lại của ", "Unused value of ") + from, "−" + money(credit));
          }
          if (Number.isSafeInteger(promoAmount) && promoAmount > 0) {
            const code = promoCode ? " " + promoCode : "";
            line(t("Ưu đãi", "Promo") + code, "−" + money(promoAmount));
          }
        }
        if (tax && Number.isSafeInteger(row.amount)) {
          line(t("Trước thuế", "Before tax"), money(row.amount));
          line(t("Thuế", "Tax"), money(row.tax));
        }
        line(headings[3], total);
        if (row.resolution && Number.isSafeInteger(row.subtotal)) {
          if (Number.isSafeInteger(row.retainedTax)) line(t("Sau điều chỉnh", "Adjusted total"), money(row.subtotal + row.retainedTax));
          else line(t("Sau điều chỉnh, trước thuế", "Adjusted before tax"), money(row.subtotal));
        }
      }, undefined, row.invoiceView);
    });
    show.setAttribute("aria-label", [details, name, paidOn].join(" · "));
    show.setAttribute("aria-haspopup", "dialog");
  }
}

export function renderBillingSettings({ root, a, node, t, price, modal, checkout, api, refresh, current, notify }) {
  const retry = a.cancellationPending && retryAfterRefresh.get(root)?.identity === cancellationIdentity(a);
  retryAfterRefresh.delete(root);
  function close() {
    if (modal.open) modal.close();
    modal.replaceChildren();
  }
  if (modal.querySelector(".billing-review")) close();
  root.replaceChildren();
  root.classList.add("billing-settings");
  const date = (value, precise = false) => new Date(value).toLocaleString(t("vi-VN", "en-US"), {
    year: "numeric", month: "short", day: "numeric",
    ...(precise ? { hour: "numeric", minute: "2-digit", timeZoneName: "short" } : {}),
  });
  const button = (parent, label, onclick) => Object.assign(node(parent, "button", label), {
    type: "button", className: "billing-pill", onclick,
  });
  const link = (parent, label, href) => Object.assign(node(parent, "a", label), { href, className: "billing-pill" });
  link(root, t("Quay lại tài khoản", "Back to account"), "#account");
  const title = node(root, "h1", t("Thanh toán", "Billing"));
  title.tabIndex = -1;
  node(root, "p", t("Xem lại thông tin gói đăng ký và thanh toán của bạn",
    "Review your subscription and billing information")).className = "billing-intro";
  const active = () => current() && title.isConnected && !root.hidden;
  const cancel = t("Huỷ gói", "Cancel plan");
  function review(label, fill, confirm, invoiceView) {
    if (!active() || modal.open) return;
    modal.replaceChildren();
    const box = node(modal, "div", "");
    box.className = "billing-review";
    const heading = node(box, "h2", label);
    heading.id = "reviewHeading";
    if (!confirm) {
      heading.tabIndex = -1;
      heading.autofocus = true;
    }
    fill(box);
    const actions = node(box, "div", "");
    actions.className = "billing-actions";
    const back = button(actions, t("Quay lại", "Back"), () => {
      if (modal.contains(box)) close();
    });
    if (invoiceView) {
      const label = t("Tải hóa đơn PDF", "Download invoice PDF");
      const error = node(box, "p", "");
      error.setAttribute("role", "alert");
      const available = () => active() && modal.open && modal.contains(box);
      const download = button(actions, label, async () => {
        if (download.disabled || !available()) return;
        download.disabled = true;
        download.textContent = t("Đang tải…", "Downloading…");
        error.textContent = "";
        try {
          const pdf = await api("invoice", { invoiceView });
          if (!available() || pdf?.type !== "application/pdf") throw new Error();
          const win = box.ownerDocument.defaultView;
          const url = win.URL.createObjectURL(pdf);
          const anchor = node(box, "a", "");
          try {
            anchor.href = url;
            anchor.download = "StartupBot-invoice.pdf";
            anchor.click();
          } finally {
            anchor.remove();
            win.setTimeout(() => win.URL.revokeObjectURL(url), 30000);
          }
        } catch {
          if (available()) error.textContent = t("Chưa tải được hóa đơn. Vui lòng thử lại.",
            "Unable to download this invoice. Please try again.");
        } finally {
          download.disabled = false;
          download.textContent = label;
        }
      });
      download.classList.add("billing-download");
    }
    if (confirm) {
      const submit = button(actions, cancel, async () => {
        if (submit.disabled || !modal.open || !modal.contains(box) || !active()) return;
        submit.disabled = true;
        close();
        await confirm();
      });
      submit.classList.add("billing-cancel");
    }
    modal.showModal();
    (confirm ? back : heading).focus({ preventScroll: true });
    modal.scrollTop = 0;
  }

  const p = a.plans.find(plan => plan.id === a.period?.plan);
  const cancelled = a.scheduledAction === "cancel" && a.state === "active" && !a.renew;
  const pending = a.cancellationPending || a.upgradePending || a.planChangePending;
  const summary = node(root, "div", "");
  summary.className = "billing-row billing-plan";
  const plan = node(summary, "div", "");
  node(plan, "h2", p ? p.name : t("Gói AI", "AI plan"));
  if (p) node(plan, "p", price(p.amount) + t(" USD/tháng trước thuế", " USD/month before tax"));
  if (cancelled && a.period?.end) node(plan, "p", t("Hết hạn vào ", "Expires on ") + date(a.period.end, true));
  else if (p && !pending && a.renew && a.nextAt && a.state === "active") {
    const next = a.plans.find(option => option.id === a.nextPlan);
    node(plan, "p", (next ? t("Chuyển sang " + next.name + " vào ", "Switches to " + next.name + " on ")
      : t("Gia hạn vào ", "Renews on ")) + date(a.nextAt));
  } else if (a.period?.end) node(plan, "p", t("Kỳ hiện tại kết thúc vào ", "Current period ends on ") + date(a.period.end));
  else if (!a.subscribed) node(plan, "p", t("Bạn chưa đăng ký gói nào.", "You have no active subscription."));
  if (!a.cancellationPending && !a.upgradePending && (!a.planChangePending || a.nextPlan)) {
    link(summary, p && a.renew ? t("Đổi gói", "Change plan") : t("Xem các gói", "View plans"), "#plans");
  }
  paymentHistory(root, a.payments, { node, t, price, date, button, review });

  const portal = portalLogin(a);
  function portalSection(label, action) {
    const row = node(root, "div", "");
    row.className = "billing-row";
    node(row, "h2", label);
    if (!portal) return;
    const login = link(row, action, portal);
    login.target = "_blank";
    login.rel = "noopener noreferrer";
    login.referrerPolicy = "no-referrer";
    login.setAttribute("aria-label", action + " · " + label + t(" trên Dodo (thẻ mới)", " on Dodo (new tab)"));
  }
  portalSection(t("Thông tin thanh toán", "Billing information"), t("Chỉnh sửa", "Edit"));
  node(root, "bdi", a.email);
  if (portal) node(root, "p", t("Đăng nhập Dodo bằng email mua gói để cập nhật thông tin thanh toán.",
    "Sign in to Dodo with your purchase email to update your billing information."));
  portalSection(t("Phương thức thanh toán", "Payment method"), t("Thêm mới", "Add new"));
  if (portal) node(root, "p", a.environment === "sandbox"
    ? t("Chỉ dùng thông tin thanh toán thử trên Dodo Test.", "Use test payment details only on Dodo Test.")
    : t("Đăng nhập Dodo bằng email mua gói để quản lý thẻ.", "Sign in to Dodo with your purchase email to manage cards."));
  else node(root, "p", a.subscribed
    ? t("Kiểm tra liên kết trên biên lai Dodo.", "Check the link on your Dodo receipt.")
    : t("Chưa có phương thức thanh toán.", "No payment method yet."));

  const support = node(root, "p", "");
  Object.assign(node(support, "a", t("Hỗ trợ thanh toán", "Get billing help")), {
    href: "mailto:support@startupbot.ai", referrerPolicy: "no-referrer",
  });
  if (!a.subscribed || a.admin || a.billingProvider !== "dodo") return;
  const footer = node(root, "div", "");
  footer.className = "billing-row billing-end";
  const message = node(footer, "div", "");
  const status = node(message, "p", "");
  status.setAttribute("role", "status");
  let checking = false;
  function checkStatus(verify) {
    const check = button(footer, verify ? t("Kiểm tra trạng thái", "Check status") : t("Cập nhật", "Refresh"), async () => {
      if (!active() || checking || !check.isConnected || modal.open) return;
      checking = check.disabled = true;
      const attempt = { identity: cancellationIdentity(a) };
      notify("");
      try {
        if (verify) {
          let result;
          try {
            result = await api("cancellation-status", { subscriptionView: a.subscriptionView });
          } catch (error) {
            if (error.code !== "subscription_changed") throw error;
          }
          if (!active()) return;
          if (result?.pending === true) retryAfterRefresh.set(root, attempt);
        }
        if (active()) await refresh();
      } catch (error) {
        if (active()) notify(error.message);
      } finally {
        if (retryAfterRefresh.get(root) === attempt) retryAfterRefresh.delete(root);
        checking = check.disabled = false;
      }
    });
  }
  const canCancel = p && a.state === "active" && a.renew && !a.scheduledAction && !a.period.frozen &&
    !a.payos?.prepaid && !a.payos?.pending && !a.paddlePending && a.subscriptionView && a.revision &&
    a.period.end && a.nextAt === a.period.end && !a.nextPlan && !a.upgradePending && !a.planChangePending;
  if (cancelled) {
    status.textContent = t("Đã tắt tự động gia hạn. Bạn sẽ không bị tính phí cho kỳ tiếp theo.",
      "Auto-renewal is off. You won’t be charged again for this plan.");
  } else if (a.cancellationPending && !(retry && canCancel)) {
    status.textContent = t("Đang chờ Dodo xác nhận huỷ gói.", "Waiting for Dodo to confirm cancellation.");
    checkStatus(!!a.subscriptionView);
  } else if (a.upgradePending || (a.planChangePending && !a.nextPlan)) {
    status.textContent = t("Đang chờ Dodo xác nhận đổi gói.", "Waiting for Dodo to confirm your plan change.");
    checkStatus(false);
  } else if (a.nextPlan && p && a.renew) {
    const name = p.name.replace(/^StartupBot /, "");
    status.textContent = t("Để huỷ gói, vào Đổi gói và chọn “Giữ gói " + name + "” trước.",
      "To cancel, open Change plan and select “Keep " + name + "” first.");
  } else if (canCancel) {
    if (retry) {
      status.textContent = t("Dodo chưa xác nhận huỷ gói. Bạn có thể gửi lại yêu cầu.",
        "Dodo has not confirmed cancellation. You can retry your request.");
      checkStatus(true);
    } else node(message, "h2", cancel);
    const until = date(a.period.end, true);
    const request = { action: "cancel", subscriptionView: a.subscriptionView, revision: a.revision, plan: p.id, amount: p.amount };
    const open = button(footer, retry ? t("Thử huỷ lại", "Retry cancellation") : cancel, () => {
      if (checking || open.disabled || !open.isConnected) return;
      review(t("Huỷ gói?", "Cancel plan?"), box => {
        node(box, "strong", p.name);
        node(box, "p", t("Tài khoản", "Account"));
        node(box, "bdi", a.email);
        node(box, "p", t("Bạn vẫn dùng được gói đến ", "You’ll keep access until ") + until + ". " +
          t("Gói sẽ không tự gia hạn và bạn sẽ không bị tính phí cho kỳ tiếp theo.",
            "Your plan won’t renew and you won’t be charged for the next period."));
      }, async () => {
        if (open.disabled || !open.isConnected) return;
        open.disabled = true;
        footer.replaceChildren(message);
        notify("");
        status.textContent = t("Đang yêu cầu huỷ gói…", "Requesting cancellation…");
        try {
          await checkout("manage", request);
          if (active()) await refresh();
        } catch (error) {
          if (current()) notify(error.message);
        }
        if (title.isConnected) {
          message.replaceChildren(status);
          status.textContent = t("Cập nhật để kiểm tra trạng thái gói.", "Refresh to check your plan status.");
          checkStatus(false);
        }
      });
    });
    open.classList.add("billing-cancel");
    open.setAttribute("aria-haspopup", "dialog");
  } else if (a.renew && a.state === "active") {
    status.textContent = t("Kiểm tra trạng thái trước khi huỷ gói.", "Check your plan status before cancellation.");
    checkStatus(false);
  } else footer.remove();
}
