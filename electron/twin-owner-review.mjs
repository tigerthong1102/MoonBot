import { reviewPages } from "./twin-inbox-review.mjs";


let active;
export function receiveTwinReview(proc, message, window, current, t, show) {
  if (message?.type !== "twin-owner-review") return false;
  const { type, id, payload, cancel } = message;
  if (cancel) {
    if (active?.proc === proc && active.id === id) active.abort();
    return true;
  }
  const reply = approved => { try { proc.postMessage({ type, id, approved }); } catch {} };
  const valid = () => window && !window.isDestroyed() && current(window);
  if (active || !valid() || typeof payload !== "string") { reply(false); return true; }
  const controller = new AbortController(), { signal } = controller;
  const abort = () => controller.abort();
  active = { proc, id, abort };
  proc.once("exit", abort);
  const contents = window.webContents;
  contents.once("did-start-navigation", abort);
  const timer = setTimeout(abort, 120000);
  void (async () => {
    const showPage = show ?? (await import("./twin-inbox-review-window.mjs")).showInboxReview;
    const fields = [], labels = [];
    function add(label, value) {
      if (value && typeof value === "object" && Object.keys(value).length) {
        for (const [key, item] of Object.entries(value)) add(label ? label + "." + key : key, item);
      } else {
        if (!/^[a-zA-Z0-9_.]+$/.test(label)) throw Error("Invalid field");
        labels.push(label);
        fields.push(typeof value === "string" ? value : JSON.stringify(value));
      }
    }
    add("", JSON.parse(payload));
    const pages = reviewPages(fields, labels);
    for (const [index, detail] of pages.entries()) {
      if (signal.aborted || !valid()) return false;
      const last = index === pages.length - 1;
      const result = await showPage(window, { signal, detail,
        message: t("native.twin.review") + " (" + (index + 1) + "/" + pages.length + ")",
        buttons: [t("native.common.cancel"), t(last ? "native.twin.once" : "native.twin.next")] });
      if (result.response !== 1) return false;
    }
    return pages.length > 0 && !signal.aborted && valid();
  })().then(reply, () => reply(false)).finally(() => {
    clearTimeout(timer);
    proc.removeListener("exit", abort);
    contents.removeListener("did-start-navigation", abort);
    active = undefined;
  });
  return true;
}
