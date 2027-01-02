import { matchingRooms, searchScopes } from "./inbox-suggestions.js";
import { privacyControls } from "./inbox-privacy.js";
import { invitationLanguages } from "./inbox-messages.js";
import { installTwinDirect } from "./twin-direct.js";
import { messageSearch, contactTarget } from "./inbox-search.js";
import { roomMenu } from "./inbox-room-menu.js";
import { botAddress, canUseSkill, workSharing, workRequest, skillTitle } from "./inbox-share.js";
import { localizeCodeField } from "./catalog-i18n.js";
import { postPayload, transferStore } from "./inbox-transfers.js";
import { createOutbox } from "./inbox-outbox.js";
import { isMarkdown, uploadFile } from "./inbox-upload.js";
import { expressionPicker, stickerName } from "./inbox-expressions.js";
import { conversationTools, deviceCalendar, formatDay, roomAvatar, roomTime, updateRows } from "./inbox-tools.js";
import { blockedPeopleSync, inboxStatus, readInboxProfile } from "./inbox-status.js";
import { appendGroupAttribution, groupAccountTags, groupAttribution, inboxAuthorLabel } from "./inbox-identities.js";
import { renderRequest, confirmReport, dismissSafety, requestDownload } from "./inbox-safety.js";
import { generatedComposerNotice, invokesGroupTwin, prepareInboxPost } from "./twin-generated-notice.js";
import { installExactReview } from "./twin-exact.js";
import { installTwinPairing } from "./twin-pairing.js";
import { language, languageNames, setLanguage, t } from "./inbox-i18n.js";
import { groupBots } from "./group-bots.js";
import { groupTwin, groupTwinInviteSuggestion } from "./group-twin.js";
import { groupControls } from "./group-controls.js";
import { copyText } from "./inbox-copy-text.js";
import { inboxSelect, installInboxSelects } from "./inbox-select.js";
import { discardOldPreviews, fileIcon, revealFile } from "./inbox-documents.js";
import { messageActions } from "./inbox-actions.js";
import { messagePreferences } from "./inbox-preferences.js";
import { isVoiceMessage, voiceComposer } from "./inbox-voice.js";
import { registerMobileInbox } from "./mobile-inbox-voice.js";
import { messageAlerts } from "./inbox-alerts.js";
import { inboxReads } from "./inbox-reads.js";
installInboxSelects();
let questionTimer;
const drafts = new Map();
const el = (id) => document.getElementById(id);
el("desktop-back").hidden = new URLSearchParams(location.search).get("desktop") !== "1";
function showRoomList() {
  if (mobile && current && !viewingSaved && !activeBatch) {
    saveDraft();
    clearRoom();
    renderRooms();
    return;
  }
  actionsMenu.reset();
  tools.close();
  expressions.close();
  voice.discard();
  for (const audio of voicePlayers.values()) audio.pause();
  delete document.body.dataset.thread;
}
for (const back of document.querySelectorAll(".list-back")) {
  back.onclick = showRoomList;
}
const hostAuth = !el("desktop-back").hidden && new URLSearchParams(location.search).get("hostAuth") === "1";
const accountOnly = !el("desktop-back").hidden && new URLSearchParams(location.search).get("account") === "1";
const desktopBots = !el("desktop-back").hidden && new URLSearchParams(location.search).has("bots");
const device = new URLSearchParams(location.search);
const mobile = device.has("mobile");
let reads;
if (mobile) {
  document.documentElement.dataset.inboxMobile = "true";
  for (const key of ["readingSize", "readingWidth", "readingPaper"]) {
    const setting = device.get(key);
    if (setting && /^[a-z]{1,10}$/.test(setting)) document.documentElement.dataset[key] = setting;
  }
}
const skin = device.get("skin");
if (skin) document.documentElement.dataset.skin = skin;
else {
  const preferred = matchMedia("(prefers-color-scheme: dark)");
  const syncSkin = () => { document.documentElement.dataset.skin = preferred.matches ? "midnight" : "daylight"; };
  syncSkin();
  preferred.addEventListener("change", syncSkin);
}
const node = (tag, text) => {
  const element = Object.assign(document.createElement(tag), { textContent: text, dir: "auto" });
  if (tag === "button") element.classList.add("ui-button");
  return element;
};
const entry = new URLSearchParams(location.hash.slice(1));
let searchInvitation = false;
let joinToken = entry.get("join"), invitedRoom = entry.get("room"), moderators = new Set(), accountTags = new Map();
if (new URLSearchParams(location.search).get("fromMail") === "1" && /^[a-f0-9-]{36}$/.test(invitedRoom ?? "")) {
  const nativeLink = el("open-messages-app");
  nativeLink.href = "startupbot://messages/" + invitedRoom;
  nativeLink.hidden = false;
}
const alerts = messageAlerts({ el, t, name: roomName, open: id => select(id).catch(fail) });
const notices = inboxStatus(el("status"));
const status = notices.show;
let pickedLanguage = false;
let me,
  rooms = [],
  roomsLoaded = false,
  current = null,
  revision = 0,
  loginEmail = "",
  emailOperation = null,
  resendCooldown = false,
  pendingPost,
  pendingCreate,
  activeBatch,
  attachments = [];
let senderBot, availableSenders = [];
let posts = [],
  viewingSaved = false,
  openingMatch = null,
  readingOlder = false;
let botChoices = [], botInviteLoad = 0;

const generatedNotice = generatedComposerNotice({ api, me: () => me, room: () => current, el, t });
const twinInvite = groupTwinInviteSuggestion({
  draft: el("draft"), control: el("mention-invite-group-twin"), choices: el("group-twin-choices"), api, refresh, status, fail, t,
  group: () => {
    const r = rooms.find(room => room.id === current);
    if (viewingSaved || r?.encrypted || !me?.generatedAnswer || r?.state !== "active" || r.kind !== "group" ||
      r.muted || (r.announcements && !(r.isOwner || r.admin))) return undefined;
    return { id: r.id, account: me.id };
  },
});
const resetGenerated = installExactReview({api,me:()=>me,t,el,generated:true});
const resetExact = installExactReview({api,me:()=>me,t,el});
const twinDirect = installTwinDirect({me:()=>me, el, api, t, button, node, run, refresh, select, roomName});
const resetTwinPairing = installTwinPairing({ api, me: () => me, t, el });
const voicePlayers = new Map();
const sentPhotos = new Map();
function twinVoiceDraft(file) {
  return !senderBot && file && isVoiceMessage(file.name) && attachments.length === 1 && attachments[0].file === file &&
    rooms.some(r => r.id === current && r.isOwner && r.state === "active" && ["saved", "paired"].includes(r.twinState));
}
const voice = voiceComposer({
  recordButton: el("record-voice"), dictateButton: el("dictate-voice"),
  cancelButton: el("cancel-voice"), status: el("voice-status"), draft: el("draft"), desktop: !el("desktop-back").hidden,
  eligible: () => Boolean(!window.startupbotInboxCovered && current && me && !activeBatch && !el("compose").hidden && !el("conversation").hidden && el("compose").elements.kind.value === "text"),
  captionTarget: file => !senderBot && attachments.length === 1 && attachments[0].file === file,
  maxBytes: () => me?.voiceFileBytes, stage: file => stageFiles([file]), changed: updateComposer, error: reason => fail(Error(reason)), t,
});

const tools = conversationTools({ el, t, status, getLanguage: () => language,
  older:loadOlder,
  latest: async () => {
    if (readingOlder) {
      readingOlder = false;
      await refresh();
    }
  }, fail,
});
const privacy = privacyControls({el,icon,node,api,refresh,fail,
  active: (owner,id)=>me?.id===owner && current===id && !viewingSaved,
  paint(post) {
    const target=posts.find(p=>p.seq===post.seq && p.sealed===post.sealed);
    if (!target) return;
    target.privateURL=post.privateURL;
    const atBottom=el("jump-latest").hidden;
    renderPosts();
    if (atBottom) tools.bottom();
  },
});
const mediaObserver=new IntersectionObserver(entries=>{
  for (const entry of entries) if (entry.isIntersecting) {
    mediaObserver.unobserve(entry.target);
    if (entry.target.isConnected) void posts.find(p=>String(p.seq)===entry.target.dataset.media)?.loadPrivate?.();
  }
});
const actionsMenu = messageActions({ copyText, el, icon, node, button, status, account: () => me?.id, room: () => rooms.find(r => r.id === current),
  destinations: () => rooms, roomName, select,
  sendReferences(dest, items) {
    if (dest.encrypted) {
      for (const {file} of items) {
        if (!file) continue;
        if (file.size > (privacy.maxBytes() ?? me.maxFileBytes)) throw Error("too_large");
        if (me.attachmentExtensions && !me.attachmentExtensions.includes(file.name.split(".").at(-1).toLowerCase()))
          throw Error("attachment_blocked");
      }
      items = transfers.stage(dest, privacy.stage(dest, items));
    }
    outbox.enqueue(dest.id, dest.afterSeq, items);
  },
  async useSkill(room, seq) {
    const owner = me?.id;
    if (!owner || current !== room) return;
    await api("saved", {seq, action:"use", room});
    if (me?.id === owner && current === room)
      status([t("common.saved"), t("skills.library.title"), t("rail.localPersonal")].join(" · "));
  },
  async deleteSelection(id, seqs, everyone) {
    await api("rooms/"+id+"/moderate", {action:"deleteSelection", seqs, everyone});
    if (current === id) { readingOlder = false; await refresh(); }
  },
});
const roomActions = roomMenu({el,node,button,icon,api,refresh, decrypt:page=>privacy.decrypt(page),senders:()=>availableSenders,
  showActions: (row, x, y) => actionsMenu.showForRow(row, x, y),
  canShare: () => !privacy.locked() && !el("compose").hidden && !el("attach").disabled &&
    rooms.some(room => room.id === current && !room.encrypted && room.state === "active"),
  share: kind => sharing.open(kind),
  chooseSender(id) {
    selectSender(id);
    renderAttachments();
    el("draft").focus();
  }, current:()=>current,posts:()=>posts,older:loadOlder,copyText,status,fail,
  async leave(id) {
    if (id !== current) return;
    await api("rooms/"+id+"/leave",{});
    if (id === current) clearRoom();
    await refresh();
  },
});
const sharing = workSharing({ el, api, node, icon, errorText, desktop:desktopBots,
  loadShareContent: () => import("./inbox-share-content.js"),
  context: () => ({ me, room: rooms.find(room => room.id === current) }),
  enqueue(room, item) {
    if (room.encrypted || privacy.locked()) throw Error("encrypted_room");
    readingOlder = false;
    outbox.enqueue(room.id, room.afterSeq, transfers.stage(room, [item]));
  },
});
const preferences = messagePreferences({ el, t, icon, tools, renderRooms, roomName });
const expressions = expressionPicker({ el, t, icon, stageFiles, status, account: () => me?.id, room: () => current });
const transfers = transferStore({
  account: () => me?.id,
  warn: () => status(t("personalInbox.keepOpen"), true),
});
const outbox = createOutbox({
  visible: room => room === current && !viewingSaved,
  deliver: (room, item, signal) => item.secure ? transfers.send(item,signal,()=>privacy.send(room,item,signal))
    : rooms.some(r=>r.id===room && r.encrypted) ? Promise.reject(Error("encrypted_room")) : transfers.send(item, signal, () => item.reference
    ? api("rooms/" + room + "/shares", {nonce:item.nonce, ...item.reference}, signal)
    : item.file
    ? uploadFile(room, item, me, signal, signedOut)
    : api("rooms/" + room + "/posts", postPayload(item), signal)),
  changed(room, scroll) {
    if (room === current) renderOutbox(scroll);
    updateRoomSnippet(room);
  },
  refresh(room) {
    if (room !== current || viewingSaved) return;
    syncPending = true;
    syncOutbox();
  },
  release(item) {
    releaseAttachment(item);
    void transfers.remove(item);
  },
});

function errorText(error) {
  const errors = {
    devices_changed: "Devices changed. Check the security code before sending again.",
    cannot_encrypt: "Remove cloud bots and finish pending uploads before turning on encryption.",
    encrypted_room: "This chat requires end-to-end encryption.",
    voice_unavailable: t("personalInbox.microphoneUnavailable"),
    voice_failed: t("personalInbox.recordingFailed"),
    dictation_unavailable: t("composer.dictation.unavailable"),
    dictation_failed: t("composer.dictation.failed"),
    upload_unavailable: t("personalInbox.uploadUnavailable"),
    intro_restricted: t("personalInbox.introLimit"),
    attachment_blocked: t("personalInbox.fileBlocked"),
    invalid_filename: t("personalInbox.invalidName"),
    empty_file: t("personalInbox.emptyFile"),
    skill_file_text: t("personalInbox.skillEncoding"),
    no_matching_skill: t("skills.library.noMatches"),
    invalid_plugin: t("apps.localPanels.invalid"),
    share_too_large: t("personalInbox.maxSize", { size: "64 KB" }),
    skill_file_length: t("personalInbox.skillLength"),
    request_too_large: me ? t("personalInbox.maxSize", { size: fileSize(privacy.maxBytes() ?? me.maxFileBytes) }) : t("personalInbox.tooLarge"),
    outreach_paused: t("personalInbox.outreachPaused"),
    rate_limited: t("personalInbox.rateLimit"),
    cloud_twin_only: "@AITwin → " + t("privacy.cloud"),
    twin_seat_unavailable: t("personalInbox.groupTwinHandleUnavailable"),
    twin_handle_unavailable: t("personalInbox.groupTwinHandleUnavailable"),
    room_limit_or_conflict:
      t("personalInbox.roomLimit"),
    unavailable: t("personalInbox.unavailable"),
    contact_unavailable: t("personalInbox.contactMissing"),
    auth_failed: t("personalInbox.invalidCode"),
    contains_secret: t("personalInbox.secret"),
    unauthorized: t("personalInbox.signInRequired"),
    invalid_request: t("personalInbox.invalidInput"),
  };
  return errors[error.message] || t("personalInbox.retry");
}
function fail(error) {
  status(errorText(error), true);
}
async function api(path, data, signal, readHeader) {
  const account = me?.id;
  const sender = me && (path.startsWith("rooms") || path === "saved" || path.startsWith("saved?") || path === "twin-direct" || path === "twin-mission") ? { "x-inbox-sender": me.id } : {};
  const res = await fetch(
    "/api/" + path,
    data === undefined
      ? { signal, headers: readHeader ? { ...sender, "x-inbox-read": readHeader } : sender }
      : {
          method: "POST", signal,
          headers: { ...sender, "Content-Type": data instanceof Blob ? data.type : "application/json", "x-inbox-language": language, "x-inbox-language-source": pickedLanguage || !el("desktop-back").hidden ? "app" : "default", ...(joinToken && path.startsWith("auth/") ? {"x-inbox-invite":joinToken} : {}) },
          body: data instanceof Blob ? data : JSON.stringify(data),
        },
  );
  if (res.ok && path.includes("/secure/part?") && path.endsWith("&format=binary")) return res.arrayBuffer();
  const result = await res.json().catch(error => {
    if (res.ok) throw error;
    return {};
  });
  if (!signal?.aborted && account === me?.id && res.status === 401 && result.error === "unauthorized") signedOut();
  if (!res.ok) throw Object.assign(Error(result.error), { status: res.status });
  return result;
}
function run(action) {
  return (event) => {
    event?.preventDefault();
    Promise.resolve().then(() => action(event)).catch(fail);
  };
}
function button(text, action) {
  const b = node("button", text);
  b.type = "button";
  b.onclick = run(async () => {
    b.disabled = true;
    try {
      await action();
    } finally {
      b.disabled = false;
    }
  });
  return b;
}
function confirmClose() {
  const dialog = el("close-conversation");
  if (dialog.open) return false;
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true });
  });
}
let lastDetailAt = 0;
let lastActivity = 0;
let refreshes = 0, syncPending = false;
function backgroundReadFailed(error) {
  if (!me || document.hidden) return;
  if (error.name === "TimeoutError" || error.name === "AbortError" || error.name === "TypeError" ||
      error.status === 408 || error.status >= 500) {
    notices.reconnecting(t("browser.panel.reconnecting"));
  } else {
    notices.interrupted(error.status === 429 ? errorText(error) : t("personalInbox.unavailable"));
  }
}
function syncOutbox() {
  if (!syncPending || refreshes) return;
  syncPending = false;
  if (current && !viewingSaved && me) void refresh(true).catch(backgroundReadFailed);
}

function retainSentPhotos(room, posts) {
  const accepted = new Set(posts.filter(post => post.kind === "file" && post.author === me.email).map(post => post.clientNonce));
  for (const item of outbox.entries(room)) {
    if (item.preview && accepted.has(item.nonce) && canPreview(item.file.name) && !stickerName(item.file.name)) {
      sentPhotos.set(item.nonce, item.preview);
      item.preview = null;
    }
  }
  for (const [nonce, url] of sentPhotos) {
    if (accepted.has(nonce) && sentPhotos.size <= 8) continue;
    URL.revokeObjectURL(url);
    sentPhotos.delete(nonce);
  }
}

function releaseAttachment(item) {
  item.player?.pause();
  if (item.preview) URL.revokeObjectURL(item.preview);
}

function saveDraft() {
  voice.discard();
  const room = rooms.find(r => r.id === current);
  if (!room || el("compose").hidden || el("conversation").hidden || activeBatch) return;
  const body = el("draft").value;
  if (body || attachments.length) {
    for (const item of attachments) item.player?.pause();
    drafts.set(room.id, { body, attachments, senderBot, kind: el("compose").elements.kind.value, afterSeq: room.afterSeq });
    attachments = [];
  }
}

function restoreDraft(room) {
  const draft = drafts.get(room.id);
  if (!draft || el("compose").hidden) return;
  drafts.delete(room.id);
  el("draft").value = draft.body;
  el("compose").elements.kind.value = draft.kind;
  attachments = draft.attachments;
  senderBot = draft.senderBot;
  renderAttachments();
}

function retainRooms(next, dispose) {
  outbox.retain(next, dispose);
  for (const [id, draft] of drafts) {
    if (next.some(room => room.id === id && room.state === "active" && room.afterSeq === draft.afterSeq)) continue;
    draft.attachments.forEach(releaseAttachment);
    drafts.delete(id);
  }
}

function clearRoom() {
  accountTags.clear();
  privacy.reset();
  mediaObserver.disconnect();
  el("twin-attention").hidden=true;
  senderBot = undefined;
  availableSenders = [];
  roomActions.reset();
  sharing.close();
  actionsMenu.reset();
  clearTimeout(questionTimer);
  generatedNotice.reset();
  twinInvite.reset();
  dismissSafety();
  el("close-conversation").close("cancel");
  lastDetailAt = 0;
  syncPending = false;
  revision++;
  current = null;
  openingMatch = null;
  preferences.select(null);
  tools.close();
  expressions.close();
  voice.discard();
  for (const audio of voicePlayers.values()) audio.pause();
  voicePlayers.clear();
  for (const url of sentPhotos.values()) URL.revokeObjectURL(url);
  sentPhotos.clear();
  delete document.body.dataset.thread;
  el("invite-link-field").value = "";
  el("invite-link-field").hidden = true;
  el("room-options").open = false;
  el("invite-person").setAttribute("aria-expanded", "false");
  el("invite-actions").hidden = true;
  closeBotInvite();
  activeBatch = null;
  attachments.forEach(releaseAttachment);
  attachments = [];
  renderAttachments();
  posts = [];
  pendingPost = null;
  readingOlder = false;
  el("compose").reset();
  composeLabels();
  el("invite").reset();
  el("actions").replaceChildren();
  delete el("actions").dataset.view;
  el("empty-room").hidden = false;
  document.querySelector(".room-heading").hidden = true;
  el("conversation").hidden = true;
  delete el("outbox").dataset.view;
  for (const id of ["members", "posts", "outbox"]) el(id).replaceChildren();
}
function placeAccount(inbox) {
  const header = document.querySelector("header");
  el("profile-email").textContent = inbox ? me.email : "";
  el("profile").open = false;
  if (inbox) {
    el("return-link").append(el("desktop-back"));
    el("account-controls").append(el("language-control"), el("logout"));
  } else {
    header.prepend(el("desktop-back"));
    header.append(el("language-control"), el("logout"));
  }
  header.hidden = inbox;
}
function signedOut() {
  voice.resetAccount();
  notices.restored();
  transfers.pause();
  retainRooms([], releaseAttachment);
  placeAccount(false);
  expressions.reset();
  disconnectSignals();
  twinDirect.reset();
  resetTwinPairing();
  resetExact();
  resetGenerated();
  el("twin-generated").hidden=true;
  el("twin-exact").hidden=true;
  registerMobileInbox(null);
  alerts.identify(null);
  reads = undefined;
  me = null;
  void preferences.identify(null);
  rooms = [];
  roomsLoaded = false;
  if (searchInvitation) dismissInvitation();
  el("filter").value = "";
  searchScope();
  inboxSearch.clear();
  el("create-room").reset();
  el("new-room").open = false;
  pendingCreate = null;
  viewingSaved = false;
  clearRoom();
  renderTwinUsername();
  el("twin-username-setup").hidden = true;
  el("twin-username-form").reset();
  el("twin-username-error").hidden = true;
  for (const id of ["rooms", "saved-list", "blocked-list", "account"]) el(id).replaceChildren();
  for (const id of ["inbox", "logout", "saved"]) el(id).hidden = true;
  el("blocked").open = false;
  el("room").hidden = false;
  if (hostAuth) {
    location.assign("/desktop/sign-in");
    return;
  }
  el("signin").hidden = false;
  el("join-prompt").hidden = true;
  el("verify").hidden = true;
  el("verify").reset();
  loginEmail = "";
  el("create-room").reset();
  createLabels();
}
localizeCodeField(el("verify").elements.otp);
function updateEmailControls() {
  const address = el("send-code"), verify = el("verify");
  const busy = emailOperation !== null;
  address.elements.email.readOnly = busy;
  verify.elements.otp.readOnly = emailOperation === "verify";
  verify.querySelector("button").disabled = busy;
  const send = address.querySelector("button");
  send.disabled = busy || resendCooldown;
  send.textContent = t(resendCooldown ? "personalInbox.resendWait" : "personalInbox.sendCode");
}
el("send-code").elements.email.oninput = () => {
  if (emailOperation || !loginEmail) return;
  const matches = el("send-code").elements.email.value.trim() === loginEmail;
  const verify = el("verify");
  if (matches === !verify.hidden) return;
  verify.reset();
  verify.hidden = !matches;
  status(matches ? t("personalInbox.checkMail", { email: loginEmail }) : "");
};
el("send-code").onsubmit = run(async () => {
  if (emailOperation || resendCooldown) return;
  const field = el("send-code").elements.email, email = field.value.trim();
  const verify = el("verify"), otp = verify.elements.otp;
  const resend = !verify.hidden && loginEmail === email;
  const previousCode = resend ? otp.value : "";
  let edited = false;
  const markEdited = () => { edited = true; };
  otp.addEventListener("input", markEdited);
  emailOperation = "send";
  updateEmailControls();
  loginEmail = email;
  verify.reset();
  verify.hidden = false;
  otp.focus();
  status(t("personalInbox.sending"));
  try {
    await api("auth/email-otp/send-verification-otp", {
      email,
      type: "sign-in",
    });
    if (loginEmail !== email || verify.hidden) return;
    status(t("personalInbox.checkMail", { email }));
    resendCooldown = true;
    setTimeout(() => {
      resendCooldown = false;
      updateEmailControls();
    }, 60_000);
  } catch (error) {
    if (resend && loginEmail === email && field.value.trim() === email && !verify.hidden) {
      if (!edited && !otp.value) otp.value = previousCode;
    } else {
      loginEmail = "";
      verify.hidden = true;
      verify.reset();
    }
    throw error;
  } finally {
    otp.removeEventListener("input", markEdited);
    emailOperation = null;
    updateEmailControls();
    if (verify.hidden && !el("signin").hidden) field.focus();
  }
});
el("verify").onsubmit = run(async () => {
  if (emailOperation || !loginEmail || el("verify").hidden || el("send-code").elements.email.value.trim() !== loginEmail) return;
  emailOperation = "verify";
  updateEmailControls();
  try {
    await api("auth/sign-in/email-otp", { email: loginEmail, otp: el("verify").elements.otp.value });
    await start();
  } finally {
    emailOperation = null;
    updateEmailControls();
  }
});
el("logout").onclick = run(async () => {
  const owner = me?.id;
  await api("auth/sign-out", {});
  retainRooms([]);
  await transfers.clear(owner);
  if (hostAuth) {
    location.assign("/desktop/back");
    return;
  }
  signedOut();
  status(t("personalInbox.signedOut"));
});
function renderTwinUsername() {
  const username = me?.username ?? me?.twinHandle;
  el("twin-username").hidden = !username;
  el("twin-username-value").textContent = username ?? "";
  el("twin-address-value").textContent = username ? "@AITwin." + username : "";
}

el("username-edit").onclick = () => {
  if (!me?.username) return;
  const form = el("twin-username-form");
  form.dataset.previous = me.username;
  form.dataset.owner = me.id;
  form.elements.username.value = me.username;
  form.elements.displayName.value = me.displayName ?? "";
  form.elements.twinName.value = me.twinName ?? "";
  el("twin-username-error").hidden = true;
  el("username-cancel").hidden = false;
  el("twin-username-setup").hidden = false;
  el("inbox").hidden = true;
  form.elements.username.select();
};
el("username-cancel").onclick = () => {
  if (me?.usernameRequired || el("twin-username-form").querySelector('button[type="submit"]').disabled) return;
  el("twin-username-setup").hidden = true;
  el("inbox").hidden = false;
  const form = el("twin-username-form");
  delete form.dataset.previous;
  delete form.dataset.owner;
  form.reset();
};

el("twin-username-form").onsubmit = run(async () => {
  const owner = me?.id, form = el("twin-username-form");
  const submit = form.querySelector('button[type="submit"]');
  const previous = form.dataset.previous;
  if (!owner || submit.disabled || (me.usernameRequired !== true &&
      (!previous || form.dataset.owner !== owner || previous !== me.username))) return;
  const error = el("twin-username-error");
  error.hidden = true;
  submit.disabled = true;
  try {
    await api("account/twin-username", { actor: owner, username: form.elements.username.value, previous,
      names:{displayName:form.elements.displayName.value, twinName:form.elements.twinName.value} });
    if (me?.id === owner) await start();
  } catch (cause) {
    if (me?.id !== owner) return;
    if (cause.message === "username_already_selected") { await start(); return; }
    if (cause.message !== "twin_handle_unavailable") throw cause;
    error.textContent = t("personalInbox.groupTwinHandleUnavailable");
    error.hidden = false;
    form.elements.username.focus();
  } finally { submit.disabled = false; }
});

async function start(profile) {
  const next = profile ?? await readInboxProfile(signal => api("me", undefined, signal));
  if (me && me.id !== next.id) {
    voice.resetAccount();
    void transfers.clear(me.id);
    retainRooms([]);
    clearRoom();
    expressions.reset();
  }
  el("startup-retry").hidden = true;
  if (me?.id !== next.id) {
    roomsLoaded = false;
    rooms = [];
    if (mobile) reads = inboxReads(next.id);
    el("rooms").replaceChildren();
  }
  me = next;
  void preferences.identify(me.id);
  el("account").textContent = me.email;
  el("signin").hidden = true;
  el("logout").hidden = false;
  const usernameForm = el("twin-username-form");
  delete usernameForm.dataset.previous;
  delete usernameForm.dataset.owner;
  el("username-cancel").hidden = true;
  el("twin-username-setup").hidden = me.usernameRequired !== true;
  if (me.usernameRequired) {
    if (!pickedLanguage && el("desktop-back").hidden && me.locale) chooseLanguage(me.locale);
    el("inbox").hidden = true;
    el("join-prompt").hidden = true;
    status("");
    if (!usernameForm.elements.username.value) usernameForm.elements.username.value = "user_" + crypto.randomUUID().slice(0, 8);
    usernameForm.elements.username.focus();
    return;
  }
  el("twin-exact").hidden=me.exactAnswer!==true;
  el("twin-generated").hidden=me.generatedAnswer!==true && me.generatedManageOnly!==true;
  if (pickedLanguage || !el("desktop-back").hidden || !me.locale) {
    if (me.locale !== language) {
      const save = api("language", { locale: language }, AbortSignal.timeout?.(8000));
      if (accountOnly) await save;
      else savingLanguage = save.catch(() => {});
    }
  } else chooseLanguage(me.locale);
  pickedLanguage = false;
  el("account").textContent = me.email;
  renderTwinUsername();
  if (me.attachmentExtensions) el("files").accept = me.attachmentExtensions.map(ext => "." + ext).join(",");
  el("attach").title = t("personalInbox.attachLimit", { size: fileSize(privacy.maxBytes() ?? me.maxFileBytes) });
  el("signin").hidden = true;
  if (accountOnly) {
    location.assign("/desktop/back");
    return;
  }
  alerts.identify(me.id);
  registerMobileInbox(me.id, !!me.push);
  if (me.push) window.webkit?.messageHandlers?.startupbotInboxPush?.postMessage(me.id);
  placeAccount(true);
  el("startup-shell").hidden = true;
  if (!roomsLoaded) renderRooms();
  el("inbox").hidden = false;
  el("logout").hidden = false;
  status("");
  await refresh();
  if (me !== next) return;
  if (invitedRoom && rooms.some(r => r.id === invitedRoom)) {
    await select(invitedRoom); invitedRoom = null; history.replaceState(null,"",location.pathname + location.search);
  }
  if (joinToken) await showGroupInvitation();
  else if (entry.has("shareSkill")) await openSavedSkill(entry);
  else if (/^[a-z][a-z0-9_-]{2,29}$/i.test(entry.get("contact") || "")) {
    el("filter").value = "@" + entry.get("contact");
    entry.delete("contact"); history.replaceState(null,"",location.pathname + location.search); renderRooms();
  }
  connectSignals();
}
function dismissInvitation() {
  if (!searchInvitation && new URLSearchParams(location.hash.slice(1)).has("join"))
    history.replaceState(null, "", location.pathname + location.search);
  searchInvitation = false;
  joinToken = null;
  el("join-prompt").hidden = true;
}
function dismissSearchInvitation() {
  if (searchInvitation && !el("join-button").disabled) dismissInvitation();
}
el("join-close").onclick = dismissInvitation;
async function showGroupInvitation() {
  const token = joinToken;
  el("join-prompt").hidden = true;
  try {
    const info = await api("join/preview",{token});
    if (joinToken !== token) return;
    el("join-title").textContent = t("personalInbox.joinTitle", { group: info.title });
    el("join-button").textContent = info.approval ? t("personalInbox.requestJoin") : t("personalInbox.joinGroup");
    el("join-button").hidden = !me || me.usernameRequired === true;
    el("join-prompt").hidden = false;
  } catch (error) {
    if (joinToken !== token) return;
    el("join-prompt").hidden = true;
    if (error.status === 404 && error.message === "unavailable") status(t("personalInbox.expiredLink"),true);
    else fail(error);
  }
}
window.addEventListener("hashchange", run(async () => {
  const params = new URLSearchParams(location.hash.slice(1));
  searchInvitation = false;
  joinToken = params.get("join");
  invitedRoom = params.get("room");
  el("join-prompt").hidden = true;
  if (joinToken) await showGroupInvitation();
  else if (me && params.has("shareSkill")) await openSavedSkill(params);
  else if (me && invitedRoom && /^[a-f0-9-]{36}$/.test(invitedRoom)) {
    const room = invitedRoom;
    await select(room);
    if (invitedRoom !== room) return;
    invitedRoom = null;
    history.replaceState(null, "", location.pathname + location.search);
  }
}));
el("join-button").onclick = run(async () => {
  const submit = el("join-button"), token = joinToken, account = me?.id;
  if (!token || !account || submit.disabled) return;
  submit.disabled = el("join-close").disabled = true;
  try {
    const response = await api("join",{token});
    if (joinToken !== token || me?.id !== account) return;
    dismissInvitation();
    if (response.state === "requested") status(t("personalInbox.requested"),true);
    else await select(response.id);
  } finally {
    submit.disabled = el("join-close").disabled = false;
  }
});
function roomName(r) {
  if (r.kind === "direct" && r.chatName) return r.chatName;
  if (r.twinState && !r.isOwner) return r.inviter + " · " + t("personalInbox.groupTwinTitle");
  return r.kind === "direct" && !r.isOwner ? r.inviter : r.title;
}
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  use.setAttribute("href", "/inbox-icons.svg#i-" + name);
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  svg.append(use);
  return svg;
}
function roomSnippet(r) {
  const queued = outbox.entries(r.id);
  const draft = drafts.get(r.id);
  if (r.state === "active" && (preferences.hidePreview(r) || (mobile && r.encrypted))) return node("small", t(r.kind === "group" ? "personalInbox.group" : "personalInbox.direct"));
  const snippet = node("small", r.state === "pending" ? t("personalInbox.invitation") :
    r.snippet || (r.kind === "group" ? t("personalInbox.group") : t("personalInbox.direct")));
  if (queued.some(item => item.state === "failed")) {
    snippet.textContent = t("personalInbox.notSent");
    snippet.className = "error-text";
  } else if (queued.some(item => item.state !== "sent")) snippet.textContent = t("personalInbox.sending");
  else if (draft && !mobile) snippet.textContent = t("chat.draftBlock.title") + " · " + (draft.body || draft.attachments[0].file.name);
  else if (r.snippetKind === "skill" && r.snippet) snippet.textContent = t("personalInbox.skill") + " · " + skillTitle(r.snippet);
  else if (stickerName(r.snippet)) snippet.textContent = t("personalInbox.stickers");
  return snippet;
}
function updateRoomSnippet(room) {
  const target = el("rooms").querySelector('button[data-room="' + CSS.escape(room) + '"] small');
  const entry = rooms.find(r => r.id === room);
  if (entry && target) {
    rowViews.delete(target.closest("button"));
    target.replaceWith(roomSnippet(entry));
  }
}
const searchScope = searchScopes(el("filter"), el("rooms"), el("search-scopes"), t, () => {
  dismissSearchInvitation();
  renderRooms();
});
const inboxSearch = messageSearch({
  openRoom: select,
  openGroup: token => {
    if (el("join-button").disabled) return;
    searchInvitation = true;
    joinToken = token;
    return showGroupInvitation();
  },
  api, button, node, icon, t, roomName, hidePreview: room => preferences.hidePreview(room),
  openContact(target) {
    const form = el("create-room");
    form.reset();
    form.elements.kind.value = target.startsWith("@AITwin.") ? "twin" : "direct";
    form.elements.target.value = target;
    resetMailChoice();
    el("filter").value = "";
    renderRooms();
    el("new-room").open = true;
    form.elements.target.focus();
  },
  async openPost(room, seq, query) {
    const account = me;
    const match = { room, seq };
    const selected = () => openingMatch === match && account === me && current === room && !viewingSaved && document.body.dataset.thread === "open";
    el("filter").blur();
    try {
      await select(room, match);
      while (selected() && posts[0]?.seq > seq && !el("older").hidden) {
        if (!(await loadOlder())?.length) break;
      }
      if (!selected()) return;
      if (!posts.some(post => post.seq === seq)) {
        status(t("chat.find.unavailable"));
        return;
      }
      tools.reveal(query, seq);
    } finally {
      if (openingMatch === match) openingMatch = null;
    }
    markLatestRead();
  },
});
const rowViews = new WeakMap();
const lastSeen = new Map();
function markLatestRead() {
  if (!reads || !current || openingMatch || viewingSaved || document.hidden || window.startupbotInboxCovered || document.body.dataset.thread !== "open" ||
      el("conversation").hidden || !el("verify-chat").hidden || document.querySelector("dialog[open]")) return;
  const room = rooms.find(r => r.id === current);
  const latest = posts.at(-1);
  if (!latest || latest.seq !== room?.lastSeq || (latest.sealed && !latest.verified) ||
      el("posts").lastElementChild?.dataset.seq !== String(latest.seq)) return;
  const history = el("history");
  if (!history.clientHeight || history.scrollHeight - history.scrollTop - history.clientHeight >= 18) return;
  if (reads.mark(room) && room.unreadCount) renderRooms();
}
if (mobile) {
  window.addEventListener("startupbot-inbox-visibility", () => {
    if (window.startupbotInboxCovered) voice.discard();
    else {
      voice.update();
      markLatestRead();
    }
  });
  el("history").addEventListener("scroll", markLatestRead, { passive: true });
  document.addEventListener("visibilitychange", markLatestRead);
  window.addEventListener("storage", event => {
    if (event.newValue && reads?.changed(event.key)) void pollRooms(true);
  });
}
function renderRooms() {
  const list = el("rooms");
  const focusedRoom = list.contains(document.activeElement) ? document.activeElement.closest("button")?.dataset.room : null;
  const query = el("filter").value.trim();
  const scope = searchScope();
  if (!mobile) for (const room of rooms) {
    const key = [me.id,room.id,room.afterSeq].join("/");
    if ((room.id === current && !viewingSaved) || !lastSeen.has(key) || room.silenced || !room.lastSeq)
      lastSeen.set(key,room.lastSeq || 0);
  }
  const visible = matchingRooms(rooms,query,scope,roomName);
  const existing = new Map(Array.from(list.children, row => [row.dataset.room, row]));
  const localCalendar = deviceCalendar();
  const rows = visible.map((r) => {
    const name = roomName(r);
    const title = r.state === "pending" ? t("personalInbox.invitationLabel", { name }) : name;
    const selected = String(r.id === current && !viewingSaved);
    const snippet = roomSnippet(r);
    if (query.startsWith("@") && r.chatHandle) snippet.textContent = r.chatHandle;
    const time = r.lastAt && roomTime(new Date(r.lastAt), language, localCalendar, mobile);
    const seenKey = [me.id,r.id,r.afterSeq].join("/");
    const unread = mobile ? reads?.count(r) : r.lastSeq > lastSeen.get(seenKey);
    const view = JSON.stringify([language, title, r.kind, selected, time, r.silenced, unread, snippet.textContent, snippet.className]);
    const cached = existing.get(r.id);
    if (rowViews.get(cached) === view) return cached;
    const row = button(title, () => select(r.id));
    rowViews.set(row, view);
    const avatar = node("span", "");
    avatar.className = "avatar";
    avatar.setAttribute("aria-hidden", "true");
    roomAvatar(avatar, name, r.kind, language);
    const text = node("span", "");
    text.className = "room-name";
    const head = node("span", "");
    head.className = "room-line";
    head.append(node("strong", name));
    if (r.silenced && !mobile) head.append(icon("mute"));
    if (time) head.append(node("time", time));
    text.append(head, snippet);
    if (unread) row.classList.add("has-new-message");
    row.dataset.room = r.id;
    row.setAttribute("aria-label", mobile && unread ? title + " · " + t("chat.newMessagesAria") + " " + unread : title);
    row.title = title;
    row.setAttribute("aria-current", selected);
    row.replaceChildren(avatar, text);
    if (mobile && unread) {
      const count = node("span", String(unread));
      count.className = "room-unread";
      text.append(count);
    }
    return row;
  });
  twinDirect.missions.update(rooms,current);
  const own = query.startsWith("@") && scope !== "people" ? twinDirect.missions.search(query) : null;
  const extra = inboxSearch.render(me, rooms, query, language, scope, visible.length + (own?.length ?? 0));
  const sections = query && rows.length && !query.startsWith("@") && scope==="all" ? [node("strong",t("composer.mention.groups"))] : [];
  if (sections.length) sections[0].className = "search-heading";
  updateRows(list, [...sections, ...rows, ...(own ?? []), ...extra]);
  if (focusedRoom) (list.querySelector('button[data-room="' + CSS.escape(focusedRoom) + '"]') ?? el("filter")).focus({preventScroll:true});
  list.setAttribute("aria-busy", String(!roomsLoaded));
  if (!roomsLoaded && !list.childElementCount) {
    list.append(el("startup-shell").querySelector(".room-outlines").cloneNode(true));
  } else if (!list.childElementCount) list.append(node("p", query ? t("personalInbox.noMatches") : t("personalInbox.noRooms")));
}
el("filter").oninput = () => {
  dismissSearchInvitation();
  el("new-room").open = false;
  renderRooms();
  el("rooms").scrollTop = 0;
};
async function refresh(poll = false) {
  refreshes++;
  try {
    await refreshRoom(poll);
  } finally {
    refreshes--;
    syncOutbox();
  }
}
async function refreshRoom(poll) {
  const version = ++revision;
  const confirmed = outbox.confirmed(current);
  const params = new URLSearchParams();
  if (current && !viewingSaved) {
    params.set("open", current);
    if (poll && !confirmed.size && !readingOlder && lastDetailAt && performance.now() - lastDetailAt < (privacy.locked() ? 60000 : 5000))
      { params.set("latest", String(posts.at(-1)?.seq ?? 0)); params.set("revision",String(rooms.find(r=>r.id===current)?.revision)); }
  }
  const result = await api("rooms" + (params.size ? "?" + params : ""), undefined, AbortSignal.timeout?.(15000), reads?.header());
  if (version !== revision || !me) return;
  notices.restored();
  const previousRoom = rooms.find((room) => room.id === current);
  roomsLoaded = true;
  rooms = result.rooms;
  reads?.retain(rooms);
  alerts.update(rooms, viewingSaved ? null : current);
  retainRooms(rooms);
  void transfers.restore(() => rooms, outbox, filePreview);
  renderRooms();
  if (viewingSaved || !current) return;
  const r = rooms.find((x) => x.id === current);
  if (!r) {
    clearRoom();
    return;
  }
  if (previousRoom?.state === "active" && previousRoom.afterSeq !== r.afterSeq) {
    clearRoom();
    await select(r.id);
    return;
  }
  preferences.select(r.state === "active" ? r : null);
  if (!r.encrypted && me.generatedAnswer && r.state === "active") void generatedNotice.refresh();
  else generatedNotice.reset();
  if (r.state === "active" && result.unchanged) {
    if (r.encrypted!==previousRoom?.encrypted || r.twinState !== previousRoom?.twinState) await refresh();
    else markLatestRead();
    return;
  }
  if (r.state === "active" && result.detail === null) {
    clearRoom();
    return;
  }
  showRoomHeading(r, false);
  const actions = el("actions");
  const act = (text, route, message) =>
    button(text, async () => {
      await api("rooms/" + r.id + "/" + route, {});
      status(message);
      await refresh();
    });
  const report = () => button(t("personalInbox.reportSpam"), async () => {
    const actor = me?.id;
    if (!(await confirmReport()) || me?.id !== actor || current !== r.id) return;
    await api("rooms/" + r.id + "/report", {});
    if (me?.id !== actor) return;
    status(t("personalInbox.blocked"));
    await refresh();
  });
  if (r.state === "pending") {
    el("conversation").hidden = true;
    const invitation = JSON.stringify([r.id, r.inviter, language, r.requestBanner, !!r.firstText]);
    if (actions.dataset.view === invitation) return;
    actions.dataset.view = invitation;
    renderRequest(actions, { ...r, ownHandle: me.username }, {node, button, icon, act, report, hide: async () => {
      const owner = me;
      await api("rooms/" + r.id + "/hide-banner", {});
      if (me !== owner || current !== r.id) return;
      await refresh();
      if (me === owner && current === r.id) actions.querySelector("summary")?.focus();
    }});
    return;
  }
  let detail;
  try {
    detail = result.detail ?? await api("rooms/" + r.id);
  } catch (err) {
    if (version === revision) clearRoom();
    throw err;
  }
  if (version !== revision) return;
  const gated=await privacy.load(r,me.id,detail,()=>version===revision && current===r.id);
  el("attach").title = t("personalInbox.attachLimit", { size: fileSize(privacy.maxBytes() ?? me.maxFileBytes) });
  if (version!==revision) return;
  lastDetailAt = performance.now();
  el("conversation").hidden = false;
  const field = el("invite-link-field");
  if (field.value && (!detail.group.link || new URL(field.value).hash !== "#join=" + detail.group.link)) {
    field.hidden = true;
    field.value = "";
  }
  const group = r.kind === "group";
  const manager = group && (r.isOwner || r.admin);
  const limited = r.joinAs === "twin" || twinDirect.paused(r) || group && (r.muted || (r.announcements && !manager));
  const canInviteBot = !r.encrypted && group && !limited;
  const peer = !group && detail.members.length === 2 && detail.members.find(member => member.id !== me.id && member.email !== me.email && (!member.email.startsWith("@") || me.generatedAnswer));
  el("invite").hidden = !manager || el("invite-person").getAttribute("aria-expanded") !== "true";
  el("invite-person").hidden = !manager;
  el("invite-bot").hidden = !canInviteBot;
  if (!canInviteBot && !el("invite-bot-panel").hidden) closeBotInvite();
  el("open-group-bots").hidden = true;
  const share = el("copy-group-link");
  share.hidden = !group || (!manager && !detail.group.link);
  share.onclick = share.hidden ? null : run(() => copyGroupLink(r.id, manager, detail.group.link));
  el("create-group-from-direct").hidden = !peer;
  el("create-group-from-direct").dataset.peer = peer && r.twinState && peer.email.startsWith("@") ? "@AITwin." + peer.email.slice(1) : peer?.email ?? "";
  el("invite-actions").hidden = !group && !peer;
  accountTags = groupAccountTags(group ? detail.members : []);
  moderators = new Set(detail.members.filter(m => m.admin || m.id === detail.group.owner).map(m => m.email));
  const oldRevision = previousRoom?.revision;
  if (previousRoom?.historyRevision !== r.historyRevision) readingOlder = false;
  const panel = el("room-options");
  if (!poll || panel.dataset.room !== r.id || panel.dataset.revision !== String(r.revision)) {
    panel.dataset.room=r.id; panel.dataset.revision=String(r.revision);
    const botPanelOpen = panel.dataset.botRoom === r.id && el("manage").querySelector("[data-bots]")?.open;
    const twinPanelOpen = panel.dataset.botRoom === r.id && el("manage").querySelector("[data-group-twin]")?.open;
    panel.dataset.botRoom = r.id;
    el("manage").replaceChildren();
    if (group) {
      const expanded = poll && previousRoom?.id === r.id && panel.open
        ? new Set(Array.from(el("members").querySelectorAll("details[open]"), item => item.dataset.participant))
        : undefined;
      const ui = groupControls({room:r,detail,me,node,button,api,refresh,status,expanded});
      el("members").replaceChildren(ui.list); el("manage").append(ui.controls);
      const bots = groupBots({room:r,me,node,button,api,refresh,status,manager,writable:!limited});
      bots.dataset.bots = ""; el("manage").append(bots); bots.open = !!botPanelOpen;
      if (me.generatedAnswer && !r.encrypted) {
        const account = me.id;
        const twin = groupTwin({ room: r, actor: account, node, button, api, refresh, status, fail, t,
          active: () => current === r.id && me?.id === account });
        el("manage").append(twin);
        twin.open = !!twinPanelOpen;
      }
    } else el("members").replaceChildren(...detail.members.map(m => node("li", m.displayName || m.email)));
    if (r.kind === "direct" && detail.members.length === 2) el("manage").append(report());
    if (r.isOwner && r.kind === "direct" && detail.members.length === 2)
    el("manage").append(act(t("personalInbox.blockPerson"), "block", t("personalInbox.blocked")));
    if (r.isOwner) {
      const closeButton = button(t("personalInbox.closeRoom"), async () => {
        const account = me?.id;
        if (!(await confirmClose()) || me?.id !== account || current !== r.id) return;
        await api("rooms/" + r.id + "/close", {});
        clearRoom();
        await refresh();
      });
      closeButton.id = "room-close";
      closeButton.hidden = true;
      el("manage").append(closeButton);
    } else
    el("manage").append(
      act(t("personalInbox.leaveBlock"), "block", t("personalInbox.leftBlocked")),
    );
  }
  const senders = group && !limited && !r.announcements ? (detail.bots ?? []).filter(b=>b.owner===me.email && !b.muted) : [];
  if (JSON.stringify(senders)!==JSON.stringify(availableSenders)) {
    availableSenders=senders;
    if (senderBot || attachments.length) renderAttachments();
  }
  const waiting = r.kind === "direct" && detail.members.length !== 2;
  const first = waiting && !r.encrypted && r.introduction === "open";
  el("compose").classList.toggle("first-message", first);
  el("draft").maxLength = first ? 500 : 8000;
  el("compose").hidden = !!(gated || (waiting && !first) || limited);
  if (gated) { voice.discard(); expressions.close(); }
  if (waiting || limited) voice.discard();
  if (limited || waiting) expressions.close();
  restoreDraft(r);
  if (r.encrypted) { selectSender(); el("compose").elements.kind.value="text"; }
  updateComposer();
  el("post-limited").hidden = !limited;
  if (limited && r.twinState) twinDirect.notice(el("post-limited"),r.twinState,r.isOwner ? r.title : null);
  else if (limited) el("post-limited").textContent = r.muted || r.joinAs === "twin" ? t("personalInbox.readOnly") : t("personalInbox.adminPostOnly");
  if (readingOlder) {
    // Merge the latest page into an older page while keeping the reader's scroll anchor.
    const first = detail.posts[0]?.seq;
    if (!posts.some(post=>post.seq===first)) readingOlder=false;
    else {
      detail.posts = [...posts.filter(p=>p.seq<first && (!p.expiresAt || p.expiresAt>Date.now())), ...detail.posts];
      detail.more = !el("older").hidden;
    }
  }
  const activeActions = readingOlder ? "history-" + language : "active";
  if (actions.dataset.view !== activeActions) {
    actions.dataset.view = activeActions;
    actions.replaceChildren();
    if (readingOlder) actions.append(
      button(t("personalInbox.latest"), async () => {
        readingOlder = false;
        await refresh();
      }),
    );
  }
  const openQuestions = new Set(detail.liveRoutineQuestions ?? []);
  // Old pages keep their posts while polling the latest room state. Strip a closed question even on those pages.
  let questionClosed = false;
  for (const post of posts) {
    if (post.routineQuestion && !openQuestions.has(post.routineQuestion.id)) {
      delete post.routineQuestion;
      questionClosed = true;
    }
  }
  for (const post of detail.posts) {
    if (post.routineQuestion && !openQuestions.has(post.routineQuestion.id)) delete post.routineQuestion;
  }
  {
    const previous = posts.at(-1)?.seq;
    const history = el("history");
    const latestVisible = history.scrollHeight - history.scrollTop - history.clientHeight < 70;
    const changed = detail.posts.some((p,i)=>p.verified!==posts[i]?.verified) || questionClosed || oldRevision !== r.revision || !el("posts").childElementCount || previous !== detail.posts.at(-1)?.seq ||
      posts[0]?.seq !== detail.posts[0]?.seq || posts.length !== detail.posts.length;
    retainSentPhotos(r.id, detail.posts);
    if (outbox.entries(r.id).length) {
      outbox.reconcile(r.id, detail.posts, confirmed);
      updateRoomSnippet(r.id);
    }
    posts = detail.posts;
    privacy.retain(posts);
    el("older").hidden = !detail.more;
    if (changed || !posts.length || el("posts").lang !== language) renderPosts();
    renderOutbox(false);
    if (changed && posts.length) lastActivity = Date.now();
    if (previous !== posts.at(-1)?.seq && (!previous || latestVisible)) tools.bottom();
  }
  roomActions.update(r,detail,me);
  if (waiting && r.introduction !== "sent")
    el("posts").replaceChildren(node("li", t(first ? "personalInbox.firstMessage" : "personalInbox.waitingDirect")));
  if (waiting && r.introduction === "sent") el("room-meta").textContent = t("personalInbox.pending");
  if (!gated) markLatestRead();
}
function showRoomHeading(r, opening) {
  const heading = document.querySelector(".room-heading");
  heading.inert = opening;
  heading.setAttribute("aria-busy", String(opening));
  if (opening) el("privacy").hidden = true;
  el("empty-room").hidden = true;
  heading.hidden = false;
  roomAvatar(el("room-avatar"), roomName(r), r.kind, language);
  el("title").textContent = roomName(r);
  el("title").title = roomName(r);
  el("room-meta").textContent = r.twinState ? twinDirect.label(r) : r.state === "pending" ? t("personalInbox.invitation") : r.kind === "group" ? t("personalInbox.group") : t("personalInbox.direct");
}

async function select(id, match = null) {
  dismissSearchInvitation();
  alerts.selected(id);
  if (current !== id || viewingSaved) {
    saveDraft();
    clearRoom();
    const room = rooms.find(r => r.id === id);
    if (room) showRoomHeading(room, true);
  }
  current = id;
  openingMatch = match;
  lastActivity = Date.now();
  document.body.dataset.thread = "open";
  el("new-room").open = false;
  viewingSaved = false;
  el("room").hidden = false;
  el("saved").hidden = true;
  status("");
  await refresh();
}
function createLabels() {
  const form = el("create-room"),
    group = form.elements.kind.value === "group";
  el("group-recipients").hidden = !group;
  form.querySelector('[type="submit"]').textContent = group ? t("personalInbox.createGroup") : t("personalInbox.openChat");
  el("target-label").textContent = group ? t("personalInbox.groupName") : t("personalInbox.contactTarget");
  twinDirect.labels(form);
  form.elements.target.inputMode = "text";
  showMailOption(form);
  form.elements.target.maxLength = group ? 80 : 254;
}
function showMailOption(form) {
  const group = form.elements.kind?.value === "group";
  const direct = form.elements.kind?.value === "direct";
  if (form.id==="create-room") el("private-choice").hidden=!(group || direct) || (direct && /^@aitwin\./i.test(form.elements.target.value.trim()));
  const target = group ? form.elements.invitees : form.elements.target ?? form.elements.email;
  const email = /[^@\s]+@[^@\s]+\.[^@\s]+/.test(target.value);
  form.querySelector(".invitation-language").hidden = !email || form.elements.kind?.value === "twin";
  if (form.id === "create-room") {
    const handle = /^@[a-z][a-z0-9_-]{2,29}$/i.test(contactTarget(target.value));
    el("invite-chat").hidden = !direct || !(email || handle);
  }
}
for (const form of [el("create-room"), el("invite")]) {
  form.addEventListener("input", event => {
    if (["email","invitees"].includes(event.target.name) || (event.target.name === "target" && form.elements.kind?.value === "direct"))
      form.elements.locale.value = "en";
    if (form.id === "create-room") { pendingCreate = null; twinDirect.clear(); }
    if (["email", "target", "invitees", "kind"].includes(event.target.name) &&
        el("status").textContent === t("personalInbox.contactMissing")) status("");
    showMailOption(form);
  });
  form.addEventListener("reset", () => queueMicrotask(() => showMailOption(form)));
  showMailOption(form);
}
const inviteEmail = value => value.trim().replace(/^@(?=[^@]+@)/, "").toLowerCase();
function emailList(value) {
  return [...new Set(value.split(/[\s,;]+/).map(inviteEmail).filter(Boolean))];
}
el("invite-person").onclick = () => {
  closeBotInvite();
  const form = el("invite");
  form.hidden = !form.hidden;
  el("invite-person").setAttribute("aria-expanded", String(!form.hidden));
  if (!form.hidden) form.elements.email.focus();
};
async function copyGroupLink(room, manager, existingToken) {
  const share = el("copy-group-link"), account = me?.id;
  if (share.disabled) return;
  share.disabled = true;
  try {
    const token = manager
      ? (await api("rooms/" + room + "/moderate", { action: "ensureLink" })).token
      : existingToken;
    if (current !== room || me?.id !== account || share.hidden) return;
    const address = new URL("/", location.origin);
    address.hash = "join=" + token;
    const copied = await copyText(address.href) === "copied";
    if (current !== room || me?.id !== account || share.hidden) return;
    if (copied) status(t("personalInbox.copied"));
    else {
      const field = el("invite-link-field");
      field.value = address.href;
      field.hidden = false;
      field.focus();
      field.select();
      status(t("personalInbox.copySelected"));
    }
  } finally {
    share.disabled = false;
  }
}
function closeBotInvite() {
  botInviteLoad++;
  botChoices = [];
  el("invite-bot-panel").hidden = true;
  el("invite-bot-results").replaceChildren();
  el("invite-bot").setAttribute("aria-expanded", "false");
  el("invite-bot").dataset.i18n = "personalInbox.inviteBot";
  el("invite-bot").textContent = t("personalInbox.inviteBot");
}
function matchingBots() {
  const query = el("invite-bot-panel").elements.bot.value.trim().replace(/^@/, "").trim().toLocaleLowerCase();
  return botChoices.filter(bot => bot.name.toLocaleLowerCase().includes(query) || bot.username?.toLowerCase().includes(query));
}
async function addBot(bot) {
  const panel = el("invite-bot-panel"), room = current, account = me?.id;
  if (panel.hidden || panel.getAttribute("aria-busy") === "true") return;
  panel.setAttribute("aria-busy", "true");
  try {
    await api("rooms/" + room + "/bots", { action: "add", bot: bot.id });
    if (current !== room || me?.id !== account) return;
    closeBotInvite();
    el("invite-bot").focus();
    await refresh();
    status(t("personalInbox.groupUpdated"));
  } finally {
    panel.removeAttribute("aria-busy");
  }
}
function renderBotChoices() {
  const result = el("invite-bot-results"), matches = matchingBots();
  result.replaceChildren(...matches.map(bot => button(bot.username ? bot.name + " @" + bot.username : "@" + bot.name, () => addBot(bot))));
  if (!matches.length) result.append(node("small", t("chat.find.noResults")));
}
el("invite-bot").onclick = run(async () => {
  const panel = el("invite-bot-panel"), toggle = el("invite-bot");
  if (!panel.hidden) return closeBotInvite();
  const room = current, version = ++botInviteLoad;
  el("invite").hidden = true;
  el("invite-person").setAttribute("aria-expanded", "false");
  el("room-options").open = true;
  panel.hidden = false;
  toggle.setAttribute("aria-expanded", "true");
  toggle.dataset.i18n = "common.cancel";
  toggle.textContent = t("common.cancel");
  panel.elements.bot.value = "@";
  panel.elements.bot.focus();
  const native = el("invite-bot-native");
  native.hidden = !desktopBots;
  native.href = "/desktop/invite-bot/" + room;
  el("invite-bot-desktop-hint").hidden = true;
  const { bots } = await api("rooms/" + room + "/bots?available=1");
  if (version !== botInviteLoad) return;
  botChoices = bots;
  el("invite-bot-desktop-hint").hidden = desktopBots || bots.length > 0;
  renderBotChoices();
});
el("invite-bot-panel").elements.bot.oninput = renderBotChoices;
el("invite-bot-panel").onsubmit = run(async () => {
  const matches = matchingBots();
  if (matches.length === 1) await addBot(matches[0]);
});
el("invite-bot-native").onclick = () => {
  closeBotInvite();
  el("invite-bot").focus();
};
el("open-group-bots").onclick = () => {
  const bots = el("manage").querySelector("[data-bots]");
  if (!bots) return;
  el("room-options").open = true;
  bots.open = true;
  bots.querySelector("summary").focus();
};
el("create-group-from-direct").onclick = () => {
  const form = el("create-room");
  const peer = el("create-group-from-direct").dataset.peer;
  if (!peer) return;
  if (form.elements.kind.value !== "group") {
    form.reset();
    form.elements.kind.value = "group";
  }
  form.elements.invitees.value = emailList(peer + " " + form.elements.invitees.value).join(", ");
  resetMailChoice();
  showRoomList();
  el("new-room").open = true;
  form.elements.target.focus();
};
function resetMailChoice() {
  const form = el("create-room");
  form.elements.locale.value = "en";
  pendingCreate = null;
  createLabels();
}
el("new-room").addEventListener("toggle", () => {
  if (!el("new-room").open) resetMailChoice();
});
el("create-room").elements.kind.onchange = resetMailChoice;
el("create-room").onsubmit = run(async event => {
  const form = el("create-room"),
    kind = form.elements.kind.value,
    target = form.elements.target.value.trim();
  const submit = form.querySelector('[type="submit"]'), owner = me;
  if (submit.disabled) return;
  const invitees = emailList(form.elements.invitees.value);
  const invite = kind === "direct" && event.submitter === el("invite-chat");
  const guest = (invite || (kind === "group" && invitees.length)) ? { locale: form.elements.locale.value } : undefined;
  const encrypted=form.elements.encrypted.checked;
  const key = JSON.stringify([kind, target, guest, invitees, encrypted]);
  if (pendingCreate?.key !== key) pendingCreate = { key, id: crypto.randomUUID() };
  const address = twinDirect.address(kind,contactTarget(target));
  if (kind!=="group" && twinDirect.missions.matches(address)) return twinDirect.missions.open(address);
  const input = kind === "group" ? { kind, title: target, invitees, guest, accountsOnly: !guest }
    : kind === "twin" || address.startsWith("@AITwin.") ? { kind:"twin",target:address }
    : guest && !address.startsWith("@") ? { kind, email: address, guest }
    : { kind: "contact", target: address, ...(invite && { invite: true }) };
  submit.disabled = el("invite-chat").disabled = true;
  let id;
  try {
    const result = await api("rooms", { ...input, ...(input.kind!=="twin" && {encrypted}), id: pendingCreate.id });
    if (me !== owner || pendingCreate?.key !== key) return;
    if (result.unavailable) return twinDirect.notice(el("twin-unavailable"),result.unavailable,address);
    id = result.id;
  } catch (error) {
    if (me === owner && pendingCreate?.key === key) throw error;
    return;
  } finally { submit.disabled = el("invite-chat").disabled = false; }
  if (me !== owner || pendingCreate?.key !== key) return;
  pendingCreate = null;
  form.reset();
  createLabels();
  el("filter").value = "";
  searchScope();
  inboxSearch.clear();
  await select(id);
  if (encrypted && input.kind!=="twin" && id===current && !privacy.locked() && !el("privacy").hidden) el("privacy").click();
});
el("cancel-invite").onclick = run(async () => {
  const field = el("invite").elements.email;
  if (!field.reportValidity()) return;
  await api("rooms/" + current + "/moderate", {action:"cancelInvite",email:inviteEmail(field.value)});
  status(t("personalInbox.cancelledInvite"));
});
el("invite").onsubmit = run(async () => {
  const form = el("invite"), room = current, account = me?.id, submit = form.querySelector('[type="submit"]');
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    await api("rooms/" + room + "/invite", {
      email: inviteEmail(form.elements.email.value),
      instant: true,
      guest: { locale: form.elements.locale.value },
    });
  } finally {
    submit.disabled = false;
  }
  if (current !== room || me?.id !== account) return;
  form.reset();
  el("invite-person").setAttribute("aria-expanded", "false");
  await refresh();
  status(t("personalInbox.invited"));
});
function composeLabels() {
  const kind = el("compose").elements.kind.value;
  const caption = twinVoiceDraft(attachments[0]?.file) ? "personalInbox.twinVoiceHint" : "personalInbox.caption";
  el("draft-label").textContent = {
    text: t(attachments.length ? caption : "personalInbox.messages"),
    skill: t("personalInbox.skillBody"),
    task: t("personalInbox.taskBody"),
  }[kind];
  const action = t("personalInbox.send");
  const draft = el("draft");
  const placeholder = kind === "text" && !attachments.length ? t("personalInbox.messagePlaceholder") : el("draft-label").textContent;
  if (draft.placeholder !== placeholder) {
    draft.placeholder = placeholder;
    tools.resizeDraft(true);
  }
  el("submit-post").setAttribute("aria-label", action);
  el("submit-post").title = action;
  updateComposer();
}
el("compose").elements.kind.onchange = composeLabels;
el("submit-post").addEventListener("mousedown", event => {
  if (document.activeElement === el("draft")) event.preventDefault();
});
el("draft").onkeydown = (event) => {
  if (event.key === "ArrowDown" && !event.isComposing && twinInvite.focusSuggestion()) {
    event.preventDefault();
    return;
  }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && el("compose").elements.kind.value === "text" &&
      !el("compose").classList.contains("expanded") && !matchMedia("(pointer: coarse)").matches) {
    event.preventDefault();
    el("compose").requestSubmit();
  }
};
function resetDraft() {
  senderBot=undefined;
  pendingPost = null;
  el("compose").reset();
  generatedNotice.emptyDraft();
  twinInvite.reset();
  expressions.close();
  renderAttachments();
  readingOlder = false;
}

async function sendDraft() {
  const room = rooms.find(r => r.id === current);
  if (!room || room.state !== "active" || el("compose").hidden || el("conversation").hidden) return;
  const post = pendingPost;
  status("");
  if (room.encrypted || privacy.locked()) {
    const items=privacy.stage(room,[...attachments,...(post?[post]:[])]);
    attachments=[];
    resetDraft();
    outbox.enqueue(room.id, room.afterSeq, transfers.stage(room,items));
    return;
  }
  if ((post?.generatedNotice && !attachments.length) || el("compose").classList.contains("first-message")) {
    const batch = {};
    activeBatch = batch;
    updateComposer();
    try {
      await api("rooms/" + room.id + "/posts", postPayload(post));
      if (activeBatch !== batch) return;
      resetDraft();
      await refresh();
    } finally {
      if (activeBatch === batch) {
        activeBatch = null;
        updateComposer();
      }
    }
    return;
  }
  const items = [...attachments];
  const bot = senderBot?.id;
  if (bot) {
    const sender = { bot, afterSeq:room.afterSeq };
    for (const item of items) {
      if (item.share) item.share.bot = bot;
      else item.sender = sender;
    }
    if (post) post.sender = sender;
  }
  for (const item of items) item.player?.pause();
  if (post) items.push(post);
  attachments = [];
  resetDraft();
  outbox.enqueue(room.id, room.afterSeq, transfers.stage(room, items));
}

el("compose").onsubmit = run(async () => {
  const form = el("compose"),
    kind = form.elements.kind.value,
    body = form.elements.body.value.trim();
  if (activeBatch || voice.active || (!body && !attachments.length) || (form.classList.contains("first-message") && !body)) return;
  if (privacy.locked() || rooms.some(r=>r.id===current && r.encrypted)) {
    pendingPost=body?{nonce:crypto.randomUUID(),kind:"text",body}:null;
    return sendDraft();
  }
  if (twinDirect.missions.matches(body)) return twinDirect.missions.open(body,()=>{
    if(form.elements.body.value.trim()===body) {form.elements.body.value="";form.elements.body.dispatchEvent(new Event("input"));}
  });
  if (senderBot && !availableSenders.some(bot=>bot.id===senderBot.id)) throw Error("unavailable");
  const eligible = !senderBot && kind === "text" && (!attachments.length || twinVoiceDraft(attachments[0].file));
  const notice = eligible ? generatedNotice.forDraft() : undefined;
  if (eligible && generatedNotice.needsConfirmation(body) && !notice) {
    status(t("personalInbox.groupTwinConfirmMention"), true);
    el("ask-group-twin").focus();
    return;
  }
  if (eligible && !notice && me?.generatedAnswer && rooms.find(room => room.id === current)?.kind === "group" && invokesGroupTwin(body)) {
    status(t("personalInbox.groupTwinChooseTarget"), true);
    return;
  }
  pendingPost = prepareInboxPost(pendingPost, { room: current, kind, body, generatedNotice: notice });
  await sendDraft();
});

async function shareMarkdown(item) {
  if (privacy.locked()) throw Error("encrypted_room");
  const room = current, bot = senderBot?.id;
  const limit = el("draft").maxLength;
  if (item.file.size > 4 * limit + 3) throw Error("skill_file_length");
  let body;
  try {
    body = new TextDecoder("utf-8", { fatal: true }).decode(await item.file.arrayBuffer()).trim();
  } catch {
    throw Error("skill_file_text");
  }
  if (!body || body.includes("\0")) throw Error("skill_file_text");
  if (body.length > limit) throw Error("skill_file_length");
  if (room !== current || voice.active || activeBatch || senderBot?.id !== bot || !attachments.includes(item)) return;
  const batch = { room };
  activeBatch = batch;
  renderAttachments();
  try {
    await api("rooms/" + room + "/posts", { kind: "skill", body, nonce: item.skillNonce ??= crypto.randomUUID(), bot, afterSeq:rooms.find(r=>r.id===room)?.afterSeq });
    if (activeBatch !== batch) return;
    removeAttachment(item);
    readingOlder = false;
    await refresh();
  } finally {
    if (activeBatch === batch) {
      activeBatch = null;
      renderAttachments();
    }
  }
}
const canPreview = (name) => /\.(?:png|jpe?g|gif|webp)$/i.test(name);
function fileSize(bytes) {
  if (bytes >= 1_000_000_000) return new Intl.NumberFormat(language, {maximumFractionDigits: 2}).format(bytes / 1_000_000_000) + " GB";
  if (bytes >= 1_000_000) return new Intl.NumberFormat(language, {maximumFractionDigits: 2}).format(bytes / 1_000_000) + " MB";
  if (bytes < 1000) return bytes + " B";
  return new Intl.NumberFormat(language, {maximumFractionDigits: 1}).format(bytes / 1000) + " KB";
}
function fileDetails(name, size) {
  const details = node("span", "");
  details.className = "file-details";
  details.append(node("strong", name), node("small", size == null ? "" : fileSize(size)));
  return details;
}
function thumbnail(src) {
  const image = document.createElement("img");
  image.alt = "";
  image.className = "thumbnail";
  image.loading = "lazy";
  image.onerror = () => image.remove();
  image.src = src;
  return image;
}
function attachmentCard(post) {
  const url = post.privateURL || "/api/rooms/" + current + "/files/" + post.seq;
  const link = node("div", "");
  const sticker = stickerName(post.body) && post.fileSize > 0 && post.fileSize <= 131072;
  link.className = "file-card";
  const row = node("span", "");
  row.className = "file-row";
  row.append(icon(sticker ? "smile" : post.body.endsWith(".plugin.json") ? "plugin" : "file"), fileDetails(sticker ? t("personalInbox.stickers") : post.body, post.fileSize));
  link.append(row);
  if (!canPreview(post.body)) {
    fileIcon(row.firstChild, post.body, post.fileSize, url);
    if (!post.sealed) revealFile(link, post, url);
    return link;
  }
  const card = node("div", "");
  card.className = sticker ? "sticker-card" : "photo-card";
  if (!sticker) card.dataset.filename = post.body;
  const local = post.author === me.email && (sticker
    ? expressions.localPreview(post.body) : sentPhotos.get(post.clientNonce));
  const image = thumbnail(post.privateURL || local || url + (sticker ? "?sticker=1" : "?preview=1"));
  image.alt = sticker ? t("personalInbox.stickers") : post.body;
  image.decoding = "async";
  image.draggable = false;
  const target = node("button", "");
  target.type = "button";
  target.className = "photo-open";
  target.setAttribute("aria-label", image.alt);
  target.setAttribute("aria-haspopup", "dialog");
  image.onload = () => {
    if (!sticker) {
      target.setAttribute("aria-label", t("personalInbox.previewImage") + " · " + post.body);
      const ratio = Math.max(0.35, Math.min(3, image.naturalWidth / image.naturalHeight));
      target.style.aspectRatio = String(ratio);
      target.style.width = "min(340px, " + Math.round(48 * ratio * 100) / 100 + "dvh)";
    }
    if (card.isConnected && el("jump-latest").hidden && el("find-bar").hidden) tools.bottom();
  };
  image.onerror = () => {
    if (sticker) { image.remove(); return; }
    target.classList.add("unavailable");
    target.replaceChildren(icon("image"), node("span", t("personalInbox.unavailable")));
    target.setAttribute("aria-label", t("chat.retry"));
  };
  if (sticker) card.append(image, link);
  else { target.append(image); card.append(target); }
  return card;
}
function voicePlayer(src) {
  const audio = document.createElement("audio");
  audio.className = "voice-player";
  audio.controls = true;
  audio.preload = src.startsWith("blob:") ? "metadata" : "none";
  audio.src = src;
  audio.setAttribute("aria-label", t("personalInbox.voiceMessage"));
  return audio;
}

function voiceMessage(post) {
  const src = "/api/rooms/" + current + "/files/" + post.seq;
  const audio = voicePlayers.get(post.seq) ?? voicePlayer(post.privateURL || src + "?play=1");
  audio.setAttribute("aria-label", t("personalInbox.voiceMessage"));
  voicePlayers.set(post.seq, audio);
  const card = node("div", "");
  card.className = "voice-message";
  const label = node("strong", t("personalInbox.voiceMessage"));
  card.append(label, audio);
  return card;
}

function renderPosts() {
  clearTimeout(questionTimer);
  let nextExpiry = Infinity;
  const list = el("posts");
  const active = document.activeElement;
  const focused = list.contains(active) ? active.closest("[data-seq]") : null;
  const controls = "button, a, summary, .bubble[tabindex]";
  const focusIndex = focused ? [...focused.querySelectorAll(controls)].indexOf(active) : -1;
  const relabeling = list.lang !== language;
  list.lang = language;
  const items = [];
  const existing = new Map(Array.from(list.children, row => [row.dataset.seq, row]));
  const clock = new Intl.DateTimeFormat(language, { hour:"2-digit", minute:"2-digit" });
  const zone = clock.resolvedOptions().timeZone;
  let lastDay, previous;
  const room = rooms.find(r => r.id === current);
  for (const p of posts) {
    const date = new Date(p.created);
    const day = date.toLocaleDateString(language);
    const grouped = day === lastDay && previous?.author === p.author && previous?.botId === p.botId && previous?.botName === p.botName && previous?.generatedReply === p.generatedReply && previous?.exactReply === p.exactReply &&
      previous?.authorUsername === p.authorUsername && previous?.twinHandle === p.twinHandle && p.created - previous.created < 120000;
    if (day !== lastDay) {
      const divider = node("li", formatDay(date, language, t));
      divider.className = "day";
      items.push(divider);
      lastDay = day;
    }
    const removable = p.author === me.email || (room?.kind === "group" && (room.isOwner || (room.admin && (p.botId || !moderators.has(p.author)))));
    const account = room?.kind === "group" ? groupAttribution(p, accountTags, t) : undefined;
    const cached = existing.get(String(p.seq));
    const view = !p.routineQuestion
      ? JSON.stringify([current, language, zone, me.email, room?.kind, removable, grouped, account, p]) : null;
    if (view && rowViews.get(cached) === view) {
      items.push(cached);
      previous = p;
      continue;
    }
    const li = node("li", "");
    if (view) rowViews.set(li, view);
    li.dataset.seq = String(p.seq);
    li.className = p.author === me.email && !p.botName && !(p.generatedReply && p.twinHandle) ? "message mine" : "message";
    if (p.botName || p.generatedReply || p.exactReply) li.classList.add("automated");
    const bubble = node("div", "");
    bubble.className = "bubble";
    const type = {skill:t("personalInbox.skillSuffix"),task:t("personalInbox.taskSuffix")}[p.kind] || "";
    const meta = node("small", "");
    meta.append(node("bdi", inboxAuthorLabel(p, me.email, room?.kind === "group", t)));
    if (p.directTwin || p.generatedReply || p.exactReply || (!p.botId && p.twinHandle && p.botName === "AI Twin")) {
      const badge = node("span", t("personalInbox.groupTwinTitle"));
      badge.className = "named-twin-author";
      meta.append(" ", badge);
    }
    meta.append(type);
    const mine = li.classList.contains("mine");
    const label = node("time", clock.format(date));
    label.dateTime = date.toISOString();
    if (mine) {
      const check = node("span", t("fileComments.sent"));
      check.className = "sr";
      label.append(check, icon("sent"));
    }
    if (!type && !p.botName && !p.generatedReply && !p.exactReply && (mine || room?.kind === "direct" && !room.twinState)) meta.className = "sr";
    if (!mine && room?.kind === "group") {
      li.classList.add("participant");
      const avatar = node("span", "");
      avatar.className = "avatar";
      avatar.setAttribute("aria-hidden", "true");
      roomAvatar(avatar, meta.textContent, "direct", language);
      li.append(avatar);
    }
    const attribution = p.generatedReply ? "personalInbox.generatedAttribution" : p.exactReply ? "personalInbox.exactAttribution" : null;
    const identity = attribution ? t(attribution, { owner:p.author })
      : p.botName ? t("personalInbox.botOwner", { bot:p.botName, owner:p.author }) : p.author;
    if (attribution) {
      const detail = node("span", " · " + identity);
      detail.className = "sr";
      meta.append(detail);
    }
    meta.title = identity + " · " + date.toLocaleString(language);
    if (p.loadPrivate && !p.privateURL) {
      const open=button(p.body,()=>p.loadPrivate(percent => { progress.textContent = percent + "%"; }));
      const progress=node("small",fileSize(p.fileSize));
      open.append(progress);
      open.className="ui-button";
      open.prepend(icon("file"));
      open.dataset.media=String(p.seq);
      if (p.fileSize <= 20_000_000 && (canPreview(p.body) || isVoiceMessage(p.body))) mediaObserver.observe(open);
      bubble.append(open);
    } else if (p.kind === "file") {
      bubble.append(isVoiceMessage(p.body) && p.fileSize <= me.voiceFileBytes ? voiceMessage(p) : attachmentCard(p));
    }
    else {
      if (p.replyTo) bubble.append(node("small",t("personalInbox.routineReplyTo",{post:p.replyTo})));
      const text = node("pre", p.body);
      if (p.kind === "text" && /^> .+\n/.test(p.body)) {
        const offset = p.body.indexOf("\n");
        text.textContent = p.body.slice(offset + 1);
        text.prepend(node("span", p.body.slice(0, offset)));
        text.className = "quoted";
      }
      if (p.kind === "text" && /^(?:\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?\s*){1,3}$/u.test(p.body)) bubble.classList.add("emotes");
      if (p.kind === "skill") {
        const details = node("details", "");
        details.className = "shared-skill";
        const title = node("summary", skillTitle(p.body));
        title.prepend(icon("skill"));
        details.append(title, text);
        bubble.append(details);
      } else bubble.append(text);
      const request = !room?.encrypted && p.kind === "text" && !p.botName && !p.generatedReply && !p.exactReply && workRequest(p.body);
      if (request) {
        const reply = button(t(request.kind === "skill" ? "personalInbox.shareAsSkill" : "personalInbox.sharePlugin"),
          () => sharing.open(request.kind, request));
        reply.classList.add("share-inline");
        reply.prepend(icon(request.kind));
        bubble.append(reply);
      }
      const question=p.routineQuestion;
      if (question && question.expires>Date.now()) {
        nextExpiry = Math.min(nextExpiry,question.expires);
        const roomId=current;
        bubble.append(node("small",t("personalInbox.routineReplyTerms")));
        question.choices.forEach((choice,picked)=>{
          const action=button(choice,async()=>{
            if (roomId!==current || Date.now()>=question.expires) { renderPosts(); return; }
            await api("rooms/"+roomId+"/routine-questions",{action:"answer",id:question.id,owner:question.owner,post:p.seq,picked});
            await refresh();
          });
          action.disabled=question.picked!==null;
          bubble.append(action);
        });
      }
      const invitation = p.kind === "text" && URL.canParse(p.body) ? new URL(p.body) : null;
      const token = invitation?.origin === location.origin && new URLSearchParams(invitation.hash.slice(1)).get("join");
      if (token && /^[a-f0-9-]{36}$/.test(token)) bubble.append(button(t("personalInbox.openInvite"), () => {
        searchInvitation = false;
        joinToken = token; return showGroupInvitation();
      }));
    }
    if (p.kind === "task") {
      const save = button(t("personalInbox.acceptTask"), async () => {
        const owner = me?.id;
        if (!owner || !room || current !== room.id || !save.isConnected) return;
        await api("saved", { seq:p.seq, action:"save" });
        if (owner === me?.id && current === room.id) status(t("personalInbox.savedItem"));
      });
      bubble.append(save);
    }
    if (grouped && !type) {
      li.classList.add("continued");
      meta.className = "sr";
    }
    appendGroupAttribution(meta, account);
    bubble.title = meta.title;
    li.append(meta, bubble, label);
    const quoted = p.kind === "file" && stickerName(p.body) ? { body:t("personalInbox.stickers") } : p;
    actionsMenu.connect(li, p, emoji => tools.reply(quoted, emoji), !!removable, canUseSkill(p));
    previous = p;
    items.push(li);
  }
  for (const [seq, audio] of voicePlayers) if (!posts.some(post => post.seq === seq)) {
    audio.pause();
    voicePlayers.delete(seq);
  }
  updateRows(list, items);
  discardOldPreviews();
  actionsMenu.refresh();
  tools.refresh();
  if (focusIndex >= 0) {
    const row = list.querySelector('[data-seq="' + CSS.escape(focused.dataset.seq) + '"]');
    const target = row?.querySelectorAll(controls)[focusIndex];
    if (target?.tagName === active.tagName && (relabeling || target.textContent === active.textContent)) target.focus({preventScroll:true});
  }
  if (Number.isFinite(nextExpiry)) questionTimer = setTimeout(renderPosts, Math.max(0,nextExpiry-Date.now()));
  if (!items.length) {
    const empty = node("li", t("personalInbox.noMessages"));
    empty.className = "empty-posts";
    list.append(empty);
  }
}
function renderOutbox(scroll) {
  const queue = outbox.entries(current);
  const list = el("outbox");
  const signature = JSON.stringify([language, ...queue.map(item => [item.nonce, item.state])]);
  if (!scroll && list.dataset.view === signature) return;
  list.dataset.view = signature;
  const oldFocus = list.contains(document.activeElement) ? document.activeElement.dataset.action : null;
  const near = tools.nearEnd();
  list.replaceChildren(...queue.map(item => {
    const li = node("li", "");
    li.className = "message mine outgoing";
    li.dataset.state = item.state;
    const bubble = node("div", "");
    bubble.className = "bubble";
    const file = item.file;
    if (file) {
      const row = node("div", "");
      row.className = "file-row";
      const image = item.preview && !isVoiceMessage(file.name);
      const name = stickerName(file.name) ? t("personalInbox.stickers") : file.name;
      if (image) {
        row.className = stickerName(file.name) ? "sticker-card" : "photo-card";
        row.append(thumbnail(item.preview));
        row.firstChild.alt = name;
      } else row.append(icon("file"), fileDetails(name, file.size));
      bubble.append(row);
    } else bubble.append(node("pre", item.body));
    const footer = node("small", "");
    const state = item.state;
    const statusIcon = icon(({ waiting:"wait", held:"wait", sending:"sending", sent:"sent", failed:"error" })[state]);
    footer.append(statusIcon);
    if (state === "failed") {
      footer.className = "error-text";
      footer.append(node("span", t("personalInbox.notSent") + " · " + errorText(item.error)));
      for (const retry of [true, false]) {
        const text = t(retry ? "chat.retry" : "composer.failed.dismissAria");
        const room = current;
        const action = button(text, () => {
          if (current === room) outbox.resolve(room, item, retry);
        });
        action.dataset.action = item.nonce + (retry ? "-retry" : "-dismiss");
        action.setAttribute("aria-label", text);
        action.title = text;
        if (!retry) action.replaceChildren(icon("close"));
        footer.append(action);
      }
    } else if (state === "sending") {
      footer.append(t("personalInbox.sending"));
      const percent = node("span", item.percent ? item.percent + "%" : "");
      item.progress = value => {
        item.percent = value;
        percent.textContent = value ? value + "%" : "";
      };
      footer.append(percent);
    } else footer.append(t(state === "sent" ? "fileComments.sent" : "personalInbox.waiting"));
    li.append(bubble, footer);
    return li;
  }));
  if (oldFocus) list.querySelector('[data-action="' + CSS.escape(oldFocus) + '"]')?.focus({preventScroll:true});
  if (scroll || (queue.length && near)) tools.bottom();
}

function updateComposer() {
  const busy = Boolean(activeBatch);
  if (el("submit-post").classList.contains("busy") !== busy) {
    el("submit-post").replaceChildren(icon(busy ? "sending" : "send"));
  }
  el("submit-post").classList.toggle("busy", busy);
  tools.resizeDraft();
  el("draft").readOnly = busy;
  el("attach").disabled = (privacy.locked() && !privacy.files()) || el("compose").classList.contains("first-message") || busy || voice.active || el("compose").elements.kind.value !== "text";
  for (const kind of ["image", "skill", "plugin"]) el("attach-" + kind).disabled = el("attach").disabled;
  el("emoji-toggle").disabled = busy || voice.active;
  expressions.update();
  el("compose").elements.kind.disabled = busy || voice.active || attachments.length > 0;
  for (const action of el("attachments").querySelectorAll(".share-markdown")) action.disabled = busy || voice.active;
  for (const action of el("attachments").querySelectorAll(".voice-caption")) {
    action.disabled = busy || voice.active || Boolean(el("draft").value) || Boolean(senderBot) || attachments.length !== 1;
  }
  el("submit-post").disabled = busy || voice.active || (!el("draft").value.trim() && !attachments.length);
  el("compose").setAttribute("aria-busy", String(busy));
  const disableTwinControls = busy || voice.active || attachments.length > 0 || el("compose").elements.kind.value !== "text";
  el("ask-group-twin").disabled = disableTwinControls;
  el("mention-invite-group-twin").disabled = disableTwinControls;
  el("group-twin-choices").inert = disableTwinControls;
  voice.update();
}
function removeAttachment(item) {
  voice.removed(item.file);
  attachments = attachments.filter((entry) => entry !== item);
  releaseAttachment(item);
  renderAttachments();
}
function renderAttachments() {
  el("attachments").hidden = !attachments.length && !senderBot;
  el("attachments").replaceChildren(...attachments.map((item) => {
    const chip = node("div", "");
    chip.className = "file-chip";
    const remove = button(t("personalInbox.removeFile", { file: item.file.name }), () => removeAttachment(item));
    remove.setAttribute("aria-label", remove.textContent);
    remove.title = remove.textContent;
    remove.replaceChildren(icon("close"));
    remove.disabled = Boolean(activeBatch);
    if (isVoiceMessage(item.file.name)) {
      const player = item.player ??= voicePlayer(item.preview);
      player.setAttribute("aria-label", t("personalInbox.voiceMessage"));
      chip.append(player, remove);
      if (voice.canCaption(item.file)) {
        const action = node("button", t("personalInbox.caption"));
        action.type = "button";
        action.className = "voice-caption";
        action.onclick = () => { player.pause(); void voice.caption(item.file); };
        chip.append(action);
      }
    } else chip.append(item.preview ? thumbnail(item.preview) : fileIcon(icon("file"), item.file.name, item.file.size, item.file), fileDetails(stickerName(item.file.name) ? t("personalInbox.stickers") : item.file.name, item.file.size), remove);
    if (!privacy.locked() && !item.share && isMarkdown(item.file.name)) {
      const share = button(t("personalInbox.shareAsSkill"), () => shareMarkdown(item));
      share.classList.add("share-markdown");
      share.disabled = Boolean(activeBatch);
      chip.querySelector(".file-details").append(share);
    }
    return chip;
  }));
  if ((attachments.length && availableSenders.length) || senderBot) addFileSender();
  composeLabels();
}

function selectSender(id) {
  const next = availableSenders.find(bot => bot.id === id);
  voice.changingSender(senderBot, next);
  senderBot = next;
}
function addFileSender() {
  const { select, wrapper } = inboxSelect();
  const label = t("personalInbox.sendAs");
  select.id = "file-sender";
  select.setAttribute("aria-label", label);
  select.disabled = !!activeBatch;
  select.add(new Option(label + " · " + t("personalInbox.you"), ""));
  for (const bot of availableSenders) select.add(new Option(label + " · " + botAddress(bot, availableSenders),bot.id));
  if (senderBot && !availableSenders.some(bot=>bot.id===senderBot.id)) {
    select.add(new Option(senderBot.name + " · " + t("personalInbox.unavailable"),senderBot.id));
  }
  select.value = senderBot?.id || "";
  select.onchange = () => {
    selectSender(select.value);
    if (!attachments.length && !senderBot) renderAttachments();
    else composeLabels();
  };
  el("attachments").prepend(wrapper);
}
function filePreview(file) {
  return isVoiceMessage(file.name) || (canPreview(file.name) && /^image\/(png|jpeg|gif|webp)$/.test(file.type))
    ? URL.createObjectURL(file) : null;
}
function stageFiles(files, work = new Map()) {
  if (!files.length || !current || !me || el("conversation").hidden || el("compose").hidden || activeBatch || el("attach").disabled) return;
  status("");
  for (const file of files) {
    const kind = work.get(file);
    if (privacy.locked() && (kind || !privacy.files())) {
      fail(Error("attachment_blocked")); continue;
    }
    if (!kind && me.attachmentExtensions && !me.attachmentExtensions.includes(file.name.split(".").at(-1).toLowerCase())) {
      fail(Error("attachment_blocked"));
      continue;
    }
    if (!file.size || file.size > (privacy.maxBytes() ?? me.maxFileBytes)) {
      fail(Error(file.size ? "request_too_large" : "empty_file"));
      continue;
    }
    const nonce = crypto.randomUUID();
    if (!privacy.locked()) try { window.startupbotInboxFiles?.track(file, nonce); } catch {}
    const share = kind && {kind, afterSeq:rooms.find(r => r.id === current).afterSeq};
    attachments.push({file, nonce, preview:filePreview(file), share});
  }
  renderAttachments();
}
for (const [action, id] of [["attach","files"], ["attach-image","photos"]]) {
  const input = el(id);
  el(action).onclick = () => {
    const room = current, account = me?.id;
    input.onchange = () => {
      if (room === current && account === me?.id && !el("conversation").hidden) stageFiles([...input.files]);
      input.value = "";
    };
    input.click();
  };
}
el("draft").oninput = updateComposer;
el("submit-post").addEventListener("pointerdown", event => {
  if (document.activeElement === el("draft")) event.preventDefault();
});
el("compose").onpaste = (event) => {
  if (event.clipboardData.files.length && !el("attach").disabled) {
    event.preventDefault();
    stageFiles(Array.from(event.clipboardData.files));
  }
};
for (const name of ["dragover","drop"]) el("room").addEventListener(name,(event) => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  if (event.type === "drop" && !el("conversation").hidden) stageFiles(Array.from(event.dataTransfer.files));
});
async function loadOlder() {
  if (!posts.length) return;
  const id = current,
    first = posts[0].seq;
  const page = await api("rooms/" + id + "?before=" + first);
  if (current===id) await privacy.decrypt(page.posts);
  if (current !== id || posts[0]?.seq !== first) return;
  const history = el("history");
  const height = history.scrollHeight, top = history.scrollTop;
  readingOlder = true;
  posts = [...page.posts, ...posts];
  renderPosts();
  el("older").hidden = !page.more;
  history.scrollTop = top + history.scrollHeight - height;
  return page.posts;
}
el("older").onclick = run(async () => { await loadOlder(); await refresh(); });
async function openSavedSkill(params) {
  const seq = Number(params.get("shareSkill"));
  params.delete("shareSkill");
  history.replaceState(null, "", location.pathname + location.search);
  if (!Number.isSafeInteger(seq) || seq <= 0) return;
  await showSaved(seq);
}
async function showSaved(shareSeq) {
  saveDraft();
  clearRoom();
  viewingSaved = true;
  document.body.dataset.thread = "open";
  el("room").hidden = true;
  el("saved").hidden = false;
  el("saved-list").replaceChildren();
  const version = revision,
    { saved, owner } = await api(Number.isSafeInteger(shareSeq) ? "saved?kind=skill&summary=1&seq=" + shareSeq : "saved?summary=1");
  if (!viewingSaved || !me || version !== revision) return;
  if (Number.isSafeInteger(shareSeq) && owner !== me.id) throw Error("unavailable");
  let requested;
  const shareCopy = (p, row) => button(t("chat.preview.share"), () => actionsMenu.shareSaved(p, row));
  const removeCopy = p => button(t("personalInbox.deleteCopy"), async () => {
    await api("saved", { seq: p.seq, action: "delete" });
    await showSaved();
  });
  el("saved-list").replaceChildren(
    ...saved.filter(p => p.kind === "skill").map(p => {
      const item = node("article", "");
      if (p.seq === shareSeq) requested = { post:p, row:item };
      const details = node("details", "");
      const preview = node("pre", p.body);
      details.append(node("summary", skillTitle(p.body)), preview);
      if (p.truncated) details.ontoggle = run(async () => {
        if (!details.open || !details.isConnected || preview.hasAttribute("aria-busy")) return;
        preview.setAttribute("aria-busy", "true");
        try {
          const result = await api("saved?kind=skill&seq=" + p.seq);
          if (!details.isConnected || result.owner !== me?.id) return;
          if (!result.saved.length) throw Error("unavailable");
          preview.textContent = result.saved[0].body;
          details.ontoggle = null;
        } finally { preview.removeAttribute("aria-busy"); }
      });
      const link = requestDownload("SKILL.md", "/api/saved/" + p.seq + "/download");
      link.className = "ui-button";
      link.textContent = t("personalInbox.downloadSkill");
      item.append(details, shareCopy(p, item), link, removeCopy(p));
      return item;
    }),
    ...(saved.some(p => p.kind === "task") ? [node("h3", t("personalInbox.taskBody"))] : []),
    ...saved.filter(p => p.kind === "task").map((p) => {
      const item = document.createElement("article");
      item.append(
        node("small", p.done ? t("personalInbox.completedTask") : t("personalInbox.receivedTask")),
        node("pre", p.body),
      );
      if (!p.done)
        item.append(
          button(t("personalInbox.complete"), async () => {
            await api("saved", { seq: p.seq, action: "done" });
            await showSaved();
          }),
        );
      item.append(shareCopy(p, item), removeCopy(p));
      return item;
    }),
  );
  if (requested) actionsMenu.shareSaved(requested.post, requested.row);
  else if (Number.isSafeInteger(shareSeq)) status(t("personalInbox.unavailable"), true);
  if (!saved.length) el("saved-list").append(node("p", t("personalInbox.noSaved")));
}
el("open-saved").onclick = run(showSaved);
const showBlocked = blockedPeopleSync({
  current: () => me,
  open: () => el("blocked").open,
  read: () => api("blocks", undefined, AbortSignal.timeout?.(15000)),
  render: renderBlocked,
});
function renderBlocked(people) {
  el("blocked-list").replaceChildren(
    ...people.map((p) => {
      const li = node("li", p.email);
      li.append(
        button(t("personalInbox.unblock"), async () => {
          await api("blocks", { person: p.id });
          await showBlocked();
        }),
      );
      return li;
    }),
  );
  if (!people.length) el("blocked-list").append(node("li", t("personalInbox.noBlocks")));
}
el("blocked").ontoggle = run(async () => {
  if (el("blocked").open && me) await showBlocked();
});

let signalSocket;
let reconnectTimer;
let reconnectDelay = 1000;
let pendingSignal = false;
function disconnectSignals() {
  clearTimeout(reconnectTimer);
  pendingSignal = false;
  const socket = signalSocket;
  signalSocket = null;
  socket?.close();
}
function connectSignals() {
  if (typeof WebSocket === "undefined" || !me?.signals || me.usernameRequired || (document.hidden && !alerts.enabled()) || signalSocket) return;
  const url = new URL("/api/events", location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url);
  signalSocket = socket;
  socket.onopen = () => {
    if (signalSocket !== socket) return;
    reconnectDelay = 1000;
    pendingSignal = true;
    pollRooms(true);
  };
  socket.onmessage = (event) => {
    if (signalSocket !== socket || event.data !== "changed") return;
    pendingSignal = true;
    pollRooms(true);
  };
  socket.onclose = () => {
    if (signalSocket !== socket) return;
    signalSocket = null;
    reconnectTimer = setTimeout(connectSignals, reconnectDelay);
    reconnectDelay = Math.min(30000, reconnectDelay * 2);
  };
}
let lastPollAt = 0, checkingUsername = false;
async function pollUsernameSetup() {
  const owner = me;
  checkingUsername = true;
  try {
    const profile = await api("me");
    if (me === owner && profile.id === owner.id && !profile.usernameRequired) await start(profile);
  } catch (error) {
    if (me?.id === owner.id && !me.usernameRequired) fail(error);
  } finally { checkingUsername = false; }
}
async function pollRooms(immediate = false) {
  if (refreshes || checkingUsername || !me || (viewingSaved && !el("blocked").open) || (document.hidden && !alerts.enabled())) return;
  const now = Date.now();
  const interval = signalSocket && signalSocket.readyState === WebSocket.OPEN ? 15000 : current && now - lastActivity < 60_000 ? 2500 : 5000;
  if (!immediate && !pendingSignal && now - lastPollAt < interval) return;
  pendingSignal = false;
  lastPollAt = now;
  if (me.usernameRequired) return pollUsernameSetup();
  const owner = me, expectedRevision = viewingSaved ? revision : revision + 1;
  try {
    if (!viewingSaved) await refresh(true);
    if (owner === me) await showBlocked();
  } catch (error) {
    if (error.message === "unauthorized" && !me) fail(error);
    else if (owner === me && revision === expectedRevision) backgroundReadFailed(error);
  }
}
let displayedCalendar = deviceCalendar();
function refreshLocalTimes() {
  if (!me || !roomsLoaded || document.hidden) return;
  const calendar = deviceCalendar();
  if (calendar === displayedCalendar) return;
  displayedCalendar = calendar;
  renderRooms();
  for (const time of el("rooms").querySelectorAll("[data-match] time[datetime]"))
    time.textContent = roomTime(new Date(time.dateTime), language, calendar, mobile);
  if (current && el("posts").querySelector("li[data-seq]")) renderPosts();
}
window.addEventListener("focus", refreshLocalTimes);
document.addEventListener("visibilitychange", refreshLocalTimes);
setInterval(refreshLocalTimes, 30000);
setInterval(pollRooms, 500);
window.addEventListener("offline", () => {
  disconnectSignals();
  if (me && !viewingSaved && !me.usernameRequired) notices.reconnecting(t("browser.panel.reconnecting"));
});
window.addEventListener("online", () => {
  if (!el("startup-retry").hidden) { void openInbox(); return; }
  if (!me || document.hidden) return;
  pendingSignal = true;
  connectSignals();
  void pollRooms(true).then(() => outbox.resume());
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (!alerts.enabled()) disconnectSignals();
  } else if (!el("startup-retry").hidden && navigator.onLine) void openInbox();
  else {
    connectSignals();
    lastActivity = Date.now();
    pollRooms(true);
  }
});
function chooseLanguage(tag) {
  setLanguage(tag);
  el("filter").placeholder = t("personalInbox.searchHint");
  el("filter").setAttribute("aria-label", t("personalInbox.searchHint"));
  tools.resizeDraft(true);
  preferences.localize();
  expressions.close();
  el("mail-lang").value = language;
  createLabels();
  composeLabels();
  updateEmailControls();
  if (emailOperation === "send") {
    status(t("personalInbox.sending"));
  } else if (!el("verify").hidden) {
    status(t("personalInbox.checkMail", { email: loginEmail }));
  }
  if (accountOnly) {
    document.title = t("personalInbox.account");
    document.querySelector("header strong").textContent = document.title;
  }
}
for (const [tag, label] of Object.entries(languageNames)) el("mail-lang").add(new Option(label, tag));
for (const field of document.querySelectorAll('select[name="locale"]')) {
  for (const [tag, label] of Object.entries(invitationLanguages)) field.add(new Option(label, tag, tag === "en", tag === "en"));
}
chooseLanguage(language);
el("mail-lang").closest("label").hidden = !el("desktop-back").hidden;
let savingLanguage = Promise.resolve();
function changeInboxLanguage(tag) {
  chooseLanguage(tag);
  const selected = language;
  const url = new URL(location.href);
  url.searchParams.set("lang", selected);
  history.replaceState(null, "", url);
  renderAttachments();
  if (joinToken) void showGroupInvitation().catch(fail);
  if (!me || me.usernameRequired) return;
  const account = me.id;
  savingLanguage = savingLanguage.then(async () => {
    if (me?.id !== account) return;
    await api("language", {locale:selected});
    if (me?.id === account && language === selected) await (viewingSaved ? showSaved() : refresh());
  }).catch(fail);
}
el("mail-lang").onchange = () => {
  pickedLanguage = !me;
  changeInboxLanguage(el("mail-lang").value);
};
const stopParams = new URLSearchParams(location.hash.slice(1));
if (stopParams.has("stop")) {
  const token = stopParams.get("stop");
  history.replaceState(null, "", location.pathname);
  el("startup-shell").hidden = true;
  el("stop-mail").hidden = false;
  el("stop-button").textContent = t("personalInbox.stopMail");
  el("stop-button").onclick = run(async () => {
    await api("stop-invitations", { token });
    el("stop-button").hidden = true;
    el("stop-result").textContent = t("personalInbox.mailStopped");
  });
} else
  void openInbox();

async function openInbox() {
  const retry = el("startup-retry");
  if (retry.disabled) return;
  retry.disabled = true;
  if (!retry.hidden) {
    status("");
    el("startup-shell").hidden = false;
    retry.hidden = true;
  }
  try {
    await start();
  } catch (error) {
    if (error.message === "unauthorized" && !me) {
      retry.hidden = true;
      if (joinToken) void showGroupInvitation();
    } else if (!me && el("signin").hidden) {
      status(t("personalInbox.exactUnavailable"), true);
      retry.hidden = false;
    } else {
      if (el("inbox").hidden) fail(error);
      else backgroundReadFailed(error);
    }
  } finally {
    el("startup-shell").hidden = true;
    retry.disabled = false;
  }
}
el("startup-retry").onclick = openInbox;

window.addEventListener("inbox-language", event => {
  if (typeof event.detail === "string") changeInboxLanguage(event.detail);
});
window.addEventListener("inbox-bots-changed", () => void refresh().catch(fail));
window.addEventListener("inbox-bots-empty", () => status(t("personalInbox.botNone"),true));
window.addEventListener("inbox-bots-error", () => status(t("personalInbox.unavailable"),true));
