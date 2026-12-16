import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { backupExclusions, backupWarnings, countedWarnings } from "../../shared/workspace-backup-notes";
import { TEAM_APP_EVENT_OMISSION } from "../../shared/workspace-backup";
import { intlLocale, loadLocale, t } from "@/lib/i18n";
import { WORKSPACE_RESTORE_MARKER } from "@/lib/workspace-backup-client";
import { companyScene } from "./company-backup-scenes";
import { SettingsLook } from "@/components/SettingsPrimitives";
import { WorkspaceBackupSettings, WorkspaceBackupRecovery, WorkspaceBackupRestartNotice } from "@/components/WorkspaceBackupSettings";

// The isolated, offline document has an opaque origin and no persistent storage.
const storage = new Map();
Object.defineProperty(window, "localStorage", { configurable: true, value: {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
} });
const root = createRoot(document.getElementById("root"));
const find = selector => document.querySelector(selector);
const waitFor = async selector => {
  for (let i = 0; i < 60; i++) {
    const node = find(selector);
    if (node) return node;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  throw Error("Missing backup control " + selector);
};
const edit = (field, value) => flushSync(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const checkContrast = button => {
  const colors = getComputedStyle(button);
  const luminance = css => {
    const values = css.match(/[\d.]+/g).slice(0, 3).map(value => Number(value) / 255);
    return values.reduce((total, v, i) => total + [0.2126, 0.7152, 0.0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4), 0);
  };
  const foreground = luminance(colors.color);
  const background = luminance(colors.backgroundColor);
  if ((Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05) < 4.5) {
    throw Error("Destructive button contrast " + colors.color + " on " + colors.backgroundColor);
  }
};
const filename = "Studio-2026-12-17-" + "NorthWing".repeat(5) + ".ombbackup";
const path = "Projects/" + "International".repeat(5) + "/Folder";
const summary = {
  createdAt: "2026-09-11T00:00:00Z", appVersion: "1.0.1", bots: 12, groups: 1, files: 98765, threads: 1034,
  messages: 123456, bytes: 50 * 1024 ** 3, exclusions: Object.values(backupExclusions),
  warnings: [...Object.values(backupWarnings), TEAM_APP_EVENT_OMISSION, "1" + countedWarnings.skills, "7" + countedWarnings.links + path + "."],
};
window.renderScene = async (code, view) => {
  flushSync(() => root.render(null));
  document.getElementById("root").scrollTop = 0;
  if (await loadLocale(code) !== code) throw Error("Wrong locale " + code);
  const blocked = view === "blocked";
  window.fetch = async input => {
    const route = new URL(input, "https://app.example.invalid").pathname;
    if (route === "/api/workspace-backup/status") return Response.json(blocked
      ? { busy: false, restoreBlockedId: "fixture", restoreBlockedReason: "test" } : { busy: false });
    if (route === "/api/workspace-backup/upload") return Response.json({ id: "fixture" });
    if (route === "/api/workspace-backup/preview" && view === "rejected") {
      return Response.json({ error: "fixture failure", errorKey: "serverError.workspaceBackup.previewFailed" }, { status: 400 });
    }
    if (route === "/api/workspace-backup/preview") return Response.json({ id: "fixture", summary });
    throw Error("Unexpected backup operation " + route);
  };
  if (view.startsWith("company:")) {
    const render = node => flushSync(() => root.render(<SettingsLook.Provider value>
      <div data-settings-look="simple" className="p-4">{node}</div>
    </SettingsLook.Provider>));
    await companyScene(view.slice(8), { render, edit, waitFor, summary, checkContrast });
  } else if (blocked) {
    localStorage.setItem(WORKSPACE_RESTORE_MARKER, "fixture");
    try {
      flushSync(() => root.render(<WorkspaceBackupRecovery />));
      const alert = await waitFor("main [role=alert]");
      if (alert.textContent !== t("backup.restoreAppEventsBlocked") || find("main").textContent.includes(t("backup.recovering"))) throw Error("Wrong recovery status");
    } finally { localStorage.removeItem(WORKSPACE_RESTORE_MARKER); }
  } else if (view === "restart") {
    flushSync(() => root.render(<div className="p-4"><WorkspaceBackupRestartNotice onRetry={() => {}} /></div>));
  } else {
    flushSync(() => root.render(<SettingsLook.Provider value><div className="p-4" data-settings-look="simple">
      <WorkspaceBackupSettings />
    </div></SettingsLook.Provider>));
    const open = await waitFor("[data-backup-export]:enabled");
    if (view === "scope") {
      flushSync(() => find(".workspace-backup-row button:not([data-backup-export])").click());
      if (!find("[data-backup-more]").textContent.includes(t("backup.privacy"))) throw Error("Missing export notice");
    } else if (view === "export") {
      flushSync(() => open.click());
      if (!find("#backup-export button[type=submit]").disabled) throw Error("Export without password");
    } else {
      flushSync(() => find("[data-backup-import]").click());
      const input = find("#backup-import input[type=file]");
      const transfer = new DataTransfer();
      transfer.items.add(new File(["fixture"], filename));
      input.files = transfer.files;
      flushSync(() => input.dispatchEvent(new Event("change", { bubbles: true })));
      if (find("#backup-import bdi").textContent !== filename) throw Error("Wrong filename");
      if (view === "rejected") {
        const password = find("#backup-import input[type=password]");
        const submit = find("#backup-import button[type=submit]");
        for (const sample of ["short", "字".repeat(342)]) {
          edit(password, sample);
          if (!submit.disabled || !find("#backup-import [role=status]")?.textContent.includes(t("serverError.workspaceBackup.passwordLimits"))) throw Error("Password limit " + code);
        }
        edit(password, "wrong password");
        flushSync(() => submit.click());
        const rejection = await waitFor("#backup-import [role=alert]");
        if (rejection.textContent !== t("serverError.workspaceBackup.previewFailed") || find("[data-backup-replace]")) throw Error("Invalid preview " + code);
      }
      if (view === "preview") {
        edit(find("#backup-import input[type=password]"), "fixture password");
        flushSync(() => find("#backup-import button[type=submit]").click());
        const panel = await waitFor("[data-backup-summary]");
        for (const value of [t("backup.omit.credentials"), t("backup.note.restore"), path, summary.messages.toLocaleString(intlLocale())]) {
          if (!panel.textContent.includes(value)) throw Error("Missing backup detail " + code);
        }
        const field = find('[role=dialog] input[spellcheck=false]');
        const replace = find("[data-backup-replace]");
        if (field.dir !== "ltr" || !field.closest("label").textContent.includes("REPLACE") || replace.textContent !== t("backup.replace")) throw Error("Wrong confirmation " + code);
        for (const text of ["replace", "REPLACE ", "REPLACE"]) {
          edit(field, text);
          if (replace.disabled === (text === "REPLACE")) throw Error("Unsafe confirmation " + code);
        }
        checkContrast(replace);
      }
    }
  }
  await document.fonts.ready;
};
