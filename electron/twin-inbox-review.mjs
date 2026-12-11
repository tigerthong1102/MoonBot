// JSON quoting distinguishes literal escape sequences from controls. Display format
// characters explicitly, including bidi overrides and zero-width joiners.
export function reviewPages(fields, labels = []) {
  const lines = [];
  for (const [index, field] of fields.entries()) {
    if (field === undefined) continue;
    if (typeof field !== "string") throw Error("generated_reply_unavailable");
    const text = JSON.stringify(field).replace(/[\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
      char => char.split("").map(unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0")).join(""));
    const points = Array.from(labels[index] ? labels[index] + " · " + text : text);
    for (let i = 0; i < points.length; i += 36) lines.push(points.slice(i, i + 36).join(""));
  }
  const pages = [];
  for (let i = 0; i < lines.length; i += 8) pages.push(lines.slice(i, i + 8).join("\n"));
  return pages;
}

export async function confirmInboxPages({ fields, current, signal, show, translate, purpose = "generate" }) {
  const room = translate("server.teammates.room");
  const question = translate("studio.question");
  const publishing = purpose === "publish", releasing = purpose === "release";
  const heading = purpose === "mandate" ? "native.twin.delegateGroupMentions" : releasing ? "personalInbox.personalizedScope" : publishing ? "personalInbox.reviewGenerated" : "personalInbox.confirmGeneration";
  const approve = purpose === "mandate" ? "personalInbox.generatedOffer" : releasing ? "personalInbox.shareLesson" : publishing ? "personalInbox.publishReviewed" : "personalInbox.allowGeneration";
  const labels = purpose === "mandate" ? [] : publishing ? [room, room + " ID", question, translate("automations.fix.answer")] : releasing ?
    [translate("commandAllowlist.provider"), translate("model.simple.model"), "URL", room, room + " ID", translate("activity.to") + " ID", question, translate("automations.fix.answer"), "Format"] :
    [translate("commandAllowlist.provider"), translate("model.simple.model"), "URL", room, room + " ID", question];
  const pages = reviewPages(fields, labels);
  if (!pages.length) return false;
  for (const [index, detail] of pages.entries()) {
    if (!current() || signal.aborted) return false;
    const last = index === pages.length - 1;
    const review = await show({ type: "question",
      message: translate(heading) + " (" + (index + 1) + "/" + pages.length + ")",
      detail, signal, noLink: true, defaultId: 0, cancelId: 0,
      buttons: [translate("native.common.cancel"), translate(last ? approve : "inbox.action.next")] });
    if (review.response !== 1) return false;
  }
  return current() && !signal.aborted;
}
