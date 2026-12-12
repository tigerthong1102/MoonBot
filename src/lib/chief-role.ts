import { CEO_TITLE } from "../../shared/default-bot";
import { t } from "./i18n";

export function chiefRole(bot: { title?: string }) {
  return bot.title?.trim() === CEO_TITLE ? CEO_TITLE : t("chat.chiefOfStaff");
}
