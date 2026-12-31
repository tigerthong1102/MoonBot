import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";

const company = [
  "title", "exportPrivate", "add", "back", "name", "stage", "existing", "new", "template", "unknown", "custom",
  "saas", "agency", "shop", "advertising", "realEstate", "creativeMedia", "retail", "wholesale",
  "manufacturing", "construction", "foodService", "travel", "education", "healthcare",
  "beautyFitness", "agriculture", "transport", "software", "professional", "financial",
  "homeServices", "events", "nonprofit", "businessLabel", "goal", "product", "audience", "source",
  "priority", "deadline", "blocker", "customer", "question", "quote", "brand", "performance",
  "consent", "more", "preview", "save", "edit", "replace", "goalField", "roles", "yes", "no",
  "pause", "resume", "revoke", "retry", "opc_input_required",
] as const;

const browser = [
  "businessProfiles", "unavailable", "intro", "limited", "export", "delete", "clearScope",
  "revoked", "policy", "brief", "sales", "cash", "marketing", "week", "registration", "legalName",
  "number", "authority", "issuedOn", "registrationNote", "registrationConfirm",
  "registrationReload", "memoryAdd", "memoryLibrary", "memoryCompanies", "memory_kind",
  "memory_title", "memory_note", "memory_skill", "memory_noteText", "memory_license",
  "memory_image", "memory_approved", "memoryAllWork", "memoryWorkHelp", "memoryExplain",
  "memoryConfirm", "memoryUpload", "memoryApproved", "memoryMissing", "memoryExcerpt",
  "memoryManual", "opc_locked", "opc_limit", "opc_sensitive", "error", "opc_changed",
  "opc_invalid", "opc_stale", "verify", "resetPlan", "reviewContact", "consentField", "cashField",
  "cashSource", "sheet", "cashHelp", "cashPair", "opc_cash_invalid", "opc_cash_difference",
] as const;

const cash = [
  "opening", "in", "totalOut", "aiShare", "cloud", "subscription", "net", "closing", "count",
  "empty", "caution",
] as const;

export const profileMessageKeys: ReadonlyMap<string, LocaleKey> = new Map<string, LocaleKey>([
  ...company.map(key => [key, `kenGoal.company.${key}`] as const),
  ...browser.map(key => [key, `browserCompany.${key}`] as const),
  ...cash.map(key => [`kenGoal.cash.${key}`, `kenGoal.cash.${key}`] as const),
  ["loading", "history.loading"],
  ["opc_paused", "browserCompany.opc_locked"],
  ["opc_busy", "browserCompany.opc_locked"],
  ["request_too_large", "error.plain.tooLarge"],
  ["opc_disabled", "browserCompany.unavailable"],
  ["cancel", "common.cancel"],
  ["confirm", "approval.action.confirm"],
  ["discard", "memory.discard"],
  ["rename", "rail.rename"],
  ["profileLanguage", "kenGoal.profileLanguage"],
  ["locale", "settings.language.title"],
  ["updatedAt", "chat.preview.updated"],
  ["registrationSaved", "common.saved"],
  ["registrationDraft", "kenGoal.draft"],
  ["chooseFile", "browser.page.chooseFile"],
  ["undoFile", "common.undo"],
  ["search", "settings.search"],
  ["paused", "settings.aiTwin.paused"],
  ["chief", "chat.chiefOfStaff"],
  ["salesDesk", "kenGoal.sales"],
  ["finance", "kenGoal.finance"],
  ["growth", "kenGoal.marketing"],
  ["operations", "kenGoal.operations"],
  ["registrationSave", "common.save"],
  ["registrationClear", "common.delete"],
  ["memoryBack", "rail.back"],
  ["memorySave", "common.save"],
  ["memoryRemove", "common.delete"],
  ["memoryWork", "rail.localWork"],
  ["memory_location", "botAccess.phone.cap.location"],
  ["memory_file", "personalInbox.file"],
  ["memoryDownload", "attach.download"],
  ["memoryPrivate", "settings.aiTwin.private"],
]);

export function profileMessage(key: string, params?: Record<string, string | number>) {
  return t(profileMessageKeys.get(key) ?? "browserCompany.error", params);
}
