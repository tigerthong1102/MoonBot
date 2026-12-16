import { ConnectedCompanyBackupSettings, SavedCompanyBackupSchedule } from "@/components/CompanyBackupSettings";
import { t } from "@/lib/i18n";

const date = Date.UTC(2026, 5, 30, 15, 30);
const id = "11111111-1111-4111-8111-111111111111";
const email = "qa+international.backup.notification@example.invalid";
const connection = { email, organization: { id: "fixture", name: "Studio North 2026" } };
const find = selector => document.querySelector(selector);

export async function companyScene(view, { render, edit, waitFor, summary, checkContrast }) {
  const disconnected = view === "saved";
  const working = view === "uploading";
  const failure = view === "failure" ? "Use a backup password between 12 and 1,024 characters." : undefined;
  const schedule = { enabled: disconnected || working, status: disconnected ? "paused" : working ? "running" : "off",
    ...(disconnected ? { message: "Daily backups will resume when this installation and the company connection are available." } : {}),
    ...(working ? { nextBackupAt: date, lastBackupAt: date - 86400000 } : {}) };
  const ready = { id, status: "ready", passwordRequired: view === "legacy", createdAt: date, appVersion: "1.0.1", sizeBytes: 2097152 };
  const bad = () => { throw Error("Unexpected company backup operation"); };
  const bridge = {
    state: async () => ({ schedule, busy: working, message: failure, ...(working ? { progress: { phase: "uploading", totalBytes: 2097152, bytesTransferred: 1966080 } } : {}) }),
    list: async () => ({ backups: [ready, { id: "fixture", status: "uploading" }], limits: { retainedSnapshots: 5, ownerQuotaBytes: 1073741824 }, usedBytes: 123456789 }),
    onState: () => () => {}, create: bad, delete: bad, configureSchedule: bad, restore: bad, cancel: bad,
    prepareRestore: async () => ({ id, summary }),
  };
  render(disconnected ? <SavedCompanyBackupSchedule bridge={bridge} /> : <ConnectedCompanyBackupSettings connection={connection} bridge={bridge} />);
  const toggle = await waitFor("[role=switch]");
  if (document.documentElement.lang.startsWith("ko") && getComputedStyle(find("[data-company-backup] p")).wordBreak !== "keep-all") throw Error("Korean word breaks");
  if (toggle.getAttribute("aria-checked") !== String(schedule.enabled)) throw Error("Wrong schedule switch");
  if (disconnected) {
    if (!document.body.textContent.includes(t("companyBackup.notice.waiting"))) throw Error("Missing saved schedule notice");
    return;
  }
  await waitFor("li code");
  if (find("li bdi")?.dir !== "ltr" || !find("li bdi").textContent.endsWith("MiB · 1.0.1")) throw Error("Wrong backup size or version");
  if (find("li code").textContent !== id || getComputedStyle(find("li code")).direction !== "ltr") throw Error("Bad archive identity");
  if (failure) {
    const alert = await waitFor("[role=alert]");
    if (alert.textContent !== t("companyBackup.transfer.invalid_password") || alert.textContent.includes(failure)) throw Error("Native failure translation");
    return;
  }
  if (view === "company" || working) return;
  const button = key => Array.from(document.querySelectorAll("button")).find(item => item.textContent.trim() === t(key));
  const deleting = view === "delete";
  const daily = view === "daily";
  (daily ? toggle : button(deleting ? "companyBackup.delete" : view === "companyCreate" ? "companyBackup.create" : "companyBackup.restore")).click();
  const dialog = await waitFor("dialog[open]");
  if (document.activeElement.id !== "company-backup-dialog-title" || dialog.scrollTop > 0) throw Error("Consent starts below title " + view);
  if (daily || view === "companyCreate") {
    if (!dialog.textContent.includes(email) || !dialog.textContent.includes(t("companyBackup.managedEncryption"))) throw Error("Missing consent details");
    if (daily) {
      if (!dialog.textContent.includes(t("companyBackup.schedulePassword"))) throw Error("Missing consequences of turning off");
      const checkbox = find("dialog input[type=checkbox]");
      const enable = button("companyBackup.enableSchedule");
      if (checkbox.checked || !enable.disabled) throw Error("Daily backup already enabled");
      checkbox.click();
      await waitFor("dialog button[type=submit]:enabled");
      checkbox.click();
      await waitFor("dialog button[type=submit]:disabled");
      find("dialog details").open = true;
    }
    return;
  }
  if (view === "legacy") {
    if (!find("dialog input[type=password]") || !button("backup.validate").disabled) throw Error("Missing legacy password");
    for (const sample of ["字".repeat(342), "short"]) {
      edit(find("dialog input[type=password]"), sample);
      if (!button("backup.validate").disabled || !dialog.textContent.includes(t("serverError.workspaceBackup.passwordLimits"))) throw Error("Legacy limit");
    }
    return;
  }
  if (!deleting) {
    if (find("dialog input[type=password]")) throw Error("Unexpected password");
    button("backup.validate").click();
    await waitFor("[data-backup-summary]");
  }
  const field = find("dialog input");
  const command = deleting ? "DELETE" : "REPLACE";
  const submit = find("dialog [data-company-destructive]");
  if (!field.closest("label").textContent.includes(command) || field.dir !== "ltr" || !submit.disabled) throw Error("Company confirmation");
  for (const text of [command.toLowerCase(), command + " ", command]) {
    edit(field, text);
    if (submit.disabled === (text === command)) throw Error("Invalid company confirmation state");
  }
  checkContrast(submit);
}
