export function renderManagedTerms({ box, terms, models, t, node, accept, notify, defer = false }) {
  box.replaceChildren();
  box.hidden = !terms;
  if (!terms) return;
  const language = t("vi", "en");
  const site = "https://startupbot.ai/" + language;
  const links = node(box, "p", "");
  for (const [title, href] of [
    [t("Điều khoản AI", "AI terms"), site + "/terms/#managed-ai"],
    [t("Quyền riêng tư", "Privacy"), site + "/privacy/"],
    [t("Hủy và hoàn tiền", "Cancellation and refunds"), site + "/refunds/"],
    ["OpenRouter", "https://openrouter.ai/terms"],
    [t("Điều kiện nhà cung cấp", "Provider terms"), "https://openrouter.ai/docs/guides/routing/provider-selection#terms-of-service"],
    [t("Mô hình", "Models"), "https://openrouter.ai/models"],
    ["OpenAI", "https://openai.com/policies/service-terms/"],
  ]) {
    if (links.childNodes.length) links.append(" · ");
    Object.assign(node(links, "a", title), { href, target: "_blank", rel: "noopener noreferrer" });
  }
  const routes = [...new Set(models)].filter(id =>
    typeof id === "string" && /^~?[\w-][\w.-]*\/[\w-][\w.+~-]*(?::[\w-]+)?$/.test(id));
  if (routes.length) {
    const details = node(box, "details", "");
    node(details, "summary", t("Thông tin từng mô hình", "Model details"));
    for (const id of routes) {
      const line = node(details, "p", "");
      Object.assign(node(line, "a", id), { href: "https://openrouter.ai/" + id, target: "_blank", rel: "noopener noreferrer" });
    }
  }
  node(box, "small", t("Điều khoản AI · ", "AI terms · ") + terms.revision);
  if (terms.accepted) return;
  node(box, "p", t(
    "Tác vụ AI gửi nội dung liên quan qua OpenRouter đến nhà cung cấp mô hình đã chọn. Hạn mức chỉ dùng trong StartupBot.",
    "AI tasks send relevant content through OpenRouter to the selected model provider. Allowances work only within StartupBot."
  ));
  const label = node(box, "label", "");
  const agree = node(label, "input", "");
  agree.type = "checkbox";
  agree.autocomplete = "off";
  label.append(t(
    " Tôi đồng ý với điều khoản AI của StartupBot, OpenRouter và các điều kiện áp dụng cho từng mô hình tôi sử dụng.",
    " I agree to the StartupBot AI terms, the OpenRouter terms and the applicable terms for each model I use."
  ));
  if (defer) return agree;
  const confirm = node(box, "button", t("Xác nhận", "Confirm"));
  confirm.type = "button";
  confirm.disabled = true;
  agree.onchange = () => { confirm.disabled = !agree.checked; };
  confirm.onclick = async () => {
    if (!agree.checked || confirm.disabled || !box.contains(confirm)) return;
    agree.disabled = confirm.disabled = true;
    try {
      await accept({ revision: terms.revision, language, agree: true });
    } catch (error) {
      if (box.contains(confirm)) notify(error.message);
    } finally {
      agree.disabled = false;
      confirm.disabled = !agree.checked;
    }
  };
}
