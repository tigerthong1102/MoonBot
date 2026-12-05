// JSON quoting distinguishes literal escape sequences from controls. Display format
// characters explicitly, including bidi overrides and zero-width joiners.
export function reviewPages(fields) {
  const lines = [];
  for (const field of fields) {
    if (field === undefined) continue;
    if (typeof field !== "string") throw Error("generated_reply_unavailable");
    const text = JSON.stringify(field).replace(/[\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
      char => char.split("").map(unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0")).join(""));
    const points = Array.from(text);
    for (let i = 0; i < points.length; i += 36) lines.push(points.slice(i, i + 36).join(""));
  }
  const pages = [];
  for (let i = 0; i < lines.length; i += 8) pages.push(lines.slice(i, i + 8).join("\n"));
  return pages;
}

export async function confirmInboxPages({ fields, current, signal, show, translate, publishing = false }) {
  const pages = reviewPages(fields);
  if (!pages.length) return false;
  for (const [index, detail] of pages.entries()) {
    if (!current() || signal.aborted) return false;
    const last = index === pages.length - 1;
    const review = await show({ type: "question",
      message: translate(publishing ? "personalInbox.reviewGenerated" : "personalInbox.confirmGeneration") + " (" + (index + 1) + "/" + pages.length + ")",
      detail, signal, noLink: true, defaultId: 0, cancelId: 0,
      buttons: [translate("native.common.cancel"), translate(!last ? "inbox.action.next" : publishing ? "personalInbox.publishReviewed" : "personalInbox.allowGeneration")] });
    if (review.response !== 1) return false;
  }
  return current() && !signal.aborted;
}
