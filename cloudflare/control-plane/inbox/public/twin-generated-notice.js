import { groupMissionLabels } from "./group-mission.js";

export function prepareInboxPost(previous, { room, kind, body, generatedNotice }) {
  if (!body) return null;
  if (kind === "text") body = body.replace(/^@(?:ai)?twin\.(?=[a-z][a-z0-9_-]{2,29} )/i, "@AITwin.");
  if (previous?.room === room && previous.kind === kind && previous.body === body) {
    return { ...previous, generatedNotice: previous.generatedNotice === generatedNotice ? generatedNotice : undefined };
  }
  return { room, kind, body, generatedNotice, nonce: crypto.randomUUID() };
}

const groupMention = /^@(?:ai twin|twin) /i;
const addressedMention = /^@(?:ai)?twin\.([a-z][a-z0-9_-]{2,29}) /i;
const targetHandle = (text) => addressedMention.exec(text.trimStart())?.[1]?.toLowerCase();
export const invokesGroupTwin = (text) => groupMention.test(text.trim()) || addressedMention.test(text.trim());
export function isPartialGroupTwinMention(text) {
  const word = text.trim().toLowerCase();
  return /^@(?:ai)?twin\.[a-z0-9_-]{0,30}$/.test(word) || (word.startsWith("@") && ["@twin", "@ai twin", "@aitwin"].some(name => name.startsWith(word)));
}

export function generatedComposerNotice({ api, me, room, el, t }) {
  const box = el("generated-notice"), draft = el("draft");
  const ask = el("group-twin-ask"), askButton = el("ask-group-twin");
  const consent = el("generated-personal-consent"), label = el("generated-personal-label");
  consent?.addEventListener("change", () => { writing = consent.checked ? notice?.id : null; });
  let notice, roomId, owner, writing, requestedHandle, version = 0;
  function emptyDraft() { writing = undefined; if (consent) consent.checked = false; }
  function hide() {
    notice = undefined;
    if (label) label.hidden = true;
    if (consent) consent.checked = false;
    if (ask) ask.hidden = true;
    box.hidden = true;
    box.textContent = "";
    if (draft.value) writing = null;
  }
  function reset() {
    version++;
    roomId = owner = requestedHandle = undefined;
    hide();
    emptyDraft();
  }
  function needsConfirmation(body) {
    return notice?.delegatedGroup === true && roomId === room() && owner === me()?.id && invokesGroupTwin(body) &&
      (!targetHandle(body) || notice.handle === targetHandle(body));
  }
  function forDraft() {
    if (notice?.delegatedGroup && !needsConfirmation(draft.value)) return undefined;
    return (!notice?.personalized || consent?.checked) && writing && notice?.id === writing && !box.hidden && roomId === room() && owner === me()?.id ? writing : undefined;
  }
  draft.addEventListener("input", () => {
    if (askButton && targetHandle(draft.value) !== requestedHandle) { void refresh(); return; }
    if (!draft.value) emptyDraft();
    else if (writing === undefined) writing = !box.hidden && notice ? notice.id : null;
  });
  askButton?.addEventListener("click", () => {
    if (!notice?.delegatedGroup || roomId !== room() || owner !== me()?.id || draft.readOnly) return;
    const existing = draft.value.trimStart();
    if (!(groupMention.test(existing) || addressedMention.test(existing))) {
      const remainder = isPartialGroupTwinMention(existing) ? "" : existing;
      const value = "@Twin " + remainder;
      if (draft.maxLength > 0 && value.length > draft.maxLength) return;
      draft.value = value;
    }
    writing = notice.id;
    draft.focus();
    draft.setSelectionRange(draft.value.length, draft.value.length);
    draft.dispatchEvent(new Event("input", { bubbles: true }));
  });
  async function refresh() {
    const seq = ++version, nextRoom = room(), nextOwner = me()?.id, handle = askButton ? targetHandle(draft.value) : undefined;
    if (!nextRoom || !nextOwner || !me()?.generatedAnswer) { reset(); return; }
    if (roomId !== nextRoom || owner !== nextOwner || requestedHandle !== handle) hide();
    roomId = nextRoom; owner = nextOwner; requestedHandle = handle;
    const live = () => version === seq && room() === nextRoom && me()?.id === nextOwner;
    try {
      const result = await api("twin-generated?notice=" + encodeURIComponent(nextRoom) + (consent ? "&personalized=1" : "") + (askButton ? "&delegatedGroup=1&mandate=1" : "") + (handle ? "&handle=" + encodeURIComponent(handle) : ""));
      if (!live()) return;
      const next = result.notice;
      if ((handle && next?.handle !== handle) || !next?.id || !next.provider?.name || !next.provider.model || !next.provider.destination) { hide(); return; }
      const labels = groupMissionLabels(next.mandate, t);
      if (next.mandate && (!labels || !next.delegatedGroup)) { hide(); return; }
      if (draft.value && next.id !== notice?.id) writing = null;
      if (consent && notice?.id !== next.id) consent.checked = false;
      if (label) label.hidden = !next.personalized;
      if (ask) ask.hidden = next.delegatedGroup !== true;
      if (askButton) askButton.textContent = t(handle ? "personalInbox.groupTwinAskNamed" : "personalInbox.groupTwinAsk", { handle });
      notice = next;
      const disclosure = t(next.delegatedGroup ? "personalInbox.groupTwinProviderNotice" : next.personalized ? "personalInbox.personalizedNotice" : "personalInbox.reviewedNotice", next.provider);
      const text = labels
        ? [disclosure, t("personalInbox.groupMissionNotice", { mission: next.mandate.name }), ...labels].join(" · ")
        : disclosure;
      if (box.textContent !== text) box.textContent = text;
      box.hidden = false;
    } catch { if (live()) hide(); }
  }
  return { reset, refresh, forDraft, needsConfirmation, emptyDraft };
}
