import { t } from "./i18n";

const scoped = /^@(AICouncil|AITwin)\.([a-z][a-z0-9_-]{2,29})(?=\s|$)/i;
const paired = /^(@AICouncil(?:\.[a-z][a-z0-9_-]{2,29})?\s+)@AITwin\.([a-z][a-z0-9_-]{2,29})(?=\s|$)/i;

export function needsTwinContext(text: string) {
  return /^(?:\/council\s+--board-twin|@AICouncil(?:\.[a-z][a-z0-9_-]{2,29})?\s+@AITwin(?:\.[a-z][a-z0-9_-]{2,29})?)(?=\s|$)/i.test(text.trimStart());
}

export async function roomAdvisorText(text: string) {
  const line = text.trimStart();
  const first = scoped.exec(line);
  const second = paired.exec(line);
  if (!first && !second) return text;
  const current = await window.ogb?.personalAccount?.profile?.();
  if (!current?.username || current.usernameRequired ||
      [first, second].some(match => match && match[2]?.toLowerCase() !== current.username?.toLowerCase())) {
    throw new Error(t("settings.account.connectionFailed"));
  }
  return line.replace(paired, "$1@AITwin").replace(scoped, "@$1");
}
