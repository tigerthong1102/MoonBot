import { intlLocale, t } from "@/lib/i18n";
import { titledCard } from "./ApprovalCard";
import { isSkillApproval, spokenApprovalPrompt, type Pending } from "./PendingApproval";

export function callApprovalPrompt(approval: Pending, name: string, group: boolean) {
  const card = approval.message.card;
  if (!isSkillApproval(approval) || titledCard(card)) return spokenApprovalPrompt(approval, name);
  if (card?.skillBatch) return t(group ? "call.approval.groupSkillBatch" : "call.approval.skillBatch", { name });
  switch (card?.skillRequest?.action) {
    case "update": return t(group ? "call.approval.groupSkillUpdate" : "call.approval.skillUpdate", { name });
    case "rename": return t(group ? "call.approval.groupSkillRename" : "call.approval.skillRename", { name });
    default: return t(group ? "call.approval.groupSkillEnable" : "call.approval.skillEnable", { name });
  }
}

export function callDecisionRetry(open: { skill: boolean; batch: boolean }, group: boolean) {
  if (!open.skill) return t("call.approval.retry");
  if (open.batch) return t(group ? "call.approval.groupBatchReview" : "call.approval.batchReview");
  return t(group ? "call.approval.groupSkillReview" : "call.approval.skillReview");
}

export function callDecisionFailed(routine: boolean, error: string) {
  const detail = error.trim().slice(0, 240);
  if (!detail) return t(routine ? "call.approval.routineSaveFailed" : "call.approval.saveFailed");
  return t(routine ? "call.approval.routineSaveFailedDetail" : "call.approval.saveFailedDetail", { detail });
}

export function callQuestion(name: string, subtitle: string, choices: string[]) {
  const text = subtitle.trim();
  const locale = intlLocale();
  const period = /^(zh|ja)\b/.test(locale) ? "。" : /^hi\b/.test(locale) ? "।" : ".";
  const detail = !text || /[.!?。！？؟۔।॥…][”’"')»」』）]*$/u.test(text) ? text : text + period;
  if (!choices.length) return t("call.question.ask", { name, detail });
  const options = new Intl.ListFormat(locale, { type: "disjunction" }).format(choices);
  const prompt = t("call.question.options", { name, detail, options });
  return /[.!?。！？؟۔।॥…][”’"')»」』）]*$/u.test(options) && (prompt.endsWith(options + ".") || prompt.endsWith(options + "。"))
    ? prompt.slice(0, -1) : prompt;
}
