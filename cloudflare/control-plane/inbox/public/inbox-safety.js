import { saveOnAndroid } from "./mobile-inbox-voice.js";
import { t } from "./inbox-i18n.js";

const panel = document.getElementById("safety-confirm");
const message = document.getElementById("safety-text");
const confirm = document.getElementById("safety-action");
const download = document.getElementById("safety-download");

export function dismissSafety() {
  panel.close("cancel");
  download.removeAttribute("href");
  download.removeAttribute("download");
  download.textContent = "";
}

export function confirmReport() {
  if (panel.open) return false;
  message.textContent = t("personalInbox.reportSpam");
  confirm.hidden = false;
  download.hidden = true;
  panel.returnValue = "";
  panel.showModal();
  return new Promise(resolve => {
    panel.addEventListener("close", () => resolve(panel.returnValue === "report"), { once:true });
  });
}

export function requestDownload(name, path) {
  const button = document.createElement("button");
  button.type = "button";
  button.onclick = () => {
    if (panel.open) return;
    message.textContent = t("personalInbox.downloadCaution");
    confirm.hidden = true;
    download.hidden = false;
    download.href = path;
    download.download = name;
    download.textContent = t("personalInbox.downloadFile", {file:name});
    panel.showModal();
  };
  return button;
}

download.onclick = event => {
  saveOnAndroid(event, download.download, download.href);
  panel.close("download");
};
panel.addEventListener("close", () => {
  download.removeAttribute("href");
  download.removeAttribute("download");
  download.textContent = "";
});

export function renderRequest(actions, room, {node, button, icon, act, report, hide}) {
  const direct = room.kind === "direct";
  const preview = room.firstText ? node("blockquote", room.firstText)
    : node("p", t("personalInbox.inviteFrom", { email: room.inviter }));
  if (room.joinAs && room.ownHandle) {
    const twin = "@AITwin." + room.ownHandle;
    preview.append(node("strong", " · " + (room.joinAs === "both" ? "@" + room.ownHandle + " + " : "") + twin));
  }
  const accept = act(direct ? t("personalInbox.acceptChat") : t("personalInbox.join"), "accept", t("personalInbox.joined"));
  const decline = act(t("personalInbox.decline"), "leave", t("personalInbox.declined"));
  const block = act(t("personalInbox.blockInviter"), "block", t("personalInbox.inviterBlocked"));
  actions.replaceChildren(preview, accept, decline);
  if (!direct) return actions.append(block);

  const menu = document.createElement("details");
  const more = document.createElement("summary");
  more.setAttribute("aria-label", t("personalInbox.messageOptions"));
  more.append(icon("more"));
  menu.className = "request-options";
  menu.append(more, block);
  actions.append(menu);
  if (room.requestBanner === "hidden") return menu.append(report());

  const bar = document.createElement("div");
  bar.className = "request-bar";
  const submit = report();
  submit.className = "request-report";
  bar.append(submit);
  if (room.requestBanner === "warning") {
    const warning = node("strong", t("personalInbox.possibleSpam"));
    warning.setAttribute("role", "status");
    bar.prepend(warning);
  } else {
    const close = button("", hide);
    close.className = "request-dismiss";
    close.setAttribute("aria-label", t("personalInbox.hideReportBar"));
    close.append(icon("close"));
    bar.append(close);
  }
  actions.prepend(bar);
}
