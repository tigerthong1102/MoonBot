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
  message.textContent = t("personalInbox.reportPrivacy");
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

download.onclick = () => panel.close("download");
panel.addEventListener("close", () => {
  download.removeAttribute("href");
  download.removeAttribute("download");
  download.textContent = "";
});
