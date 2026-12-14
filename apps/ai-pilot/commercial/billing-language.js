const access = globalThis.document?.documentElement.dataset.billing;
function language() {
  if (!access) return "vi";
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
  if (!access) return;
  document.documentElement.lang = lang;
  const link = document.getElementById("language");
  const url = new URL(location.href);
  link.hidden = false;
  link.lang = t("en", "vi");
  link.textContent = t("English", "Tiếng Việt");
  url.searchParams.set("lang", link.lang);
  link.href = url.href;
  link.addEventListener("click", (event) => {
    if (!document.getElementById("member").hidden &&
        !window.confirm(t("Đổi ngôn ngữ sẽ tải lại trang. Tiếp tục và bỏ nội dung chưa lưu?",
          "Changing language reloads this page. Discard unsaved work and continue?"))) event.preventDefault();
  });
  if (lang !== "en") return;
  document.title = "StartupBot · AI plans";
  for (const element of document.querySelectorAll("[data-en]")) element.textContent = element.dataset.en;
  for (const element of document.querySelectorAll("[data-en-aria]"))
    element.setAttribute("aria-label", element.dataset.enAria);
  for (const element of document.querySelectorAll("[data-en-placeholder]"))
    element.placeholder = element.dataset.enPlaceholder;
  const email = access === "verified" ? "Enter your email." : "Enter the email address we invited.";
  document.getElementById("emailHelp").textContent =
    email + " If you are new, we will create your account when you verify the code.";
}
