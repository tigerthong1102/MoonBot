import { renderManagedTerms } from "./managed-terms-ui.js";
import { checkoutProviderName, checkoutDestination } from "./dodo-checkout-ui.js";

export function planChoices(plans) {
  const baseline = plans.find(p => p.id === "starter")?.allowance;
  return plans.map(({ id, name, amount, currency, interval, available, models, allowance, concurrency }) => ({
    id, name, amount, currency, interval, available, concurrency, modelCount: models.length,
    relative: baseline > 0 ? Math.round(allowance * 100 / baseline) / 100 : null,
  }));
}

export function purchaseState(a) {
  if (a.paddlePending || a.payos?.pending) return "pending";
  if (a.period?.frozen) return "hold";
  if ((a.subscribed && !a.restart) || a.period || a.payos?.prepaid) return "manage";
  if (a.admin || a.accepting === false || !a.plans.some(p => p.available)) return "closed";
  return "choose";
}

export function changeOption(a, p) {
  if (!a || a.billingProvider !== "dodo" || a.admin || a.state !== "active" || !a.subscribed ||
      !a.period || a.period.frozen || !a.renew || !a.nextAt || !a.subscriptionView ||
      a.payos?.prepaid || a.payos?.pending || a.paddlePending || a.scheduledAction || (a.planChangePending && !a.nextPlan)) return;
  const present = a.plans.find(row => row.id === a.period.plan);
  if (!present || !p) return;
  if (a.nextPlan) return p.id === present.id ? "keep" : undefined;
  if (!p.available || a.accepting === false || present.id === p.id || p.amount === present.amount) return;
  return p.amount > present.amount ? "upgrade" : "downgrade";
}

// Presentation order is independent of pricing order and historical contract revisions.
export function displayPlans(plans) {
  const order = ["super", "max", "ultra", "starter", "plus", "pro"];
  const rank = p => order.includes(p.id) ? order.indexOf(p.id) : order.length;
  return [...plans].sort((a, b) => rank(a) - rank(b));
}

function helpLink(root, href, label, node) {
  return Object.assign(node(root, "a", label), { href, target: "_blank", rel: "noopener noreferrer" });
}

export function planPicker({ node, t, price, modal, api, checkout, navigate, refresh, notify, invalid }) {
  let pending = false;
  const when = a => new Date(a.nextAt).toLocaleString(t("vi-VN", "en-US"), {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
  const actionText = (kind, name) => {
    if (kind === "keep") return t("Giữ gói ", "Keep ") + name;
    if (kind === "upgrade") return t("Nâng lên ", "Upgrade to ") + name;
    return t("Hạ xuống ", "Downgrade to ") + name;
  };
  const month = p => price(p.amount) + t(" / tháng", " / month");
  const button = (root, title, run) => Object.assign(node(root, "button", title), { type: "button", onclick: run });
  const close = () => {
    if (modal.open) modal.close();
    modal.replaceChildren();
  };
  modal.oncancel = event => { if (pending) event.preventDefault(); };
  function review(a, p, current, resume = false) {
    if (pending || modal.open || !current() || a.billingProvider !== "dodo") return;
    const service = checkoutProviderName(a.billingProvider, a.environment);
    const status = purchaseState(a);
    const change = changeOption(a, p);
    if (!change && (!p?.available || a.accepting === false ||
        (resume ? status !== "pending" || !a.paddlePending?.canResume || a.paddlePending.plan !== p.id : status !== "choose"))) return;
    const order = { plan: p.id, revision: a.revision, checkoutGeneration: a.checkoutGeneration };
    if (resume && a.checkoutView) order.checkoutView = a.checkoutView;
    modal.replaceChildren();
    const title = node(modal, "h2", change ? actionText(change, p.name.replace(/^StartupBot /, "")) :
      t("Kiểm tra gói đăng ký", "Review subscription"));
    title.id = "reviewHeading";
    title.tabIndex = -1;
    node(modal, "p", p.name).className = "review-plan";
    node(modal, "strong", month(p) + t(" · USD trước thuế", " · USD before tax"));
    node(modal, "p", t("Gói sẽ được cấp cho", "This plan is for"));
    node(modal, "bdi", a.email).className = "account-email";
    if (change) {
      const present = a.plans.find(row => row.id === a.period.plan);
      node(modal, "p", change === "keep" ? t(
        "Hủy lịch đổi gói. Bạn tiếp tục dùng gói hiện tại và gia hạn vào ", "Cancel the scheduled switch and renew your current plan on ",
      ) + when(a) + "." : t(
        "Bạn giữ gói " + present.name + " đến " + when(a) + ". Gói mới có hiệu lực khi thanh toán gia hạn thành công.",
        "Keep " + present.name + " until " + when(a) + ". The new plan starts after a successful renewal payment.",
      ));
      node(modal, "p", t(
        "Hôm nay không thu tiền. Mỗi tháng tự gia hạn theo giá trên cộng thuế áp dụng cho đến khi hủy.",
        "Nothing due today. Renews monthly at this price plus applicable tax until canceled.",
      ));
      if (change !== "keep") node(modal, "p", t(
        "Nếu thanh toán gói mới thất bại, Dodo có thể tiếp tục gia hạn gói cũ.",
        "If payment for the new plan fails, Dodo can renew the current plan instead.",
      ));
    } else {
      node(modal, "p", t(
        "Kiểm tra đúng email trong ứng dụng. Nếu đã mua gói, hãy kiểm tra thuê bao hiện tại trước khi trả tiền.",
        "Match this email to your app account. If you already paid, check your existing subscription first.",
      ));
      node(modal, "p", t(
        "Gói tự gia hạn mỗi tháng đến khi hủy. " + service + " tính thuế theo địa chỉ thanh toán và hiển thị tổng tiền trước khi bạn trả.",
        "Renews monthly until canceled. " + service + " calculates tax for your billing location and shows the total before you pay.",
      ));
    }
    if (a.environment === "sandbox") node(modal, "strong", t("Chỉ dùng thông tin thanh toán thử.", "Use test payment details only."));
    const terms = change === "keep" ? null : a.modelTerms;
    const box = node(modal, "div", "");
    const consent = renderManagedTerms({ box, terms, models: p.models, node, t, defer: true });
    if (!terms) helpLink(modal, "https://startupbot.ai/" + t("vi", "en") + "/refunds/", t("Hủy và hoàn tiền", "Cancellation and refunds"), node);
    const error = node(modal, "p", "");
    error.setAttribute("role", "alert");
    const controls = node(modal, "div", "");
    controls.className = "review-controls";
    const back = button(controls, t("Quay lại", "Back"), close);
    const label = change === "keep" ? t("Xác nhận giữ gói", "Confirm current plan") :
      change ? t("Xác nhận đổi gói", "Schedule change") : t("Tiếp tục với ", "Continue to ") + service;
    const go = button(controls, label, async () => {
      if (pending || !modal.open || !current() || !controls.isConnected || (consent && !consent.checked)) return;
      pending = back.disabled = go.disabled = true;
      if (consent) consent.disabled = true;
      go.textContent = change ? t("Đang lưu…", "Saving…") : t("Đang mở…", "Opening…");
      notify("");
      error.textContent = "";
      try {
        if (consent) {
          const accepted = await api("model-terms", { revision: terms.revision, language: t("vi", "en"), agree: true });
          if (accepted.accepted !== true || accepted.revision !== terms.revision) throw new Error(invalid);
        }
        if (!current() || !controls.isConnected) return;
        if (change) {
          await checkout("manage", {
            action: change === "keep" ? "keep" : "change", plan: p.id, amount: p.amount,
            revision: a.revision, subscriptionView: a.subscriptionView,
          });
          if (!current() || !controls.isConnected) return;
          close();
          await refresh();
          return;
        }
        const result = await checkout("checkout", order);
        if (!current() || !controls.isConnected) return;
        navigate(checkoutDestination(result.url, a.billingProvider, a.environment, invalid));
        return;
      } catch (e) {
        if (controls.isConnected) {
          error.textContent = e.message;
          back.disabled = false;
          go.textContent = label;
          if (consent) consent.disabled = false;
          go.disabled = !!consent && !consent.checked;
        } else notify(e.message);
      } finally {
        pending = false;
      }
    });
    if (consent) {
      go.disabled = true;
      consent.onchange = () => { go.disabled = !consent.checked || pending; };
    }
    modal.showModal();
    modal.scrollTop = 0;
    title.focus();
  }

  function feature(list, label, path) {
    const item = node(list, "li", "");
    const svg = item.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("viewBox", "0 0 24 24");
    const line = svg.ownerDocument.createElementNS(svg.namespaceURI, "path");
    line.setAttribute("d", path);
    svg.append(line);
    item.append(svg);
    node(item, "span", label);
  }

  function cards(root, choices, a, current) {
    root.replaceChildren();
    const state = a ? purchaseState(a) : "guest";
    for (const p of displayPlans(choices)) {
      const card = node(root, "section", "");
      const selected = a?.period?.plan === p.id;
      const name = p.name.replace(/^StartupBot /, "");
      const heading = node(card, "h3", name);
      const cost = node(card, "div", "");
      cost.className = "plan-price";
      node(cost, "sup", "$");
      node(cost, "strong", price(p.amount).slice(1));
      node(cost, "small", t("USD / tháng", "USD / month"));
      const capacity = p.relative === 1 ? t("Hạn mức AI cơ bản", "Base AI allowance")
        : p.relative > 0 ? t("Hạn mức AI gấp ", "") + p.relative + t(" lần Starter", "× the Starter AI allowance")
        : t("Hạn mức theo gói", "Plan allowance");
      node(card, "p", capacity);
      const change = changeOption(a, p);
      if (selected) {
        card.className = "current-plan";
        node(heading, "small", t("Hiện tại", "Current"));
      }
      if (change) {
        const full = a.plans.find(row => row.id === p.id);
        const choose = button(card, actionText(change, name), () => review(a, full, current));
        choose.className = change;
        choose.setAttribute("aria-haspopup", "dialog");
      } else if (selected) {
        node(card, "span", state === "hold" ? t("Đang kiểm tra", "Under review") : t("Gói hiện tại", "Your current plan")).className = "plan-label";
      } else if (state === "choose" && p.available) {
        const fullPlan = a.plans.find(row => row.id === p.id);
        const pick = button(card, t("Chọn ", "Choose ") + name, () => review(a, fullPlan, current));
        pick.setAttribute("aria-haspopup", "dialog");
      } else if (state === "guest" && p.available) {
        button(card, t("Đăng nhập để chọn", "Sign in to choose"), () => {
          const form = root.ownerDocument.getElementById("sign");
          const target = form.elements.otp.required ? form.elements.otp :
            form.elements.email.readOnly ? form.querySelector("#approvalLink") : form.elements.email;
          target.focus();
        });
      } else if (!a?.planChangePending && a?.nextPlan === p.id) {
        node(card, "span", t("Gói kỳ tới", "Scheduled")).className = "plan-label";
      } else if (!p.available) node(card, "span", t("Chưa nhận đơn", "Unavailable")).className = "plan-label";
      const features = node(card, "ul", "");
      if (p.modelCount) feature(features,
        p.modelCount + t(" mô hình AI", p.modelCount === 1 ? " AI model" : " AI models"),
        "M12 2 15 9 22 12 15 15 12 22 9 15 2 12 9 9Z");
      if (p.concurrency) feature(features,
        p.concurrency === 1 ? t("Mỗi lần một yêu cầu", "One request at a time") :
          t("Tối đa ", "Up to ") + p.concurrency + t(" yêu cầu cùng lúc", " simultaneous requests"),
        "M3 6h18M3 12h12M3 18h16");
      feature(features, t("Đặt lại mỗi 7 ngày", "Resets every 7 days"), "M3 12a9 9 0 1 0 3-7L3 8m0-5v5h5m4-1v5l3 2");
    }
  }
  function show(root, a, current, returned) {
    root.replaceChildren();
    const state = purchaseState(a);
    const heading = node(root, "h1", state === "choose" ? t("Nâng cấp gói AI", "Upgrade your plan") : t("Gói AI của bạn", "Your AI plan"));
    heading.tabIndex = -1;
    const row = node(root, "div", "");
    row.className = "row";
    node(row, "bdi", a.email).className = "account-email";
    Object.assign(node(row, "a", t("Tài khoản và mức dùng", "Account and usage")), { href: "#account" });
    if (state !== "choose" || returned) {
      const box = node(root, "section", "");
      const status = node(box, "p", "");
      status.setAttribute("role", "status");
      const plan = a.plans.find(p => p.id === a.period?.plan);
      if (state === "hold") status.textContent = t("Gói đang được kiểm tra. Không thanh toán lại.", "Your plan is under review. Do not pay again.");
      else if (state === "manage" && a.planChangePending) status.textContent = a.nextPlan ? t(
        "Chưa xác nhận hủy lịch đổi gói. Hãy thử lại nút Giữ gói trước ngày gia hạn.",
        "Cancellation of your plan change is unconfirmed. Try Keep again before renewal.",
      ) : t(
        "Đang xác nhận thay đổi với Dodo. Hãy cập nhật trạng thái.",
        "Confirming the change with Dodo. Refresh to check its status.",
      );
      else if (state === "manage" && a.state === "active" && plan && a.nextPlan) {
        const next = a.plans.find(p => p.id === a.nextPlan);
        status.textContent = next && a.nextAt ? t(
          "Đã hẹn chuyển sang " + next.name + " vào " + when(a) + ".",
          "Scheduled to switch to " + next.name + " on " + when(a) + ".",
        ) : t("Đang kiểm tra lịch đổi gói.", "Checking your scheduled change.");
      } else if (state === "manage" && a.state === "active" && plan) {
        status.textContent = plan.name + t(" đang hoạt động. Bạn có thể quay lại ứng dụng.", " is active. You can return to the app.");
        if (a.renew && a.nextAt) node(box, "p", t("Gia hạn ", "Renews ") + when(a));
        else if (!a.renew) node(box, "p", t("Đã tắt gia hạn", "Auto-renewal off"));
      } else if (state === "manage") status.textContent = t("Kiểm tra thuê bao hiện tại trước khi mua gói khác.", "Check your existing subscription before buying another plan.");
      else if (returned) status.textContent = t("Chưa xác nhận được thanh toán. Hãy kiểm tra đúng tài khoản và đừng thanh toán lại.", "Payment is unconfirmed. Check the account and do not pay again.");
      else status.textContent = t("Hiện chưa nhận đơn mới.", "New orders are paused.");
      if (a.subscribed && a.environment === "live")
        helpLink(box, "https://customer.dodopayments.com/", t("Quản lý thuê bao trên Dodo", "Manage subscription on Dodo"), node);
      button(box, t("Cập nhật", "Refresh"), async function () {
        this.disabled = true;
        notify("");
        try { await refresh(); } catch (error) { notify(error.message); } finally { this.disabled = false; }
      });
    }
    const grid = node(root, "div", "");
    grid.className = "cards plan-grid";
    cards(grid, planChoices(a.plans), returned && state === "choose" ? { ...a, accepting: false } : a, current);
    const visible = displayPlans(a.plans).filter(plan => plan.available || plan.id === a.period?.plan);
    if (visible.length) {
      const info = node(root, "details", "");
      node(info, "summary", t("Mô hình và số yêu cầu đồng thời theo gói", "Models and simultaneous requests by plan"));
      for (const plan of visible) {
        node(info, "strong", plan.name + " · " + plan.concurrency + t(" yêu cầu cùng lúc", plan.concurrency === 1 ? " request at a time" : " simultaneous requests"));
        node(info, "p", plan.models.join(", ") || t("Chưa có mô hình khả dụng.", "No models available."));
      }
    }
    node(root, "p", t(
      "Giá USD trước thuế. Gói tự gia hạn hằng tháng đến khi hủy. Hạn mức đặt lại mỗi 7 ngày, đợt cuối tính theo thời gian còn lại và không cộng dồn.",
      "USD before tax. Renews monthly until canceled. Limits reset every 7 days. The final interval is prorated. Unused allowance does not roll over.",
    ));
    node(root, "p", t(
      "Mức dùng tùy mô hình và tác vụ. Gói chỉ áp dụng trong StartupBot, không bao gồm máy chủ đám mây.",
      "Usage depends on the model and task. Plans apply only in StartupBot and exclude cloud hosting.",
    ));
    helpLink(root, "https://startupbot.ai/" + t("vi", "en") + "/refunds/",
      t("Hủy gói và hoàn tiền", "Cancellation and refunds"), node);
  }
  return { review, show, cards, close };
}
