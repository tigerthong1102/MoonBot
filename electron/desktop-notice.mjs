import { startupbotRelease } from "../shared/startupbot-release.mjs";

const labels = {
  en: ["View download", "Later"], vi: ["Xem bản tải", "Để sau"], ja: ["ダウンロードページへ", "後で"],
  fr: ["Voir le téléchargement", "Plus tard"], de: ["Zum Download", "Später"], es: ["Ver descarga", "Más tarde"],
  it: ["Vai al download", "Più tardi"], pt: ["Ver download", "Mais tarde"], ru: ["Перейти к загрузке", "Позже"],
  uk: ["Перейти до завантаження", "Пізніше"], ko: ["다운로드 보기", "나중에"], ar: ["عرض التنزيل", "لاحقًا"],
  zh: ["查看下载", "稍后"], "zh-Hant": ["查看下載", "稍後"], id: ["Lihat unduhan", "Nanti"],
  tr: ["İndirmeyi görüntüle", "Daha sonra"], hi: ["डाउनलोड देखें", "बाद में"], pl: ["Zobacz pobieranie", "Później"],
  fa: ["مشاهدهٔ دانلود", "بعداً"], th: ["ดูหน้าดาวน์โหลด", "ภายหลัง"],
};

export function newer(current, offered) {
  if (![current, offered].every(v => startupbotRelease(v) && !v.includes("-"))) return false;
  const before = current.split(".").map(Number);
  const after = offered.split(".").map(Number);
  const i = before.findIndex((n, j) => n !== after[j]);
  return i >= 0 && after[i] > before[i];
}

export async function notice({ target, current, enabled, request, prompt, open, locale }) {
  if (!["win32-x64", "win32-arm64", "linux-x64"].includes(target) || !enabled()) return;
  try {
    const response = await request("https://startupbot.ai/updates/desktop.json", {
      signal: AbortSignal.timeout(8000), redirect: "error", credentials: "omit",
    });
    if (!response.ok) return;
    const offered = (await response.json())[target];
    if (!newer(current, offered) || !enabled()) return;
    const lang = new Intl.Locale(locale);
    const key = lang.language === "zh" && lang.maximize().script === "Hant" ? "zh-Hant" : lang.language;
    const buttons = Object.hasOwn(labels, key) ? labels[key] : labels.en;
    const choice = await prompt({
      type: "info", title: "StartupBot", message: "StartupBot " + current + " → " + offered,
      detail: "startupbot.ai", buttons, defaultId: 1, cancelId: 1,
    });
    if (choice.response === 0) await open("https://startupbot.ai/download/");
  } catch {
    // An optional notice must never block offline startup.
  }
}
