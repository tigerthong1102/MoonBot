// Modified for StartupBot.
import { APP_MENTIONS_MAX, parseAppMentions } from "../../shared/app-mentions.ts";
import { personWait } from "../../shared/person-wait.ts";
import type { Message } from "../store.ts";
import { parseFollowUp } from "../../shared/follow-up.ts";
import { parseMentionPicks } from "../../shared/room-mentions.ts";

/** Plain-send option: `answer: "never"` keeps the line from answering a card, and refuses while one waits. */
const ANSWER_NEVER = "never";

const WAITING_CARD_KINDS: ReadonlySet<string> = new Set(["question", "approval", "password", "sign-in"]);
/** A question, approval, sign-in or credential request still open in this conversation. */
export const waitsOnCard = (messages: readonly Message[]): boolean =>
  messages.some((message) => {
    const wait = personWait(message);
    return wait !== null && WAITING_CARD_KINDS.has(wait.kind);
  });

export const CARD_WAITING_BODY = {
  error: "a question, approval, sign-in or credential request is waiting in this conversation, so nothing was sent; answer it, then send again",
  code: "card_waiting",
};

function invalid(error: string) {
  return { ok: false as const, error };
}

export function parseBotMessageOptions(body: Record<string, unknown>, guarded: boolean) {
  const pressed = body.widgetAction !== undefined && body.widgetAction !== null;
  if (guarded && pressed) return invalid("guarded sends cannot answer a widget");
  const fromAnApp = body.appMessage !== undefined && body.appMessage !== null;
  if (guarded && fromAnApp) return invalid("guarded sends cannot speak for an app");
  if (pressed && fromAnApp) return invalid("send widgetAction or appMessage, not both");

  if (body.answer !== undefined && body.answer !== ANSWER_NEVER) {
    return invalid(`answer must be "${ANSWER_NEVER}" when set`);
  }
  const answerNever = body.answer === ANSWER_NEVER;
  if (answerNever && (guarded || pressed || fromAnApp)) {
    return invalid(`answer: "${ANSWER_NEVER}" applies only to a typed message`);
  }

  const pointing = body.pointed !== undefined && body.pointed !== null;
  if (pointing && (guarded || pressed || fromAnApp)) return invalid("only a typed message can carry what the person pointed at");
  const pageOpen = body.openPage !== undefined && body.openPage !== null;
  if (pageOpen && (guarded || pressed || fromAnApp)) return invalid("only a typed message can carry the page the person has open");
  const browserPageSent = body.page !== undefined && body.page !== null;
  if (browserPageSent && (guarded || pressed || fromAnApp)) return invalid("only a typed message can carry a page from the browser");

  const followUp = parseFollowUp(body.followUp);
  if (followUp === null) return invalid("followUp must be steer, queue or restart");
  const mentions = parseMentionPicks(body.mentions);
  if (mentions === null) return invalid("mentions must be a list of up to 20 bot ids");
  const apps = parseAppMentions(body.apps);
  if (apps === null) return invalid(`apps must be a list of up to ${APP_MENTIONS_MAX} app slugs`);
  if (followUp && (guarded || pressed || fromAnApp)) return invalid("only a typed message can choose how it meets the running turn");

  return {
    ok: true as const,
    pressed, fromAnApp, answerNever, pointing, pageOpen, browserPageSent,
    followUp, mentions, apps,
  };
}
