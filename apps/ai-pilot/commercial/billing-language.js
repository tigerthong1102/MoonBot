const access = globalThis.document?.documentElement.dataset.billing;
function language() {
  if (!access && !globalThis.document?.body?.dataset?.merchant) return "vi";
  const choice = new URLSearchParams(location.search).get("lang");
  let saved;
  try {
    saved = sessionStorage.getItem("startupbot-billing-language");
    if (choice === "vi" || choice === "en") sessionStorage.setItem("startupbot-billing-language", choice);
  } catch {
    saved = null;
  }
  for (const lang of [choice, saved]) if (lang === "vi" || lang === "en") return lang;
  return /^vi(-|$)/i.test(navigator.language) ? "vi" : "en";
}
const lang = language();
export const t = (vi, en) => lang === "en" ? en : vi;

export function billingLanguage() {
  if (!access && document.body.dataset.merchant !== "dodo") return;
  document.documentElement.lang = lang;
  const link = document.getElementById("language");
  const url = new URL(location.href);
  link.hidden = false;
  link.lang = t("en", "vi");
  link.textContent = t("English", "Tiếng Việt");
  const syncTab = () => {
    url.search = location.search;
    url.searchParams.set("lang", link.lang);
    url.hash = location.hash;
    link.href = url.href;
  };
  syncTab();
  let edited = false;
  if (document.body.dataset.merchant === "dodo") {
    window.addEventListener("hashchange", syncTab);
    document.getElementById("member").addEventListener("input", () => { edited = true; });
  }
  link.addEventListener("click", (event) => {
    syncTab();
    if (!document.getElementById("member").hidden && (document.body.dataset.merchant !== "dodo" || edited) &&
        !window.confirm(t("Đổi ngôn ngữ sẽ tải lại trang. Tiếp tục và bỏ nội dung chưa lưu?",
          "Changing language reloads this page. Discard unsaved work and continue?"))) event.preventDefault();
  });
  if (lang !== "en") return;
  document.title = "StartupBot · Startup AI Plan";
  for (const element of document.querySelectorAll("[data-en]")) element.textContent = element.dataset.en;
  for (const element of document.querySelectorAll("[data-en-aria]"))
    element.setAttribute("aria-label", element.dataset.enAria);
  for (const element of document.querySelectorAll("[data-en-placeholder]"))
    element.placeholder = element.dataset.enPlaceholder;
  if (!access) {
    document.querySelector("header small").textContent = "AI · Test billing";
    document.querySelector("#preview > p:last-child").textContent += " Test payment methods only.";
  }
  const email = access === "verified" ? "Enter your email." : "Enter the email address we invited.";
  document.getElementById("emailHelp").textContent =
    email + " Continue to verify your StartupBot account.";
}
