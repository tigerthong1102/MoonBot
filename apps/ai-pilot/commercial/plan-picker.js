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
      a.payos?.prepaid || a.payos?.pending || a.paddlePending || a.scheduledAction || a.cancellationPending || a.upgradePending || (a.planChangePending && !a.nextPlan)) return;
  const present = a.plans.find(row => row.id === a.period.plan);
  if (!present || !p) return;
  if (a.nextPlan) return p.id === present.id ? "keep" : undefined;
  if (!p.available || a.accepting === false || present.id === p.id || p.amount === present.amount) return;
  return p.amount > present.amount ? "upgrade" : "downgrade";
}

export function displayPlans(plans, compact = false) {
  if (compact) return [...plans].sort((a, b) => a.amount - b.amount);
  const order = ["super", "max", "ultra", "starter", "plus", "pro"];
  const rank = p => order.includes(p.id) ? order.indexOf(p.id) : order.length;
  return [...plans].sort((a, b) => rank(a) - rank(b));
}

// Keep DOM, keyboard and visual order together. Reordering retains the existing
// product-bound buttons instead of rebuilding the pending checkout.
const layouts = new WeakMap();
function gridLayout(doc) {
  if (layouts.has(doc)) return layouts.get(doc);
  const queries = ["(max-width: 850px)", "(max-width: 960px) and (pointer: coarse)"]
    .map(query => doc.defaultView?.matchMedia?.(query));
  const media = { get matches() { return queries.some(q => q?.matches); } };
  function arrange() {
    for (const grid of doc.querySelectorAll(".plan-grid, [data-plan-details]")) {
      const focus = doc.activeElement;
      const cards = [...grid.children].filter(c => c.dataset.planId).map(card => ({
        card, id: card.dataset.planId, amount: Number(card.dataset.cents),
      }));
      for (const [index, { card }] of displayPlans(cards, media.matches).entries()) {
        if (grid.children[index] !== card) grid.insertBefore(card, grid.children[index]);
      }
      if (grid.contains(focus) && focus !== doc.activeElement) focus.focus({ preventScroll: true });
    }
  }
  for (const query of queries) query?.addEventListener("change", arrange);
  layouts.set(doc, media);
  return media;
}

export function planPicker({ node, t, price, modal, api, checkout, navigate, refresh, notify, invalid }) {
  let pending = false;
  let upgradeRequest;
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
  function promotionField() {
    const field = node(modal, "div", "");
    field.className = "promo-field";
    const label = node(field, "label", t("Mã ưu đãi (không bắt buộc)", "Promo code (optional)"));
    const input = Object.assign(node(field, "input", ""), {
      name: "promo", type: "text", autocomplete: "off", autocapitalize: "characters", spellcheck: false,
    });
    label.htmlFor = input.id = "billingPromo";
    const apply = button(field, t("Áp dụng", "Apply"));
    const remove = button(field, t("Gỡ mã", "Remove code"));
    remove.className = "remove-promo";
    return { input, apply, remove };
  }
  const promoError = t("Mã ưu đãi không hợp lệ hoặc đã hết hạn. Hãy thử mã khác hoặc gỡ mã để tiếp tục.",
    "This promo code is invalid or expired. Try another code or remove it to continue.");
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
    const dismiss = button(modal, "×", () => {
      if (!pending && modal.contains(dismiss)) close();
    });
    dismiss.className = "review-close";
    dismiss.setAttribute("aria-label", t("Đóng", "Close"));
    const summary = node(modal, "div", "");
    summary.className = "review-plan";
    node(summary, "strong", p.name);
    node(summary, "span", month(p) + t(" · USD trước thuế", " · USD before tax"));
    const recipient = node(modal, "div", "");
    recipient.className = "review-recipient";
    node(recipient, "span", t("Gói sẽ được cấp cho", "This plan is for"));
    node(recipient, "bdi", a.email).className = "account-email";
    const upgrade = change === "upgrade";
    const eligible = !resume && (upgrade ? a.marketing?.upgrade : !change && a.marketing?.checkout);
    const promo = eligible === true ? promotionField() : null;
    const code = () => promo?.input.value.trim().replace(/[a-z]/g, c => c.toUpperCase()) ?? "";
    let quote, quotedCode = "", loading = false, generation = 0;
    const preview = upgrade || promo ? node(modal, "div", "") : null;
    if (preview) {
      preview.className = "upgrade-preview";
      preview.setAttribute("aria-live", "polite");
    }
    if (change && !upgrade) {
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
    } else if (!change) {
      node(modal, "p", t(
        "Kiểm tra đúng email trong ứng dụng. Nếu đã mua gói, hãy kiểm tra thuê bao hiện tại trước khi trả tiền.",
        "Match this email to your app account. If you already paid, check your existing subscription first.",
      ));
      node(modal, "p", t(
        "Gói tự gia hạn mỗi tháng đến khi hủy. " + service + " tính thuế theo địa chỉ thanh toán và hiển thị tổng tiền trước khi bạn trả.",
        "Renews monthly until canceled. " + service + " calculates tax for your billing location and shows the total before you pay.",
      ));
    }
    if (a.environment === "sandbox") node(modal, "strong", t("Chỉ dùng thông tin thanh toán thử.",
      "Use test payment details only.")).className = "review-test";
    const terms = change === "keep" ? null : a.modelTerms;
    const box = node(modal, "div", "");
    const consent = renderManagedTerms({ box, terms, models: p.models, node, t, defer: true });
    const error = node(modal, "p", "");
    error.setAttribute("role", "alert");
    if (promo) {
      preview.before(error);
      error.id = "promoFeedback";
      promo.input.setAttribute("aria-describedby", error.id);
    }
    const controls = node(modal, "div", "");
    controls.className = "review-controls";
    const back = button(controls, t("Quay lại", "Back"), close);
    const label = upgrade ? t("Thanh toán", "Pay now") : change === "keep" ? t("Xác nhận giữ gói", "Confirm current plan") :
      change ? t("Xác nhận đổi gói", "Schedule change") : t("Tiếp tục với ", "Continue to ") + service;
    const active = () => modal.open && current() && controls.isConnected;
    const ready = () => !loading && quotedCode === code() && (!upgrade || !!quote) && (!consent || consent.checked);
    function sync() {
      dismiss.disabled = pending;
      go.disabled = pending || !ready();
      if (!pending) go.textContent = upgrade && quote ? t("Thanh toán ", "Pay ") + price(quote.total) : label;
      if (promo) {
        promo.input.disabled = pending;
        promo.apply.hidden = !!quotedCode;
        promo.apply.disabled = pending || loading || !code() || quotedCode === code();
        promo.remove.hidden = !promo.input.value;
        promo.remove.disabled = pending;
      }
    }
    const go = button(controls, label, async () => {
      if (pending || go.disabled || !active() || !ready()) return;
      pending = back.disabled = go.disabled = true;
      sync();
      if (consent) consent.disabled = true;
      go.textContent = change ? t("Đang lưu…", "Saving…") : t("Đang mở…", "Opening…");
      notify("");
      error.textContent = "";
      try {
        if (consent) {
          const accepted = await api("model-terms", { revision: terms.revision, language: t("vi", "en"), agree: true });
          if (accepted.accepted !== true || accepted.revision !== terms.revision) throw new Error(invalid);
        }
        if (!active() || !ready()) return;
        if (change) {
          if (upgrade && Date.now() >= quote.expiresAt) throw Object.assign(new Error(t(
            "Đã cập nhật báo giá. Vui lòng kiểm tra trước khi trả tiền.", "Quote refreshed. Review it before paying.",
          )), { code: "upgrade_quote_changed" });
          await checkout("manage", {
            action: upgrade ? "upgrade" : change === "keep" ? "keep" : "change", plan: p.id, amount: p.amount,
            revision: a.revision, subscriptionView: a.subscriptionView,
            ...(upgrade ? { quote: quote.request, total: quote.total } : {}),
          });
          if (!current() || !controls.isConnected) return;
          close();
          await refresh();
          return;
        }
        const result = await checkout("checkout", quotedCode ? {
          ...order, promo: quotedCode, promoAmount: quote.promoAmount, allowancePercent: quote.allowancePercent,
        } : order);
        if (!current() || !controls.isConnected) return;
        navigate(checkoutDestination(result.url, a.billingProvider, a.environment, invalid));
        return;
      } catch (e) {
        if (controls.isConnected) {
          error.textContent = e.code === "promo_unavailable" ? promoError : e.message;
          back.disabled = false;
          if (consent) consent.disabled = false;
          if (upgrade || e.code === "promo_unavailable") resetQuote();
          if (upgrade && e.code === "upgrade_quote_changed" && current()) {
            go.textContent = t("Thanh toán", "Pay now");
            await loadQuote(true);
          }
        } else notify(e.message);
      } finally {
        pending = false;
        if (active() && !back.disabled) sync();
      }
    });
    if (consent) consent.onchange = sync;
    if (promo) {
      promo.input.oninput = () => {
        if (pending || !active()) return;
        resetQuote();
        error.textContent = "";
        if (code()) preview.textContent = t("Áp dụng hoặc gỡ mã để tiếp tục.", "Apply or remove the code to continue.");
        sync();
        if (upgrade && !code()) return loadQuote();
      };
      promo.remove.onclick = () => {
        if (pending || !active()) return;
        promo.input.value = "";
        promo.input.focus();
        return promo.input.oninput();
      };
      promo.apply.onclick = () => {
        if (pending || !active() || promo.apply.disabled) return;
        promo.input.value = code();
        return loadQuote();
      };
      promo.input.onkeydown = event => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          promo.apply.click();
        }
      };
    }
    modal.showModal();
    sync();
    if (upgrade) void loadQuote();
    function resetQuote() {
      generation++;
      quote = undefined;
      quotedCode = "";
      loading = false;
      preview?.replaceChildren();
    }
    async function loadQuote(reprice = false) {
      resetQuote();
      if (!reprice) error.textContent = "";
      const revision = generation, entered = code();
      const fresh = () => revision === generation && code() === entered && active();
      loading = true;
      sync();
      preview.textContent = reprice ? t("Đang cập nhật số tiền…", "Updating your total…") :
        t("Đang tính số tiền cần trả…", "Calculating your total…");
      let request;
      try {
        if (entered && !/^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(entered)) throw new Error(promoError);
        if (upgrade && upgradeRequest) await upgradeRequest.catch(() => {});
        if (!fresh()) return;
        const selection = { plan: p.id, amount: p.amount, revision: a.revision };
        if (entered) selection.promo = entered;
        if (upgrade) {
          request = upgradeRequest = api("upgrade-quote", { ...selection, subscriptionView: a.subscriptionView });
        } else request = api("promotion-quote", { ...selection, checkoutGeneration: a.checkoutGeneration });
        const q = await request;
        if (!fresh()) return;
        const discount = q?.promoAmount ?? 0;
        if (!Number.isSafeInteger(discount) || discount < 0 || !!entered !== (discount > 0) ||
            (q?.promoCode != null && q.promoCode !== entered) || (!upgrade && q?.promoCode !== entered) ||
            (q?.allowancePercent != null && (!Number.isFinite(q.allowancePercent) || q.allowancePercent < 0 ||
              q.allowancePercent > 100))) throw new Error(promoError);
        if (q?.list !== p.amount || !Number.isSafeInteger(q.amount) || q.amount <= 0 ||
            q.amount !== p.amount - (upgrade ? q.credit : 0) - discount) throw new Error(entered ? promoError : invalid);
        if (!upgrade && q.allowancePercent !== 100 &&
            q.allowancePercent !== Math.floor((q.list - discount) * 10000 / q.list) / 100) throw new Error(promoError);
        if (upgrade && (typeof q.request !== "string" || !q.request ||
            ![q.total,q.tax,q.credit,q.nextAt,q.expiresAt,q.elapsedBps,q.usageBps].every(Number.isSafeInteger) ||
            q.credit < 0 || q.credit > a.plans.find(row => row.id === a.period.plan).amount ||
            q.tax < 0 || q.total !== q.amount + q.tax || q.expiresAt <= Date.now() || q.nextAt <= q.expiresAt))
          throw new Error(invalid);
        showQuote(q, entered);
        quotedCode = entered;
        quote = q;
      } catch (e) {
        if (fresh()) {
          preview.replaceChildren();
          error.textContent = e.code === "promo_unavailable" ? promoError : e.message;
        }
      } finally {
        if (request === upgradeRequest) upgradeRequest = undefined;
        if (fresh()) {
          loading = false;
          sync();
        }
      }
    }
    function showQuote(q, entered) {
      preview.replaceChildren();
      const pct = n => (n / 100).toLocaleString(t("vi-VN", "en-US")) + "%";
      if (upgrade) node(preview, "p", t(
        "Bạn đã qua " + pct(q.elapsedBps) + " kỳ hiện tại và dùng " + pct(q.usageBps) + " hạn mức AI. Tỷ lệ cao hơn được tính là phần đã dùng.",
        pct(q.elapsedBps) + " of this month has elapsed. You used " + pct(q.usageBps) + " of your AI allowance. We count the higher percentage as used.",
      ));
      const lines = node(preview, "dl", "");
      const line = (text, value) => { node(lines, "dt", text); node(lines, "dd", value); };
      line(upgrade ? t("Giá tháng mới", "New month") : t("Giá tháng đầu", "First month"), price(q.list));
      if (upgrade) {
        const from = a.plans.find(row => row.id === a.period.plan);
        line(t("Trừ phần còn lại của ", "Unused value of ") + from.name.replace(/^StartupBot /, ""), "−" + price(q.credit));
      }
      if (entered) line(t("Ưu đãi ", "Promo ") + entered, "−" + price(q.promoAmount));
      if (q.allowancePercent != null && q.allowancePercent < 100) {
        const percent = q.allowancePercent.toLocaleString(t("vi-VN", "en-US")) + "%";
        node(preview, "p", t("Kỳ đầu tiên được dùng " + percent + " hạn mức AI của gói.",
          "For this first billing period, you get " + percent + " of the plan’s AI allowance."));
      }
      if (upgrade) {
        line(t("Trước thuế", "Subtotal"), price(q.amount));
        line(t("Thuế áp dụng", "Applicable tax"), price(q.tax));
        line(t("Trả ngay", "Due today"), price(q.total) + " USD");
        const date = new Date(q.nextAt).toLocaleDateString(t("vi-VN","en-US"), { dateStyle: "medium" });
        node(preview, "p", t(
          "Kỳ mới bắt đầu khi thanh toán thành công. Dự kiến gia hạn ngày " + date + " với giá " + month(p) + " cộng thuế cho đến khi hủy.",
          "Your new month starts on successful payment. Renews around " + date + " at " + month(p) + " plus applicable tax until canceled.",
        ));
      } else {
        line(t("Trước thuế", "Before tax"), price(q.amount) + " USD");
        node(preview, "p", t("Ưu đãi chỉ áp dụng cho tháng đầu. Từ tháng sau, gói gia hạn với giá " + month(p) + " cộng thuế.",
          "The discount applies to the first month only. Renews at " + month(p) + " plus applicable tax."));
      }
    }
    modal.scrollTop = 0;
    title.focus({ preventScroll: true });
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
    for (const p of displayPlans(choices, gridLayout(root.ownerDocument)?.matches)) {
      const card = node(root, "section", "");
      card.dataset.planId = p.id;
      card.dataset.cents = p.amount;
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
    const heading = node(root, "h1", state === "choose" ? t("Nâng cấp Startup AI Plan", "Upgrade Startup AI Plan") : t("Startup AI Plan của bạn", "Your Startup AI Plan"));
    heading.tabIndex = -1;
    const row = node(root, "div", "");
    row.className = "row";
    node(row, "bdi", a.email).className = "account-email";
    Object.assign(node(row, "a", t("Tài khoản và mức dùng", "Account and usage")), { href: "#account" });
    if (a.subscribed && a.billingProvider === "dodo")
      Object.assign(node(row, "a", t("Thanh toán", "Billing")), { href: "#billing" });
    if (state !== "choose" || returned) {
      const box = node(root, "section", "");
      const status = node(box, "p", "");
      status.setAttribute("role", "status");
      const plan = a.plans.find(p => p.id === a.period?.plan);
      if (state === "hold") status.textContent = t("Gói đang được kiểm tra. Không thanh toán lại.", "Your plan is under review. Do not pay again.");
      else if (a.upgradePending) status.textContent = t(
        "Đang xác nhận thanh toán nâng gói với Dodo. Vui lòng không thanh toán lại.",
        "Confirming your upgrade payment with Dodo. Do not pay again.",
      );
      else if (a.cancellationPending) status.textContent = t("Đang xác nhận hủy gói.", "Confirming cancellation.");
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
        box.className = "plan-status";
        status.textContent = plan.name + t(" đang hoạt động.", " is active.") +
          (returned ? t(" Bạn có thể quay lại ứng dụng.", " You can return to the app.") : "");
        if (a.renew && a.nextAt) node(box, "p", t("Gia hạn ", "Renews ") + when(a));
        else if (!a.renew) node(box, "p", t("Đã tắt gia hạn", "Auto-renewal off"));
      } else if (state === "manage") status.textContent = t("Kiểm tra thuê bao hiện tại trước khi mua gói khác.", "Check your existing subscription before buying another plan.");
      else if (returned) status.textContent = t("Chưa xác nhận được thanh toán. Hãy kiểm tra đúng tài khoản và đừng thanh toán lại.", "Payment is unconfirmed. Check the account and do not pay again.");
      else status.textContent = t("Hiện chưa nhận đơn mới.", "New orders are paused.");
      button(box, t("Cập nhật", "Refresh"), async function () {
        this.disabled = true;
        notify("");
        try { await refresh(); } catch (error) { notify(error.message); } finally { this.disabled = false; }
      });
    }
    const grid = node(root, "div", "");
    grid.className = "cards plan-grid";
    cards(grid, planChoices(a.plans), returned && state === "choose" ? { ...a, accepting: false } : a, current);
    const visible = displayPlans(a.plans, gridLayout(root.ownerDocument)?.matches).filter(plan => plan.available || plan.id === a.period?.plan);
    if (visible.length) {
      const info = node(root, "details", "");
      node(info, "summary", t("Mô hình và số yêu cầu đồng thời theo gói", "Models and simultaneous requests by plan"));
      const list = node(info, "div", "");
      list.dataset.planDetails = "";
      for (const plan of visible) {
        const row = node(list, "div", "");
        row.dataset.planId = plan.id;
        row.dataset.cents = plan.amount;
        node(row, "strong", plan.name + " · " + plan.concurrency + t(" yêu cầu cùng lúc", plan.concurrency === 1 ? " request at a time" : " simultaneous requests"));
        node(row, "p", plan.models.join(", ") || t("Chưa có mô hình khả dụng.", "No models available."));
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
    Object.assign(node(root, "a", t("Hỗ trợ thanh toán", "Get billing help")), {
      href: "mailto:support@startupbot.ai", referrerPolicy: "no-referrer",
    });
  }
  return { review, show, cards, close };
}
