/** A Settings page (`SettingsPageId`) or an older page name that `settings-index.ts` sends to its new page and section. */
export type AppSettingsSection = SettingsPageId
  | "businessProfiles" | "desktopWorkspaces" | "organization" | "cloudAccount" | "experimental" | "connections" | "decisionModel" | "imageGeneration"
  | "engines" | "companion" | "remote" | "computer" | "logins" | "botAccess" | "activity" | "backups" | "workspaces"
  | "skills" | "import" | "updates" | "phone" | "notifications" | "aiTwin";
export type SettingsPageId = "overview" | "skills" | "devices" | "ai" | "bots" | "desktops" | "vault" | "usage" | "transfer" | "storage" | "data" | "people"
  | "installations" | "account" | "plan" | "app" | "general" | "appearance" | "privacy" | "features";

export type BotSettingsSection =
  | "overview"
  | "identity"
  | "slack"
  | "soul"
  | "skills"
  | "memory"
  | "library"
  | "routines"
  | "access" | "vault"
  | "model"
  | "permissions"
  | "voice"
  | "visibility"
  | "history"
  | "usage";
