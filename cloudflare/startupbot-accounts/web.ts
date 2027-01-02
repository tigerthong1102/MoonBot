import { browserSignIn } from "./browser-signin.ts";
import brandMark from "../control-plane/src/inbox-logo.json" with { type: "json" };
import invitations from "../../shared/friend-invites/invitations.json" with { type: "json" };
import dashboardText from "../../shared/friend-invites/referral-dashboard.json" with { type: "json" };
import { referralPanel, referralStyles } from "./referral-panel.ts";
import referralText from "./referral-text.json" with { type: "json" };

const styles = `
:root {
  color-scheme: light dark;
  --bg: #f8faff;
  --panel: #fff;
  --ink: #0a112b;
  --muted: #465370;
  --line: #d6deef;
  --accent: #354bae;
  --soft: #edf1ff;
  --danger: #a02b37;
  --focus: #3656cf;
  --action: #345bd8;
  --control-line: #7986a2;
  --confirmed: #146447;
  --confirmed-bg: #e2f6ed;
  --detail: 0.875rem;
  --content: 1rem;
  --title: 1.0625rem;
  --control: 3rem;
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font:
    400 var(--content)/1.5
    -apple-system,
    BlinkMacSystemFont,
    "Segoe UI",
    Arial,
    sans-serif;
}
button,
input {
  font: inherit;
}
button {
  min-height:44px;
  max-width:100%;
  overflow-wrap:anywhere;
  cursor: pointer;
}
button:disabled {
  opacity: 0.55;
  cursor: wait;
}
button:focus-visible,
input:focus-visible,
a:focus-visible {
  outline: 3px solid var(--focus);
  outline-offset: 3px;
}
header {
  max-width: 1000px;
  min-height:68px;
  flex-wrap:wrap;
  margin: auto;
  padding: 12px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 13px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 1.2rem;
  font-weight: 650;
  letter-spacing: -0.04em;
}
.mark {
  width:42px;
  height:42px;
  border-radius:12px;
}
.lang {
  margin-inline-start:auto;
  white-space:nowrap;
}
.lang,
.quiet {
  border: 0;
  background: transparent;
  color: var(--muted);
  padding: 8px 12px;
  border-radius: 99px;
  font-weight: 500;
}
.lang:hover,
.quiet:hover {
  background: var(--soft);
  color: var(--ink);
}
main {
  max-width: 492px;
  margin: 24px auto 48px;
  padding: 0 16px;
}
.intro {
  margin: 0 4px 21px;
}
h1,
h2,
p {
  margin: 0;
}
h1 {
  font-size: clamp(1.4rem,4vw,1.7rem);
  line-height: 1.2;
  font-weight: 600;
  letter-spacing: -0.035em;
  margin: 6px 0;
}
h2 {
  font-size: var(--title);
  font-weight: 600;
  letter-spacing: -0.01em;
}
.muted {
  color: var(--muted);
}
.panel {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 18px;
  padding: 21px;
  box-shadow:0 12px 40px #12285b08;
  overflow-wrap: anywhere;
}
.stack,
form {
  display: grid;
  grid-template-columns:minmax(0,1fr);
  gap: 16px;
}
.field {
  display: grid;
  gap: 5px;
  font-weight: 500;
  font-size: var(--content);
}
input {
  width: 100%;
  min-width: 0;
  border: 1px solid var(--control-line);
  border-radius: 12px;
  background: var(--panel);
  color: var(--ink);
  padding: 11px 12px;
  min-height: var(--control);
  font-size: max(16px, var(--content));
}
.invitation-field {
  color:var(--muted); font-size:var(--detail); font-weight:400; gap:6px;
}
.invitation-field input { min-height:44px; padding-block:9px; }
.invitation-field input:not(:focus) { background:var(--bg); color:var(--muted) }
.invitation-field input[readonly] {
  font-weight:500; color:var(--muted); border-color:var(--line);
  background:var(--bg); cursor:text;
}
.invitation-field:has([readonly]) span { display:flex; align-items:center; gap:7px }
.invitation-field:has([readonly]) span::before {
  content:""; box-sizing:border-box; flex:none; width:11px; height:9px; margin-top:3px;
  border:1.4px solid currentColor; border-radius:2px;
  box-shadow:0 -4px 0 -2px var(--panel), 0 -4px 0 -0.7px currentColor;
}
#invite-notice { font-size:var(--detail); line-height:1.5; margin-top:-7px }
.terms {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  cursor: pointer;
  font-size: var(--content);
}
.terms input {
  flex: 0 0 20px;
  min-height: 20px;
  height: 20px;
  padding: 0;
  margin: 0;
  accent-color: var(--action);
}
.legal {
  display: flex;
  gap: 13px;
  flex-wrap: wrap;
}
.legal a {
  color: var(--accent);
  min-height:44px;
  padding-block: 11px;
}
input:focus {
  border-color: var(--focus);
}
.primary,
.secondary {
  min-height: 44px;
  padding: 10px 16px;
  border-radius: 12px;
  font-weight: 600;
}
.primary {
  min-height: var(--control);
  background:linear-gradient(110deg,#3263dc,#6b47eb);
  color: white;
  border: 0;
}
.primary:hover {
  filter: brightness(0.93);
}
.secondary {
  background: var(--panel);
  border: 1px solid color-mix(in srgb,var(--control-line) 68%,var(--line));
  color: var(--ink);
}
a.secondary {
  display: block;
  text-align: center;
  text-decoration: none;
  overflow-wrap: anywhere;
}
a.secondary:hover { background: var(--soft); }
.actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.links {
  display: flex;
  justify-content: space-between;
  gap: 4px;
  flex-wrap: wrap;
}
.notice {
  background: var(--soft);
  border-radius: 12px;
  padding: 12px;
  color: var(--ink);
  font-size: var(--content);
}
.error {
  color: var(--danger);
}
#status:empty {
  display: none;
}
#status {
  margin: 0 0 12px;
}
.row {
  border-top: 1px solid var(--line);
  padding: 12px 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.section {
  display: grid;
  gap: 8px;
}
.mono {
  font:
    600 22px/1.4 ui-monospace,
    monospace;
  letter-spacing: 0.08em;
  overflow-wrap: anywhere;
}
.danger {
  color: var(--danger);
}
.secret {
  user-select: all;
  overflow-wrap: anywhere;
}
.auth-qr {
  display:block;
  margin-inline:auto;
  width:100%;
  max-width:204px;
  height:auto;
  aspect-ratio:1;
  background:white;
  image-rendering:pixelated;
  user-select:none;
}
.auth-qr[hidden] { display:none }
body:is([data-view="factor"],[data-view="codes"]) .intro {
  position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%);
}
body:is([data-view="factor"],[data-view="codes"]) main { margin-block:10px 16px }
.setup-grid {
  display:grid;
  grid-template-columns:minmax(0,1.18fr) minmax(0,1fr);
  align-items:center;
  gap:12px;
}
.qr-save { display:grid; gap:6px; font-size:var(--detail); line-height:1.35 }
.qr-save :is(a,button) { padding:9px 5px; min-height:44px; display:grid; place-items:center; font-weight:600 }
.qr-save .secondary, .copy-recovery { color:var(--accent) }
.qr-save .copy-key { color:var(--accent); background:var(--soft); border:1px solid transparent; border-radius:12px }
.qr-save .copy-key.copy-ok, .copy-recovery.copy-ok { background:var(--confirmed-bg); color:var(--confirmed) }
.setup-grid:has(img[hidden]) { grid-template-columns:1fr }
.setup-panel > .muted { margin-top:-5px }
.setup-panel form { grid-template-columns:minmax(0,1.35fr) minmax(0,1fr); gap:12px }
.setup-panel form > :not(.field) { grid-column:1/-1 }
.setup-panel .field { grid-template-columns:minmax(0,1fr); align-content:end }
.setup-panel .field input[name=code] { font-variant-numeric:tabular-nums; letter-spacing:.1em }
.setup-panel .field input[name=code]::placeholder { letter-spacing:normal }
.setup-panel, .codes-panel { gap:12px; line-height:1.4 }
.setup-panel .notice, .codes-panel .notice { font-size:var(--detail); padding:10px 12px }
.setup-panel .secret { font:500 1rem/1.5 ui-monospace,monospace; letter-spacing:.02em; color:var(--ink); background:var(--bg); padding:10px; border-radius:10px }
.copy-hint { font-size:var(--detail); color:var(--muted) }
.copy-hint:empty { display:none }
.staff-overview { color:var(--accent); font-weight:600; padding-block:10px; min-height:44px; justify-self:start }
.staff-overview::after { content:" ↗" }
.staff-time { color:var(--accent); font-variant-numeric:tabular-nums; font-weight:600; white-space:nowrap; margin-inline-start:8px }
[dir=rtl] .staff-time { margin-left:0; margin-right:8px }
.staff-time.expired { color:var(--danger) }
.staff-pair input { letter-spacing:.18em; font-variant-numeric:tabular-nums }
.staff-pair .field>span { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:4px }
.staff-send { font-size:14px; min-height:48px; width:auto; padding:8px 14px; line-height:1.25 }
.ref-methods { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,7rem),1fr)); gap:4px; background:var(--soft); padding:4px; border-radius:15px }
.ref-methods button { padding:9px; min-height:44px; font-size:var(--detail); background:none; border:none; border-radius:12px; color:var(--muted); line-height:1.3 }
.ref-methods button[aria-pressed=true] { background:var(--panel); color:var(--accent); box-shadow:0 1px 5px #07113c19 }
.ref-hint { color:var(--muted); font-size:var(--detail); line-height:1.45; margin:0 }
.ref-email-row { display:flex; align-items:end; gap:10px; flex-wrap:wrap }
.ref-email-row .field { flex:1 1 145px; min-width:0 }
.ref-email-row .staff-send { flex:1 0 max-content; max-width:100% }
.ref-email-row .staff-send:not(:disabled) { background:var(--accent); color:var(--panel); border-color:transparent }
body[data-view="challengeTotp"] input[inputmode="numeric"] { font-variant-numeric:tabular-nums; letter-spacing:.13em }
.ref-email-row[hidden],.ref-hint[hidden],.ref-methods ~ [hidden],.ref-email-row .staff-send[hidden] { display:none }
@media (max-width:540px) {
  body[data-view="staffLogin"] .panel, body[data-view="challengeTotp"] .panel:has(.staff-pair) { padding:16px; gap:12px }
  .staff-pair { gap:12px }
  .staff-pair input { min-height:44px; padding-block:10px; font-size:16px }
}
.save-check { border:0; padding:0; margin:0; min-width:0 }
.save-check legend { font-size:var(--content); padding:0; font-weight:600 }
.save-check .terms input { accent-color:#14804a }
.save-check .terms:has(input:checked) { color:var(--confirmed); font-weight:600 }
.save-check:has(input:not(:checked)) + button:disabled { cursor:not-allowed }
.recovery-list { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,142px),1fr)); gap:10px }
.recovery-list .mono { font-size:1rem; text-align:center; padding:8px; border:1px solid var(--line); border-radius:10px }
@media(max-width:540px), (max-height:780px) {
  body:is([data-view="factor"],[data-view="codes"]) { --control:44px; --content:.9375rem }
  body:is([data-view="factor"],[data-view="codes"]) header { min-height:50px; padding:3px 12px }
  body:is([data-view="factor"],[data-view="codes"]) .mark { width:32px; height:32px }
  body:is([data-view="factor"],[data-view="codes"]) main { padding-inline:10px; margin-block:4px 8px }
  .panel:is(.setup-panel,.codes-panel) { padding:14px; gap:9px; border-radius:16px }
  .setup-panel .muted, .setup-panel .field, .save-check :is(legend,.terms) { font-size:var(--detail) }
  .setup-panel form { gap:9px }
  .setup-panel input:not([type=checkbox]) { padding:8px 9px }
  .setup-grid { gap:8px; grid-template-columns:minmax(0,1.18fr) minmax(0,1fr) }
  .auth-qr { max-width:180px }
  .recovery-list { grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px }
  .recovery-list .mono { font-size:clamp(.75rem,3.65vw,1rem); padding:9px 2px; letter-spacing:0 }
}
@media (max-width:359px), (max-height:680px) {
  .panel:is(.setup-panel,.codes-panel) { padding:10px; gap:7px }
  .setup-panel .notice { padding:7px 9px }
  .setup-panel .field { gap:3px }
  .setup-panel form, .qr-save { gap:5px }
  .auth-qr { max-width:150px }
  .setup-panel .primary { font-size:var(--detail) }
  .setup-panel .notice, .setup-panel .muted, .save-check legend { line-height:1.3 }
  .setup-panel .qr-save { font-size:.8125rem }
}
@media(max-height:610px) and (min-width:301px) {
  body[data-view="factor"] main { margin-block:0 }
  .panel.setup-panel { padding:8px 10px; gap:5px }
  .setup-panel > .muted { margin-top:0 }
  .setup-panel .notice { padding:5px 8px }
  .setup-panel .auth-qr { max-width:143px }
  .setup-panel > .quiet { font-size:var(--detail) }
}
@media (max-width:300px) {
  .setup-grid, .setup-panel form, .recovery-list { grid-template-columns:minmax(0,1fr) }
}
.divider {
  border-top: 1px solid var(--line);
  margin: 4px 0;
}
.password-guidance {
  display: grid;
  gap: 4px;
  font-size: var(--detail);
}
.password-guidance meter {
  width: 100%;
  height: 8px;
  accent-color: var(--action);
}
@media (min-width: 700px) {
  main {
    margin-top: clamp(34px,6vh,64px);
  }
  .panel {
    padding: 28px;
  }
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #040615;
    --panel: #0d1126;
    --ink: #fafaff;
    --muted: #b8c0d9;
    --line: #303753;
    --accent: #9bb9ff;
    --soft: #1b2548;
    --danger: #ffabb3;
    --focus: #91a7ff;
    --control-line: #7381a4;
    --confirmed: #86e8be;
    --confirmed-bg: #10372f;
  }
}
@media (prefers-reduced-motion: reduce) {
  * {
    scroll-behavior: auto !important;
  }
}
` + referralStyles;

const refCopy = JSON.stringify(Object.fromEntries(Object.entries(dashboardText)
  .map(([id, text]) => [id, [text.dashboard, text.notice]]))).replaceAll("<", "\\u003c");
const refLabels = JSON.stringify(Object.fromEntries(Object.entries(referralText)
  .map(([id, text]) => [id, [text.refLabel, text.lockedLabel]]))).replaceAll("<", "\\u003c");
type PortalPage = {script:string;styles:string};
const script = (extension?:PortalPage) => String.raw`
const root = document.getElementById("content"),
  status = document.getElementById("status"),
  heading = document.getElementById("heading"),
  subtitle = document.getElementById("subtitle"),
  langButton = document.getElementById("language");
let lang = navigator.language.toLowerCase().startsWith("vi") ? "vi" : "en";
let returnPage = "";
let page = "login",
  email = "",
  challenge = "",
  user = null,
  security = {},
  setup = null,
  recoveryCodes = [];
const refLabels = ${refLabels};
const invitation = new URLSearchParams(location.hash.slice(1));
const refCopy = ${refCopy};
${extension?.script ?? "const portal=null, staffConsole=false;"}
const inviteAliases = ${JSON.stringify(Object.fromEntries(invitations.flatMap(({id,tag,aliases})=>
  [id,tag,...aliases].map(name=>[name.toLowerCase(),id])))).replaceAll("<", "\\u003c")};
function invitationLanguage() {
  const explicit = invitation.get("lang");
  if (Object.hasOwn(refLabels,explicit)) return explicit;
  const parts = navigator.language.toLowerCase().replaceAll("_","-").split("-");
  while (parts.length) {
    const tag = parts.join("-");
    if (Object.hasOwn(inviteAliases,tag)) return inviteAliases[tag];
    parts.pop();
  }
  return lang;
}
const dashboardLanguages = ${JSON.stringify(invitations.map(({id,native,tag})=>[id,native,tag])).replaceAll("<", "\\u003c")};
const savedRoute = !portal && !location.hash ? history.state : null;
const overviewRequested = savedRoute?.overview === true || invitation.get("view") === "overview";
let referralLocale = portal?.lang || invitation.get("referrals") || savedRoute?.referrals;
if (typeof referralLocale !== "string" || !Object.hasOwn(refCopy,referralLocale) || (!portal && (invitation.has("code") || invitation.has("ref")))) referralLocale = "";
if (referralLocale) {
  returnPage = "referrals";
  if (["vi","en"].includes(referralLocale)) lang=referralLocale;
}
const pendingInvite = "startupbot.pending-invitation";
const validRef = value => typeof value === "string" && /^(?:[A-Z][A-Z0-9]{8}[0-9]|[a-f0-9]{24})$/.test(value);
const normalizeRef = raw => {
  const value = (raw || "").trim();
  return value.length === 10 ? value.toUpperCase() : value.toLowerCase();
};
let ref = "", lockedRef = "", refExpires = 0;
function rememberRef(value) {
  const next = validRef(value) ? value : "";
  if (ref !== next) refExpires = next ? Date.now() + 30 * 60 * 1000 : 0;
  ref = next;
  try {
    if (!ref) sessionStorage.removeItem(pendingInvite);
    else sessionStorage.setItem(pendingInvite, JSON.stringify({
      ref, locked: !!lockedRef, locale: invitation.get("lang"), expires: refExpires,
    }));
  } catch {}
}
if (location.hash) {
  const linked = invitation.get("ref");
  lockedRef = !invitation.has("code") && validRef(linked) ? linked : "";
  rememberRef(lockedRef);
} else {
  try {
    const saved = JSON.parse(sessionStorage.getItem(pendingInvite) || "null");
    if (validRef(saved?.ref) && Number.isFinite(saved.expires) && saved.expires > Date.now()) {
      ref = saved.ref;
      refExpires = saved.expires;
      if (saved.locked !== false) lockedRef = ref;
      if (Object.hasOwn(refLabels, saved.locale)) invitation.set("lang", saved.locale);
    } else rememberRef("");
  } catch { rememberRef(""); }
}
if (ref) {
  page = "signup";
  const requested = invitation.get("lang");
  if (requested === "vi" || requested === "en") lang = requested;
}
const fragmentCode =
  new URLSearchParams(location.hash.slice(1)).get("code") || "";
const deviceStorageKey = "startupbot.pending-device";
const deviceLifetime = 10 * 60 * 1000;
let deviceCode = "";
let deviceExpired = false;
function clearDevice() {
  deviceCode = "";
  try { sessionStorage.removeItem(deviceStorageKey); } catch {}
}
try {
  if (location.hash) {
    clearDevice();
    if (/^[A-F0-9]{10}$/.test(fragmentCode)) {
      deviceCode = fragmentCode;
      sessionStorage.setItem(deviceStorageKey, JSON.stringify({ code: deviceCode, expires: Date.now() + deviceLifetime }));
    }
  } else {
    const saved = JSON.parse(sessionStorage.getItem(deviceStorageKey) || "null");
    if (saved && /^[A-F0-9]{10}$/.test(saved.code) && Number.isFinite(saved.expires)) {
      if (saved.expires > Date.now()) deviceCode = saved.code;
      else { deviceExpired = true; clearDevice(); }
    } else if (saved) clearDevice();
  }
} catch {}
${browserSignIn}
const webReady = portal ? Promise.resolve() : beginWebLogin();
function keepReferralRoute() {
  const route = referralLocale && !portal ? {referrals:referralLocale, overview:overviewRequested} : null;
  history.replaceState(route, "", location.pathname + location.search);
}
if (location.hash) keepReferralRoute();
const t = (en, vi) => (lang === "vi" ? vi : en);
const el = (tag, txt, cls) => {
  const n = document.createElement(tag);
  if (txt !== undefined) n.textContent = txt;
  if (cls) n.className = cls;
  return n;
};
function add(parent, ...nodes) {
  parent.append(...nodes);
  return parent;
}
function button(label, fn, cls = "secondary") {
  const b = el("button", label, cls);
  b.type = "button";
  b.onclick = fn;
  return b;
}
// Keep enrollment material out of URLs and storage. Write only on an explicit tap.
function copySecret(label, kind, text, reveal, hint) {
  let reset;
  const copy=button(label,async ()=>{
    if (!copy.isConnected || root.hidden || document.hidden || factorPending) return;
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(text());
      if (!copy.isConnected) return;
      hint.textContent="";
      copy.textContent=t("Copied","Đã sao chép");
      copy.classList.add("copy-ok");
      reset=setTimeout(()=>{ copy.textContent=label; copy.classList.remove("copy-ok"); },2500);
    } catch {
      if (!copy.isConnected || root.hidden || document.hidden) return;
      copy.textContent=label;
      copy.classList.remove("copy-ok");
      reveal();
      hint.textContent=t("Select the text and copy it manually.","Chọn văn bản và sao chép thủ công.");
    }
  },kind);
  copy.setAttribute("aria-live","polite");
  return copy;
}
let viewEpoch = 0;
const staleOperation = new Error("Stale view");
function current(epoch) {
  if (epoch !== viewEpoch) throw staleOperation;
}
function go(next) {
  if (next === "signup" && lockedRef) rememberRef(lockedRef);
  if (next !== "signup" && next !== "signupCode" && !lockedRef) rememberRef("");
  viewEpoch++;
  page = next;
  status.textContent = "";
  render();
}
function field(form, label, name, type = "text", opts = {}) {
  const wrap = el("label", undefined, "field");
  const input = el("input");
  input.name = name;
  input.type = type;
  input.required = opts.required !== false;
  input.dir = "auto";
  for (const [k, v] of Object.entries(opts)) {
    if (k !== "required") input.setAttribute(k, v);
  }
  add(wrap, el("span", label), input);
  form.append(wrap);
  return input;
}
function emailField(f) {
  const i = field(f, t("Email address", "Địa chỉ email"), "email", "email", {
    autocomplete: "email",
    maxlength: "254",
  });
  i.value = email;
}
function passwordMeetsPolicy(value) {
  const normalized = value.normalize("NFKC");
  const compact = normalized.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const local = (user?.email || email).split("@")[0].toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return Array.from(normalized).length >= 15 && value.length <= 128 && !!compact &&
    compact !== local &&
    !/^(?:password|passw0rd|qwerty|letmein|welcome|admin|iloveyou|startupbot|matkhau|abc|1234567890?)[0-9]*$/u.test(compact) &&
    !/^(?:1234567890|abcdefghijklmnopqrstuvwxyz|qwertyuiopasdfghjklzxcvbnm)/.test(compact) &&
    !/^(.{1,12})\1+$/u.test(compact) && compact !== "correcthorsebatterystaple";
}
function passwordField(f, name = "password", newPass = false) {
  const input = field(
    f,
    newPass ? t("New password", "Mật khẩu mới") : t("Password", "Mật khẩu"),
    name,
    "password",
    {
      autocomplete: newPass ? "new-password" : "current-password",
      ...(newPass ? { minlength: "15", maxlength: "128" } : { maxlength: "128" }),
    },
  );
  if (newPass) {
    const guidance = el("div", undefined, "password-guidance");
    const meter = el("meter");
    meter.setAttribute("min", "0");
    meter.setAttribute("max", "2");
    meter.setAttribute("value", "0");
    meter.setAttribute("aria-label", t("Password strength", "Độ mạnh mật khẩu"));
    const message = el("p", t("Use at least 15 characters. Avoid common or repeated phrases.", "Dùng ít nhất 15 ký tự. Tránh cụm từ phổ biến hoặc lặp lại."), "muted");
    message.id = "password-guidance-" + name;
    message.setAttribute("aria-live", "polite");
    input.setAttribute("aria-describedby", message.id);
    guidance.append(meter, message);
    f.append(guidance);
    const update = () => {
      const valid = passwordMeetsPolicy(input.value);
      meter.setAttribute("value", String(input.value ? valid ? 2 : 1 : 0));
      const help = t("Use at least 15 characters. Avoid common or repeated phrases.", "Dùng ít nhất 15 ký tự. Tránh cụm từ phổ biến hoặc lặp lại.");
      const weak = t("Choose a longer, less predictable password.", "Chọn mật khẩu dài hơn và khó đoán hơn.");
      const good = t("Meets the local password requirements.", "Đáp ứng yêu cầu mật khẩu trên thiết bị.");
      message.textContent = !input.value ? help : valid ? good : weak;
      input.setCustomValidity(input.value && !valid ? weak : "");
    };
    input.addEventListener("input", update);
    input.updatePasswordGuidance = update;
  }
  return input;
}
function codeField(f, kind) {
  return field(
    f,
    kind === "otp"
      ? t("Email code", "Mã email")
      : t("Authenticator or recovery code", "Mã xác thực hoặc mã khôi phục"),
    "code",
    "text",
    {
      autocomplete: "one-time-code",
      ...(kind === "otp"
        ? { inputmode: "numeric", pattern: "[0-9]{8}", maxlength: "8" }
        : { maxlength: "64" }),
    },
  );
}
let factorPending=false;
let visibilityCheck=0;
let accountWindowBlurred=false;
async function verifyVisibleAccount() {
  const check=++visibilityCheck;
  if (page!=="factor" && page!=="codes") return;
  root.hidden=true;
  if (document.hidden || accountWindowBlurred || factorPending) return;
  let view;
  try {
    // A stale response must never change the live UI, even if it is a 401.
    const result=await fetch("/api/auth/security",{
      credentials:"same-origin",cache:"no-store",redirect:"error",headers:{"X-StartupBot-Web":"1"},
    });
    if (result.ok) view=(await result.json()).viewId;
  } catch {}
  if (check!==visibilityCheck || (page!=="factor" && page!=="codes")) return;
  if (view && view===security.viewId) root.hidden=false;
  else {
    viewEpoch++;
    setup=null;
    recoveryCodes=[];
    root.replaceChildren();
    location.reload();
  }
}
function lockFactor(pending) {
  factorPending=pending;
  if (pending) visibilityCheck++;
  else if (root.hidden && !document.hidden) void verifyVisibleAccount();
  langButton.disabled=pending;
  if (page==="factor") for (const control of root.querySelectorAll("button, .save-check input")) control.disabled=pending;
}
function form(label, fn) {
  const f = el("form");
  const submit = el("button", label, "primary");
  submit.type = "submit";
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (submit.disabled || (page==="factor" && factorPending)) return;
    const epoch = ++viewEpoch;
    const factor=page==="factor";
    langButton.disabled = true;
    if (factor) lockFactor(true);
    const data = Object.fromEntries(new FormData(f));
    const invitationField = f.elements.namedItem("ref");
    if (invitationField) invitationField.disabled = true;
    submit.disabled = true;
    status.textContent = "";
    try {
      await fn(data);
    } catch (err) {
      if (epoch === viewEpoch) showError(err);
    } finally {
      if (epoch === viewEpoch && !factorPending) langButton.disabled = false;
      if (factor) lockFactor(false);
      if (invitationField) invitationField.disabled = false;
      submit.disabled = f.querySelector(".save-check input")?.checked===false;
    }
  };
  return [f, () => f.append(submit)];
}
async function api(path, body, guard = true) {
  if (portal && path!=="/v1/referrals") throw staleOperation;
  const epoch = viewEpoch;
  let r;
  try {
    r = await fetch(portal ? location.pathname : path, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      redirect:"error",
      headers: { ...(portal && sessionHeaders()), "X-StartupBot-Web": "1", "X-Inbox-Language": lang, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    if (guard) current(epoch);
    if (staffConsole && body?.action!=="unlock" && body?.action!=="sendCode") exitPortal();
    throw Error(
      t(
        "Could not connect. Check your connection and try again.",
        "Không thể kết nối. Hãy kiểm tra mạng và thử lại.",
      ),
    );
  }
  if (portal && [401,403,404,410].includes(r.status) && body?.action!=="unlock") {
    exitPortal();throw staleOperation;
  }
  let data = {};
  try {
    data = await r.json();
  } catch {}
  if (guard) current(epoch);
  if (portal && data?.error==="account_changed") { exitPortal();throw staleOperation; }
  if (!r.ok) {
    data ??= {};
    if (data.error==="mail_unavailable")
      throw Error(t("We couldn't send the email. Try again in a minute.","Chưa gửi được email. Vui lòng thử lại sau một phút."));
    if (staffConsole && (body?.action==="unlock" || body?.action==="sendCode"))
      throw Error(r.status===429 ? portal.prompt.text[3] : portal.prompt.method[4]);
    if (r.status === 410 && path === "/v1/device/approve") {
      const error = Error(t("This device request expired. Start a new request in StartupBot.", "Yêu cầu thiết bị này đã hết hạn. Hãy tạo yêu cầu mới trong StartupBot."));
      error.deviceExpired = true;
      throw error;
    }
    if (data.error === "weak_password")
      throw Error(t("Use a unique password of at least 15 characters. Common or exposed passwords are rejected.", "Hãy chọn mật khẩu riêng dài ít nhất 15 ký tự. Không dùng mật khẩu phổ biến hoặc đã bị lộ."));
    if (data.error === "password_check_unavailable")
      throw Error(t("Security checks are temporarily unavailable. Try again later.", "Chưa thể kiểm tra bảo mật. Vui lòng thử lại sau."));
    if (user && (data.error === "unauthorized" || (path === "/v1/referrals" && (data.error === "account_changed" || r.status === 403)))) {
      user = null;
      security = {};
      setup = null;
      recoveryCodes = [];
      go("login");
      showError(Error(t("Your session ended. Sign in again.", "Phiên đã kết thúc. Hãy đăng nhập lại.")));
      throw staleOperation;
    }
    if (path === "/v1/referrals" && ["key_changed","key_exists"].includes(data.error)) {
      const error = Error(data.error);
      error.refreshKey = true;
      throw error;
    }
    if (data.error === "reauthenticate" || data.error === "reauth_required") {
      const error = Error(t("Sign in again to make this change.", "Hãy đăng nhập lại để thực hiện thay đổi này."));
      error.reauthenticate = true;
      throw error;
    }
    if (portal && path==="/v1/referrals") {
      const [retry,later]=portal.problems[body?.lang] ?? portal.problems[portal.lang];
      throw Error(r.status===429 ? later : retry);
    }
    if (r.status === 429)
      throw Error(
        t(
          "Too many attempts. Wait a minute before trying again.",
          "Bạn đã thử quá nhiều lần. Hãy đợi một phút rồi thử lại.",
        ),
      );
    if (data.error === "invalid_credentials" || r.status === 401)
      throw Error(
        t(
          "The password or code is incorrect. Check it and try again.",
          "Mật khẩu hoặc mã chưa đúng. Hãy kiểm tra và thử lại.",
        ),
      );
    throw Error(
      t(
        "The request could not be completed. Check your details and try again.",
        "Không thể hoàn tất. Hãy kiểm tra thông tin và thử lại.",
      ),
    );
  }
  return data;
}
let staffUntil=0;
function overviewURL(staff,language) {
  const explicit=referralLocale || invitation.get("lang")===language;
  const base="https://app.startupbot.ai"+(staff ? "/admin/ref" : "/referrals");
  return base+"?connect=start"+(!explicit && language==="en" ? "" : "&lang="+encodeURIComponent(language));
}
function staffFields(f,label,factorLabel,until,send) {
  f.classList.add("staff-pair");
  const numeric={inputmode:"numeric",dir:"ltr"};
  const mail=field(f,label,"otp","text",{...numeric,autocomplete:"one-time-code",pattern:"[0-9]{8}",maxlength:"8",placeholder:"00000000"});
  const row=mail.parentElement.querySelector("span");
  const clock=el("span","","staff-time");
  clock.dir="ltr";
  clock.setAttribute("role","timer");
  row.append(clock);
  if (send) row.append(send);
  const factor=field(f,factorLabel,"code","text",{...numeric,autocomplete:"off",pattern:"[0-9]{6}",maxlength:"6",placeholder:"000000"});
  function tick() {
    const submit=f.querySelector("button[type=submit]");
    const seconds=Math.max(0,Math.ceil((until()-Date.now())/1000));
    clock.hidden=!until();
    clock.classList.toggle("expired",!seconds);
    clock.textContent=String(Math.floor(seconds/60)).padStart(2,"0")+":"+String(seconds%60).padStart(2,"0");
    if (send) send.hidden=seconds>0;
    mail.disabled=factor.disabled=!seconds;
    if (!seconds) {
      submit.disabled=true;
      if (!send) submit.textContent=t("Code expired. Sign in again.","Mã đã hết hạn. Hãy đăng nhập lại.");
    }
  }
  const interval=setInterval(()=>{ if (!f.isConnected) clearInterval(interval); else tick(); },500);
  return ()=>{
    tick();
    f.querySelector("button[type=submit]").disabled=mail.disabled;
    mail.value=factor.value="";
    if (!mail.disabled) mail.focus();
  };
}
async function signed(staffVerified=false) {
  const me = await api("/api/auth/get-session");
  if (!me?.user)
    throw Error(
      t(
        "Your session ended. Sign in again.",
        "Phiên đã kết thúc. Hãy đăng nhập lại.",
      ),
    );
  lockedRef = "";
  rememberRef("");
  const accountSecurity = await api("/api/auth/security");
  const keepDestination = !accountSecurity.hasPassword && returnPage === "referrals";
  if (!keepDestination && history.state?.referrals) history.replaceState(null, "");
  user = me.user;
  security = accountSecurity;
  setup = null;
  if (security.hasPassword && !webLogin && !deviceCode && !deviceExpired &&
      ((staffVerified && security.referralStaff && !returnPage) || returnPage==="referrals")) {
    location.replace(overviewURL(security.referralStaff && (returnPage!=="referrals" || overviewRequested),referralLocale || lang));
    return;
  }
  const next = !security.hasPassword ? "password" : webLogin ? "web" : deviceCode ? "device" : deviceExpired ? "deviceExpired" : returnPage || "account";
  if (next === "deviceExpired") deviceExpired = false;
  if (!keepDestination) returnPage = "";
  go(next);
}
function links(panel, items) {
  const box = el("div", undefined, "links");
  for (const [label, fn] of items) box.append(button(label, fn, "quiet"));
  panel.append(box);
}
function note(panel, txt) {
  panel.append(el("p", txt, "notice"));
}
function finish(panel, f, end) {
  end();
  panel.append(f);
}
function protection(panel) {
  // Describe enrollment, not an inferred probability of compromise.
  if (!security.hasPassword) {
    note(panel, t("Protection 1 of 3 · Email only. Add a password, then enable two-step verification.",
      "Bảo vệ mức 1/3 · Chỉ có email. Hãy thêm mật khẩu rồi bật xác minh hai bước."));
  } else if (!security.twoFactorEnabled) {
    note(panel, t("Protection 2 of 3 · Password set. Enable two-step verification for both sign-in methods.",
      "Bảo vệ mức 2/3 · Đã đặt mật khẩu. Hãy bật xác minh hai bước cho cả hai cách đăng nhập."));
  } else {
    note(panel, t("Protection 3 of 3 · Two-step verification is on. Keep your recovery codes safe.",
      "Bảo vệ mức 3/3 · Đã bật xác minh hai bước. Hãy giữ mã khôi phục ở nơi an toàn."));
  }
}
${referralPanel}
function render() {
  document.body.dataset.view=page;
  heading.parentElement.querySelector(".ref-switch")?.remove();
  document.documentElement.lang = lang;
  document.title=t("StartupBot account","Tài khoản StartupBot");
  heading.removeAttribute("lang");
  heading.parentElement.removeAttribute("dir");
  subtitle.removeAttribute("dir");
  document.getElementById("ref-locale")?.remove();
  langButton.hidden=!!portal || page==="referrals";
  langButton.disabled=factorPending;
  langButton.textContent = lang === "vi" ? "English" : "Tiếng Việt";
  heading.textContent =
    page === "account"
      ? t("Your account", "Tài khoản của bạn")
      : page === "device"
        ? t("Connect a device", "Kết nối thiết bị")
        : t("StartupBot account", "Tài khoản StartupBot");
  subtitle.textContent =
    page === "account"
      ? t("Manage your sign-in and security.", "Quản lý đăng nhập và bảo mật.")
      : t("Build Your AI Team", "Xây dựng đội ngũ AI của bạn");
  if (page!=="factor" && page!=="codes") root.hidden=false;
  else if (document.hidden || accountWindowBlurred) root.hidden=true;
  root.replaceChildren();
  const p = el("section", undefined, "panel stack");
  root.append(p);
  if (staffConsole && page==="challengeTotp") return renderStaffPrompt(p);
  if (page === "login") {
    p.append(el("h2", t("Sign in", "Đăng nhập")));
    p.append(
      actionButton(
        t("Sign in with a passkey", "Đăng nhập bằng khóa truy cập"),
        () => passkeyAction("login"), "primary",
      ),
    );
    const [f, end] = form(t("Sign in", "Đăng nhập"), async (d) => {
      email = d.email;
      const r = await api("/api/auth/sign-in/email", d);
      if (r.challenge) {
        challenge = r.challengeId;
        if (r.challenge==="staff") {
          staffUntil=Date.now()+r.expiresIn;
          go("staffLogin");
        } else go(r.challenge === "email-otp" ? "challengeEmail" : "challengeTotp");
      } else await signed();
    });
    emailField(f);
    passwordField(f);
    finish(p, f, end);
    f.querySelector("button").className = "secondary";
    links(p, [
      [t("Create account", "Tạo tài khoản"), () => go("signup")],
      [t("Set up with email", "Thiết lập bằng email"), () => go("legacy")],
      [t("Forgot password?", "Quên mật khẩu?"), () => go("forgot")],
    ]);
  } else if (page === "signup" || page === "forgot" || page === "legacy") {
    const signup = page === "signup";
    const legacy = page === "legacy";
    p.append(
      el(
        "h2",
        signup ? t("Create account", "Tạo tài khoản")
          : legacy ? t("Set up with email", "Thiết lập bằng email") : t("Reset password", "Đặt lại mật khẩu"),
      ),
    );
    const [f, end] = form(
      t("Send email code", "Gửi mã qua email"),
      async (d) => {
        email = d.email;
        if ((signup || legacy) && lockedRef && Date.now() >= refExpires) {
          lockedRef = "";
          rememberRef("");
          go("signup");
          root.querySelector("input[name=email]").value = email;
          status.textContent = t("Invitation expired. Reopen the link or continue without a code.",
            "Lời mời đã hết hạn. Hãy mở lại liên kết hoặc tiếp tục mà không nhập mã.");
          return;
        }
        rememberRef(lockedRef || (signup ? normalizeRef(d.ref) : ""));
        await api(
          signup || legacy
            ? "/api/auth/email-otp/send-verification-otp"
            : "/api/auth/email-otp/request-password-reset",
          signup || legacy ? { email, type: "sign-in", ...(ref && {ref}) } : { email },
        );
        go(signup || legacy ? "signupCode" : "resetCode");
      },
    );
    emailField(f);
    if (signup) {
      const locale = invitationLanguage();
      const label = refLabels[locale][lockedRef ? 1 : 0];
      const referral = field(f, label, "ref", "text",
        { required: false, autocomplete: "off", maxlength: "24", pattern: "[A-Za-z][A-Za-z0-9]{8}[0-9]|[a-fA-F0-9]{24}", dir:"ltr" });
      referral.parentElement.classList.add("invitation-field");
      referral.value = ref;
      referral.readOnly = !!lockedRef;
      if (lockedRef) referral.addEventListener("keydown", e => {
        // Prevent Backspace from leaving the page on read-only inputs.
        if (e.key === "Backspace" || e.key === "Delete") e.preventDefault();
      });
      referral.autocapitalize = "characters";
      referral.spellcheck = false;
      const info = el("p",refCopy[locale][1],"muted");
      const tag = dashboardLanguages.find(([id])=>id===locale)[2];
      for (const label of [referral.parentElement.firstElementChild,info]) {
        label.lang=tag;
        label.dir="auto";
      }
      f.append(info);
      info.id = "invite-notice";
      info.hidden = !ref;
      if (ref) referral.setAttribute("aria-describedby",info.id);
      if (!lockedRef) referral.addEventListener("input", () => {
        const value = normalizeRef(referral.value);
        info.hidden = !value;
        if (value) referral.setAttribute("aria-describedby",info.id);
        else referral.removeAttribute("aria-describedby");
        rememberRef(value);
      });
    }
    finish(p, f, end);
    links(p, [[t("Back to sign in", "Quay lại đăng nhập"), () => go("login")]]);
  } else if (page === "signupCode" || page === "resetCode") {
    const signup = page === "signupCode";
    p.append(
      el(
        "h2",
        signup
          ? t("Verify your email", "Xác minh email")
          : t("Choose a new password", "Chọn mật khẩu mới"),
      ),
    );
    note(p, email);
    const [f, end] = form(
      signup
        ? t("Create account", "Tạo tài khoản")
        : t("Reset password", "Đặt lại mật khẩu"),
      async (d) => {
        if (signup) {
          if (d.terms !== "accepted") {
            f.elements.namedItem("terms").reportValidity();
            return;
          }
          await api("/api/auth/sign-in/email-otp", {
            ...(ref && {ref}),
            email,
            otp: d.code,
            password: d.password,
          });
          await signed();
        } else {
          await api("/api/auth/email-otp/reset-password", {
            email,
            otp: d.code,
            password: d.password,
            ...(d.factor ? { code: d.factor } : {}),
          });
          go("login");
          status.className = "muted";
          status.textContent = t(
            "Password reset. Sign in again.",
            "Đã đặt lại mật khẩu. Hãy đăng nhập lại.",
          );
        }
      },
    );
    codeField(f, "otp");
    passwordField(f, "password", true);
    if (signup) {
      const terms = el("input");
      terms.name = "terms";
      terms.type = "checkbox";
      terms.required = true;
      terms.value = "accepted";
      const legal = el("div", undefined, "legal");
      for (const [path, label] of [
        ["terms", t("Terms of Service", "Điều khoản dịch vụ")],
        ["privacy", t("Privacy Policy", "Chính sách quyền riêng tư")],
      ]) {
        const link = el("a", label);
        link.href = "https://startupbot.ai/" + lang + "/" + path + "/";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        legal.append(link);
      }
      f.append(legal, add(el("label", undefined, "terms"), terms,
        el("span", t("I agree to the StartupBot Terms of Service.", "Tôi đồng ý với Điều khoản dịch vụ của StartupBot."))));
    } else
      field(
        f,
        t(
          "Authenticator or recovery code, if enabled",
          "Mã xác thực hoặc mã khôi phục nếu đã bật",
        ),
        "factor",
        "text",
        { required: false, autocomplete: "one-time-code" },
      );
    finish(p, f, end);
    links(p, [
      [
        t("Send another code", "Gửi mã khác"),
        () => go(signup ? "signup" : "forgot"),
      ],
    ]);
  } else if (page==="staffLogin") {
    p.append(el("h2",t("Verify your sign-in","Xác minh đăng nhập")));
    note(p,t("Enter the code sent to "+email+" and the current code from your authenticator app within 2 minutes.",
      "Trong 2 phút, nhập mã đã gửi đến "+email+" và mã hiện tại từ ứng dụng xác thực."));
    const [f,end]=form(t("Verify","Xác minh"),async d=>{
      if (Date.now()>=staffUntil) return;
      const result=await api("/api/auth/two-factor/verify",{challengeId:challenge,otp:d.otp,code:d.code});
      challenge="";
      await signed(result.staffVerified===true);
    });
    const start=staffFields(f,t("Email code","Mã email"),t("Authenticator code","Mã ứng dụng xác thực"),()=>staffUntil);
    finish(p,f,end);
    start();
    links(p,[[t("Back to sign in","Quay lại đăng nhập"),()=>{ challenge="";go("login"); }]]);
  } else if (page === "challengeEmail" || page === "challengeTotp") {
    const isEmail = page === "challengeEmail";
    p.append(
      el(
        "h2",
        isEmail
          ? t("Verify this device", "Xác minh thiết bị")
          : t("Verify your sign-in", "Xác minh đăng nhập"),
      ),
    );
    note(
      p,
      isEmail
        ? t(
            "Enter the code sent to your email.",
            "Nhập mã đã gửi đến email của bạn.",
          )
        : t(
            "Enter a code from your authenticator or a recovery code.",
            "Nhập mã từ ứng dụng xác thực hoặc mã khôi phục.",
          ),
    );
    const [f, end] = form(t("Verify", "Xác minh"), async (d) => {
      await api("/api/auth/two-factor/verify", {
        challengeId: challenge,
        code: d.code,
      });
      challenge = "";
      await signed();
    });
    codeField(f, isEmail ? "otp" : "totp");
    finish(p, f, end);
    links(p, [
      [
        t("Back to sign in", "Quay lại đăng nhập"),
        () => {
          challenge = "";
          go("login");
        },
      ],
    ]);
  } else if (page === "web") {
    confirmWebLogin(p);
  } else if (page === "device") {
    p.append(el("h2", t("Confirm device code", "Xác nhận mã thiết bị")), el("p", user.email, "muted"));
    note(
      p,
      t(
        "Enter the code shown on your own device. Never approve a code sent by someone else.",
        "Nhập mã trên thiết bị của bạn. Không phê duyệt mã do người khác gửi.",
      ),
    );

    const [f, end] = form(
      t("Approve device", "Phê duyệt thiết bị"),
      async (d) => {
        if (d.match.trim().toUpperCase() !== deviceCode)
          throw Error(t("The codes do not match.", "Hai mã không trùng nhau."));
        await api("/v1/device/approve", { code: deviceCode });
        clearDevice();
        go("account");
        status.className = "muted";
        status.textContent = t("Device approved. Return to StartupBot and select Sign in.", "Đã duyệt thiết bị. Quay lại StartupBot và chọn Đăng nhập.");
      },
    );
    field(
      f,
      t("Enter the code shown on your device", "Nhập mã trên thiết bị của bạn"),
      "match",
      "text",
      { autocomplete: "off", autocapitalize: "characters", spellcheck: "false", maxlength: "10" },
    );
    finish(p, f, end);
    links(p, [
      [
        t("Cancel", "Hủy"),
        () => {
          clearDevice();
          go("account");
        },
      ],
      [
        t("Sign in again", "Đăng nhập lại"),
        async () => {
          try {
            await api("/api/auth/sign-out", {});
            user = null;
            go("login");
          } catch (e) {
            showError(e);
          }
        },
      ],
    ]);
  } else if (page === "deviceExpired") {
    p.append(el("h2", t("Device request expired", "Yêu cầu thiết bị đã hết hạn")));
    note(p, t("Return to StartupBot and start a new device request.", "Quay lại StartupBot và tạo yêu cầu thiết bị mới."));
    back(p);
  } else if (page === "referrals") {
    void referrals(p,staffConsole ? "directory":"report");
  } else if (page === "account") {
    p.append(
      el("h2", t("Account", "Tài khoản")),
      el("p", user?.email || "", "muted"),
    );
    const language=referralLocale || lang;
    const report=security.referralStaff
      ? el("a",t("Referral overview","Tổng quan giới thiệu"),"staff-overview")
      : el("a",refCopy[language][0],"secondary");
    report.href=overviewURL(security.referralStaff,language);
    report.rel="noreferrer";
    p.append(report);
    protection(p);
    if (!security.twoFactorEnabled && security.hasPassword)
      note(p, t("Add an authenticator to protect your account and save your recovery codes.",
        "Nên bật xác thực hai bước bằng ứng dụng và lưu mã khôi phục ở nơi an toàn."));
    links(p, [
      [
        security.hasPassword
          ? t("Change password", "Đổi mật khẩu")
          : t("Set password", "Đặt mật khẩu"),
        () => go("password"),
      ],
      [t("Authenticator", "Ứng dụng xác thực"), () => go("factor")],
      [t("Sessions", "Phiên đăng nhập"), () => go("sessions")],
      [t("Trusted browsers", "Trình duyệt tin cậy"), () => go("trusted")],
      [t("Passkeys", "Khóa truy cập"), () => go("passkeys")],
    ]);
    p.append(
      button(t("Sign out", "Đăng xuất"), async () => {
        try {
          await api("/api/auth/sign-out", {});
          user = null;
          security = {};
          go("login");
        } catch (e) {
          showError(e);
        }
      }),
    );
  } else if (page === "password") {
    protection(p);
    p.append(el("h2", security.hasPassword ? t("Change password", "Đổi mật khẩu") : t("Set password", "Đặt mật khẩu")));
    const [f, end] = form(t("Save password", "Lưu mật khẩu"), async (d) => {
      if (d.newPassword !== d.confirm)
        throw Error(t("Passwords do not match.", "Mật khẩu không trùng nhau."));
      delete d.confirm;
      await api(
        security.hasPassword
          ? "/api/auth/change-password"
          : "/api/auth/set-password",
        security.hasPassword ? d : { newPassword: d.newPassword },
      );
      if (!security.hasPassword) {
        await signed();
      } else {
        user = null;
        go("login");
        status.className = "muted";
        status.textContent = t(
          "Password changed. Sign in again.",
          "Đã đổi mật khẩu. Hãy đăng nhập lại.",
        );
      }
    });
    if (security.hasPassword) passwordField(f, "currentPassword");
    note(f, t("Use at least 15 characters.", "Dùng ít nhất 15 ký tự."));
    passwordField(f, "newPassword", true);
    field(
      f,
      t("Confirm new password", "Xác nhận mật khẩu mới"),
      "confirm",
      "password",
      { autocomplete: "new-password", minlength: "15", maxlength: "128" },
    );
    if (security.twoFactorEnabled) codeField(f, "totp");
    finish(p, f, end);
    back(p, () => {
      if (returnPage === "referrals") {
        referralLocale = "";
        returnPage = "";
        keepReferralRoute();
      }
      go("account");
    });
  } else if (page === "factor") {
    p.append(el("h2", t("Authenticator", "Ứng dụng xác thực")));
    if (setup && !security.twoFactorEnabled) {
      const active=setup;
      p.classList.add("setup-panel");
      p.append(el("p",t("Scan the QR or paste the key in your app.",
        "Quét QR hoặc dán khóa vào ứng dụng."),"muted"));
      const image=el("img",undefined,"auth-qr");
      image.alt=t("Authenticator setup QR code","Mã QR thiết lập ứng dụng xác thực");
      image.draggable=false;
      image.src="data:image/png;base64,"+active.qr;
      const key=el("p",active.secret,"mono secret");
      key.dir="ltr";
      key.id="setup-key";
      key.hidden=true;
      const hint=el("p",undefined,"copy-hint");
      hint.setAttribute("role","status");
      const toggle=button("",()=>showKey(key.hidden),"quiet");
      toggle.setAttribute("aria-controls",key.id);
      function showKey(visible) {
        key.hidden=!visible;
        toggle.setAttribute("aria-expanded",String(visible));
        toggle.textContent=visible ? t("Hide key","Ẩn khóa") : t("Show key","Hiện khóa");
        if (!visible) hint.textContent="";
      }
      showKey(false);
      const copy=copySecret(t("Copy setup key","Sao chép khóa"),"copy-key",()=>active.secret,()=>showKey(true),hint);
      const download=el("a",t("Download QR","Tải ảnh QR"),"secondary");
      download.href=image.src;
      download.download="StartupBot-2FA.png";
      download.rel="noreferrer";
      image.onerror=()=>{image.hidden=true;download.remove();showKey(true);};
      const warning=el("p",t(
        "Anyone with a copy can generate your codes. Keep the key private.",
        "Giữ kín mã QR và khóa thiết lập. Ai có bản sao cũng tạo được mã xác thực."
      ),"notice");
      p.append(add(el("div",undefined,"setup-grid"),image,add(el("div",undefined,"qr-save"),copy,download,toggle)),key,hint,warning);
      const saved=el("input");
      saved.type="checkbox";
      saved.name="saved";
      saved.required=true;
      saved.autocomplete="off";
      saved.checked=active.saved===true;
      const [f,end]=form(t("Enable two-step verification","Bật xác thực hai bước"),async d=>{
        if (!saved.checked || setup!==active) return;
        const result=await api("/api/auth/two-factor/confirm",{
          password:d.password,code:d.code,challengeId:active.challengeId,saved:saved.checked,
        });
        setup=null;
        security.viewId=result.viewId;
        security.twoFactorEnabled=true;
        recoveryCodes=result.backupCodes;
        go("codes");
      });
      passwordField(f);
      field(f,t("App code","Mã ứng dụng"),"code","text",{
        inputmode:"numeric",pattern:"[0-9]{6}",maxlength:"6",autocomplete:"one-time-code",dir:"ltr",
        placeholder:t("6 digits","6 chữ số"),
      });
      f.append(add(el("fieldset",undefined,"save-check"),
        el("legend",t("Have you saved the QR code or key?","Bạn đã lưu mã QR hoặc khóa chưa?")),
        add(el("label",undefined,"terms"),saved,el("span",t("Yes, I’ve saved it securely.","Tôi đã lưu ở nơi an toàn.")))));
      finish(p,f,end);
      const submit=f.querySelector("button[type=submit]");
      saved.onchange=()=>{
        active.saved=saved.checked;
        submit.disabled=!saved.checked || factorPending;
      };
      submit.disabled=!saved.checked;
    } else if (security.twoFactorEnabled) {
      note(
        p,
        t("Your authenticator is enabled.", "Ứng dụng xác thực đang bật."),
      );
      for (const action of security.twoFactorRequired ? ["codes"] : ["codes", "disable"]) {
        const [f, end] = form(
          action === "codes"
            ? t("Generate recovery codes", "Tạo mã khôi phục")
            : t("Disable authenticator", "Tắt ứng dụng xác thực"),
          async (d) => {
            const r = await api(
              "/api/auth/two-factor/" +
                (action === "codes" ? "generate-backup-codes" : "disable"),
              d,
            );
            security.viewId=r.viewId;
            if (action === "codes") {
              recoveryCodes = r.backupCodes || [];
              go("codes");
            } else {
              security.twoFactorEnabled = false;
              go("account");
            }
          },
        );
        passwordField(f);
        codeField(f, "totp");
        finish(p, f, end);
      }
    } else {
      const loading=el("p",t("Preparing your QR code…","Đang tạo mã QR…"),"muted");
      loading.setAttribute("role","status");
      p.append(loading);
      const epoch=viewEpoch;
      langButton.disabled=true;
      void api("/api/auth/two-factor/prepare",{viewId:security.viewId}).then(data=>{
        current(epoch);
        if (!data.qr || !data.secret || !data.challengeId) throw Error(t("Could not prepare your QR code.","Không tạo được mã QR."));
        setup=data;
        go("factor");
      }).catch(error=>{
        if (epoch!==viewEpoch) return;
        loading.remove();
        showError(error);
        if (!error.reauthenticate) p.prepend(button(t("Try again","Thử lại"),()=>location.reload(),"quiet"));
      }).finally(()=>{if (page==="factor" && !factorPending) langButton.disabled=false;});
    }
    back(p, () => {
      setup = null;
      go("account");
    });
  } else if (page === "codes") {
    p.append(el("h2", t("Recovery codes", "Mã khôi phục")));
    note(
      p,
      t("Save these codes in a safe place.", "Lưu các mã này ở nơi an toàn."),
    );
    const codes=el("div",undefined,"recovery-list");
    codes.dir="ltr";
    for (const c of recoveryCodes) codes.append(el("p",c,"mono secret"));
    p.classList.add("codes-panel");
    const hint=el("p",undefined,"copy-hint");
    hint.setAttribute("role","status");
    p.append(codes,copySecret(t("Copy recovery codes","Sao chép mã khôi phục"),"secondary copy-recovery",
      ()=>recoveryCodes.join("\n"),()=>{},hint),hint);
    back(p, () => {
      recoveryCodes = [];
      go("account");
    });
  } else if (page === "sessions" || page === "passkeys" || page === "trusted") {
    loadManage(p, page);
    back(p);
  }
}
async function passkeyAction(action) {
  const epoch = viewEpoch;
  if (!window.PublicKeyCredential || !navigator.credentials)
    throw Error(
      t(
        "Passkeys are unavailable in this browser.",
        "Trình duyệt này không hỗ trợ khóa truy cập.",
      ),
    );
  const registering = action === "register";
  const options = await api(
    "/v1/passkey/" + (registering ? "register-options" : "login-options"),
    {},
  );
  const parse = registering
    ? PublicKeyCredential.parseCreationOptionsFromJSON
    : PublicKeyCredential.parseRequestOptionsFromJSON;
  if (!parse)
    throw Error(
      t(
        "Update your browser to use passkeys.",
        "Hãy cập nhật trình duyệt để dùng khóa truy cập.",
      ),
    );
  let credential;
  try {
    credential = await navigator.credentials[registering ? "create" : "get"]({
      publicKey: parse.call(PublicKeyCredential, options),
    });
  } catch {
    throw Error(
      t(
        "Passkey request was canceled or could not be completed.",
        "Yêu cầu khóa truy cập đã bị hủy hoặc không thể hoàn tất.",
      ),
    );
  }
  if (!credential || typeof credential.toJSON !== "function")
    throw Error(
      t(
        "Update your browser to use passkeys.",
        "Hãy cập nhật trình duyệt để dùng khóa truy cập.",
      ),
    );
  current(epoch);
  await api("/v1/passkey/" + action, credential.toJSON());
  if (registering) go("passkeys");
  else await signed();
}
function actionButton(label, fn, cls = "secondary") {
  const b = button(
    label,
    async () => {
      const epoch = ++viewEpoch;
      b.disabled = true;
      status.textContent = "";
      try {
        await fn();
      } catch (e) {
        if (epoch === viewEpoch) showError(e);
      } finally {
        b.disabled = false;
      }
    },
    cls,
  );
  return b;
}
async function loadManage(p, view) {
  const sessions = view === "sessions";
  const trusted = view === "trusted";
  p.append(
    el(
      "h2",
      sessions
        ? t("Sessions", "Phiên đăng nhập")
        : trusted ? t("Trusted browsers", "Trình duyệt tin cậy") : t("Passkeys", "Khóa truy cập"),
    ),
  );
  const list = el("div", undefined, "section");
  p.append(list);
  list.append(el("p", t("Loading…", "Đang tải…"), "muted"));
  if (!sessions && !trusted)
    p.append(
      actionButton(
        t("Add passkey", "Thêm khóa truy cập"),
        () => passkeyAction("register"),
        "primary",
      ),
    );
  try {
    const data = await api(sessions ? "/v1/sessions" : trusted ? "/api/auth/trusted-devices" : "/v1/passkey/list", undefined, false);
    if (!p.isConnected) return;
    list.replaceChildren();
    const entries = sessions ? data.sessions : trusted ? data.devices : data.passkeys;
    if (!entries?.length) {
      list.append(
        el(
          "p",
          sessions
            ? t("No sessions found.", "Không tìm thấy phiên.")
            : trusted ? t("No trusted browsers yet.", "Chưa có trình duyệt tin cậy.") : t("No passkeys yet.", "Chưa có khóa truy cập."),
          "muted",
        ),
      );
      return;
    }
    for (const item of entries) {
      const row = el("div", undefined, "row"),
        desc = el("div");
      const date = new Date(trusted ? item.expiresAt : item.createdAt);
      const when = Number.isNaN(date.getTime())
        ? ""
        : date.toLocaleDateString(lang === "vi" ? "vi-VN" : "en-US");
      desc.append(
        el(
          "p",
          sessions
            ? item.current
              ? t("This session", "Phiên này")
              : item.userAgent || t("Other session", "Phiên khác")
            : trusted ? (item.userAgent || t("Trusted browser", "Trình duyệt tin cậy")) : t("Passkey", "Khóa truy cập"),
        ),
        el("p", when, "muted"),
      );
      row.append(desc);
      if (!sessions || !item.current)
        row.append(
          actionButton(
            sessions ? t("Revoke", "Thu hồi") : t("Remove", "Xóa"),
            async () => {
              if (
                !window.confirm(
                  sessions ? t("Revoke this session?", "Thu hồi phiên này?") : trusted ? t("Remove this trusted browser?", "Xóa trình duyệt tin cậy này?") : t("Remove this passkey?", "Xóa khóa truy cập này?"),
                )
              )
                return;
              await api(sessions ? "/v1/sessions" : trusted ? "/api/auth/trusted-devices" : "/v1/passkey/remove", {
                id: item.id,
              });
              go(view);
            },
            "quiet danger",
          ),
        );
      list.append(row);
    }
  } catch (e) {
    if (e === staleOperation || !p.isConnected) return;
    if (e.reauthenticate) {
      list.replaceChildren();
      showError(e);
      return;
    }
    list.replaceChildren(
      el("p", e.message, "error"),
      button(t("Retry", "Thử lại"), () => go(view), "quiet"),
    );
  }
}
function showError(error) {
  if (error === staleOperation) return;
  if (error.deviceExpired && webLogin) {
    cancelWebLogin();
    go("account");
    status.textContent = t("Sign-in expired. Try again in the app.", "Yêu cầu đăng nhập đã hết hạn. Vui lòng thử lại trong ứng dụng.");
    return;
  }
  if (error.deviceExpired) {
    clearDevice();
    go("deviceExpired");
    return;
  }
  status.className = "error";
  status.textContent = error.message || t("Try again.", "Hãy thử lại.");
  if (error.reauthenticate) {
    status.append(button(t("Sign in again", "Đăng nhập lại"), async () => {
      try {
        await api("/api/auth/sign-out", {});
        returnPage = page === "device" ? "" : page;
        user = null;
        security = {};
        setup = null;
        recoveryCodes = [];
        go("login");
      } catch (err) {
        showError(err);
      }
    }, "quiet"));
  }
}
function back(p, fn = () => go("account")) {
  p.append(button(t("Back to account", "Quay lại tài khoản"), fn, "quiet"));
}
langButton.onclick = () => {
  const values = [...root.querySelectorAll("form")].map(f =>
    [...f.querySelectorAll("input")].map(i => [i.name, i.value]));
  viewEpoch++;
  lang = lang === "vi" ? "en" : "vi";
  referralLocale = returnPage === "referrals" ? lang : "";
  if (referralLocale) keepReferralRoute();
  invitation.set("lang",lang);
  if (ref) rememberRef(ref);
  render();
  const forms = [...root.querySelectorAll("form")];
  for (const [index, fields] of values.entries()) {
    const inputs = [...(forms[index]?.querySelectorAll("input") || [])];
    for (const [name, value] of fields) {
      const input = inputs.find(i => i.name === name);
      if (input) {
        input.value = name === "ref" && lockedRef ? lockedRef : value;
        input.updatePasswordGuidance?.();
      }
    }
  }
};
async function init() {
  if (portal) return openPortal();
  document.addEventListener("visibilitychange",verifyVisibleAccount);
  // A second browser window can switch accounts while this one stays visible.
  window.addEventListener("blur",()=>{
    accountWindowBlurred=true;
    void verifyVisibleAccount();
  });
  window.addEventListener("focus",()=>{
    if (!accountWindowBlurred) return;
    accountWindowBlurred=false;
    void verifyVisibleAccount();
  });
  window.addEventListener("pagehide",()=>{
    if (page!=="factor" && page!=="codes") return;
    visibilityCheck++;
    viewEpoch++;
    setup=null;
    recoveryCodes=[];
    root.replaceChildren();
  });
  window.addEventListener("pageshow",event=>{
    if (event.persisted && (page==="factor" || page==="codes")) location.reload();
  });
  if (ref && invitation.get("ref") === ref && navigator.doNotTrack !== "1" && !navigator.globalPrivacyControl) {
    const code = ref;
    function visit() {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange",visit);
      if (code === ref) void api("/v1/referrals",{action:"visit",code},false).catch(()=>{});
    }
    document.addEventListener("visibilitychange",visit);
    visit();
  }
  try {
    const session = await api("/api/auth/get-session");
    if (session?.user) {
      await signed();
      return;
    }
  } catch {}
  render();
}
webReady.then(init, init);
`;

const html = (nonce: string,extension?:PortalPage) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="referrer" content="no-referrer"><title>StartupBot account</title><style nonce="${nonce}">${styles}${extension?.styles ?? ""}</style></head>
<body><header><div class="brand"><img class="mark" alt="" width="42" height="42" src="data:image/png;base64,${brandMark.png}">StartupBot</div><button id="language" class="lang" type="button">Tiếng Việt</button></header>
<main><div class="intro"><h1 id="heading">StartupBot account</h1><p class="muted" id="subtitle">Build Your AI Team</p></div><div id="status" role="status" aria-live="polite"></div><div id="content"></div></main>
<script nonce="${nonce}">${script(extension)}</script></body></html>`;

export function accountPage(extension?:PortalPage): Response {
  const nonce = crypto.randomUUID();
  return new Response(html(nonce,extension), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; connect-src 'self'; frame-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy":
        "publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(), microphone=(), geolocation=()",
    },
  });
}
