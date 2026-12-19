/** Wire text stored in existing .ombbackup manifests. Keep it stable across releases.
 * The renderer localizes known notes and preserves unknown ones from other versions. */
export const backupExclusions = {
  identity: "Device pairing, server identity, live leases and runtime files (existing destination identities are preserved).",
  credentials: "Saved credentials, provider and MCP connections, managed provider login homes and browser login profiles are not transferred. Destination connections are preserved; reconnect on a new device.",
  tools: "Downloaded tools and caches (they can be installed again), and recorded browser step screenshots (export them from a conversation to keep them).",
  dependencies: "Installed dependency folders (node_modules, Python virtual environments), Python bytecode caches, browser profiles, symbolic links inside conversation work folders, and links in bot folders to missing or external targets. Reinstall or recreate them in the project.",
  external: "External project folders, CLI login homes, browser session homes, OS keychains, companion devices and other servers.",
  disks: "VM/container disk layers and remote cloud data; durable files inside this workspace are included.",
  drafts: "Private bot configuration drafts, their test questions and paused workflow runs stay on the original server.",
  waits: "Waits bots set up: they end within a week, so ask the bot again after restoring.",
};

export const backupWarnings = {
  editors: "Stop external editors and managed desktops before exporting; files written outside this server cannot be frozen by the backup gate.",
  privacy: "Conversation text and user files are not redacted and may contain secrets you pasted. Keep the encrypted backup private.",
  restore: "Restoring pauses routines, webhooks and calendar calls, ends every wait, and does not resume pending delegations, queued chat messages or queued runs. Definitions and historical receipts are retained; review before enabling them again.",
  private: "Members' private chats are theirs alone and are not in this export: their conversations, what bots remember from them, their own StartupBot and their About you stay out, and so do the bots' Data tables, which don't record whose chat loaded them.",
};

/** The count precedes each fragment. Path examples, when present, follow it and end with a period. */
export const countedWarnings = {
  skills: " managed skill discovery link(s) were omitted and are recreated by the app.",
  dependencies: " installed dependency folder(s) (node_modules or Python virtual environments) were omitted; reinstall them in the project after restoring.",
  moved: " top-level item(s) of the data folder link to another place and were saved as copies of what they point to; restoring puts them back as regular folders and files: ",
  copied: " symbolic link(s) inside a workspace were saved as copies of what they point to; restoring creates regular files and folders there.",
  profiles: " browser profile folder(s) in bot folders were left out with their sign-ins, cookies and caches; sign in again after restoring: ",
  links: " symbolic link(s) in bot folders were left out because they point to nothing or outside this backup: ",
  workLinks: " symbolic link(s) in conversation work folders were omitted; what they point to is outside this backup.",
};
