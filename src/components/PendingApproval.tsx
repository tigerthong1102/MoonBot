// Modified for StartupBot.
import { memo, useState, type ReactNode } from "react";
import { useStoreDispatch } from "@/state/store-select";
import { ChevronDown, Monitor, Send, ShieldCheck, TriangleAlert } from "lucide-react";
import { type Bot, type Message } from "@/state/store";
import { cn } from "@/lib/cn";
import { intlLocale, isolateLtr, t, tFromServer } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { SkillRequestPreview } from "@/components/SkillRequestPreview";
import { SkillBatchPreview } from "@/components/SkillBatchPreview";
import { titledCard, titledCardAction, toolLabel } from "./ApprovalCard";
import { ASK_DARK_PRIMARY, ASK_QUIET_ANSWER, ASK_QUIET_BUTTON, ASK_SECONDARY_BUTTON, AskDetail, AskHeader, AskKickerRow, askPrimary, type Asker } from "./AskCard";
import { approvalDetailText, outboundSummary } from "@/lib/approval-summary";
import { reviewedSkillSha256 } from "../../shared/skill-request";
import { awaitsScriptApproval } from "../../shared/routine-request";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { useInboxOrigin } from "./InboxLine";
import { cleanSiteName } from "../../shared/your-computer";
import { yourComputerAsk } from "@/lib/your-computer";
import { computerAskWords } from "@/lib/computer-ask";
import { DESKTOP_DOWNLOAD_URL } from "../../shared/computer-ask";

interface ApprovalLabels {
  [tool: string]: LocaleKey;
}

export interface Pending {
  message: Message;
  requestId: string;
  tool: string;
  allowKey?: string;
  allowSession?: boolean;
  commandAllowlist?: { command: string; cwd: string; providerInstanceId: string };
  detail: string;
  held?: string;
  heldCode?: string;
}

/** Security: the persisted payload is the marker; provider-authored tool names can collide with ours. */
export function isRoutineApproval(pending: Pending): boolean {
  return Boolean(pending.message.card?.routineRequest);
}

export function isSkillApproval(pending: Pending): boolean {
  return Boolean(pending.message.card?.skillRequest || pending.message.card?.skillBatch);
}

export function isProfileApproval(pending: Pending): boolean {
  return Boolean(pending.message.card?.profileRequest);
}

export function pendingApprovals(messages: Message[]): Pending[] {
  return messages
    // A routine card left open from before Triggers v2 can't be confirmed: trigger changes apply on their own. A bot's
    // routine script waits on its card for the person.
    .filter((m) => m.kind === "options" && m.card?.requestId && m.card.tool && !m.card.answered && !m.card.dismissed && !m.card.expired)
    .filter((m) => !m.card!.teamSetupRequest?.workBotOffer && (!m.card!.routineRequest || awaitsScriptApproval(m.card!.routineRequest)))
    .map((m) => ({
      message: m,
      requestId: m.card!.requestId!,
      tool: m.card!.tool!,
      allowKey: m.card!.allowKey,
      allowSession: m.card!.allowSession,
      commandAllowlist: m.card!.commandAllowlist,
      detail: approvalDetailText(m.card!),
      held: m.card!.held,
      heldCode: m.card!.heldCode,
    }));
}

function spokenTitle(title: string): string {
  return /[.!?。！？؟۔।॥…]$/u.test(title) ? title : title + ".";
}

export function spokenApprovalPrompt(pending: Pending, requester: string): string {
  const turnOn = computerAskWords(pending.message.card, requester);
  if (turnOn) return `${turnOn.line}. ${turnOn.reason}`;
  const ask = yourComputerAsk(pending.message.card, requester);
  if (ask) return `${ask.detail} ${ask.line}`;
  const card = pending.message.card;
  if (card && titledCard(card)) return t("approval.voice.titled", {
    requester,
    title: card.title,
    allow: titledCardAction(card),
    cancel: card.lendingLift ? card.options[1] ?? t("approval.action.cancel") : t("approval.action.cancel"),
  });
  if (card?.skillBatch) return t("approval.voice.titled", {
    requester,
    title: card.title.trim() || t("approval.aria.reviewSkill"),
    allow: t("approval.action.confirm"),
    cancel: t("approval.action.deny"),
  });
  if (card?.routineRequest) {
    const intro = t("approval.voice.routine", {
      requester, title: spokenTitle(card.title.trim() || t("approval.voice.defaultConfirmRoutine")),
    });
    return [intro, t("approval.voice.routineReview")].join(" ");
  }
  const isSkillRequest = isSkillApproval(pending);
  const isProfileRequest = isProfileApproval(pending);
  if (isSkillRequest) {
    const updating = pending.message.card?.skillRequest?.action === "update";
    const title = pending.message.card?.title.trim() || t(
      updating ? "approval.voice.defaultUpdateSkill" : "approval.voice.defaultEnableSkill",
    );
    return t("approval.voice.skill", {
      requester,
      title: spokenTitle(title),
      action: t(updating ? "approval.voice.actionUpdate" : "approval.voice.actionEnable"),
    });
  }
  if (isProfileRequest) {
    const profile = card?.profileRequest;
    if (!card?.title.trim() && profile && profile.targetBotId !== profile.botId) {
      return t("approval.voice.titled", {
        requester, title: t("approval.card.profileWantsToOther", { name: requester, target: profile.targetName }),
        allow: t("approval.action.confirm"), cancel: t("approval.action.cancel"),
      });
    }
    const title = card?.title.trim() || t("approval.voice.defaultUpdateProfile");
    return t("approval.voice.profile", { requester, title: spokenTitle(title) });
  }
  return t("approval.voice.command", { requester, tool: toolLabel(pending.tool), detail: card ? approvalDetailText(card) : pending.detail });
}

function label(pending: Pending): string {
  const card = pending.message.card;
  if (card && titledCard(card)) return card.title;
  if (card?.skillBatch) return card.title.trim() || t("approval.aria.reviewSkill");
  if (card?.routineRequest) return t(card.routineRequest.operation.action === "create" ? "approval.label.confirmRoutine" : "approval.label.confirmRoutineChange");
  if (isSkillApproval(pending)) {
    return pending.message.card?.skillRequest?.action === "update"
      ? t("approval.label.updateSkill")
      : t("approval.label.enableSkill");
  }
  if (isProfileApproval(pending)) {
    return t("approval.label.confirmProfileChange");
  }
  const nice: ApprovalLabels = {
    Bash: "approval.label.commandRequested",
    shell: "approval.label.commandRequested",
    Read: "approval.label.fileReadRequested",
    Write: "approval.label.fileChangeRequested",
    Edit: "approval.label.fileChangeRequested",
    edit: "approval.label.fileChangeRequested",
  };
  const key = nice[pending.tool];
  return key ? t(key) : t("approval.label.requested");
}

const COMMAND_TOOLS = new Set(["Bash", "shell"]);

function isDurable(pending: Pending): boolean {
  const card = pending.message.card;
  return isSkillApproval(pending) || isProfileApproval(pending) ||
    titledCard(card) || Boolean(card?.modelRequest);
}

/** What will happen, in plain words; the command shown whole when it is what will run, and everything the card holds
 * behind Details. */
function approvalWords(pending: Pending, botName?: string): { line: string; summary?: string; inline?: string; note?: string; detail: string } {
  const card = pending.message.card;
  const outbound = card ? outboundSummary(card) : undefined;
  const turnOn = computerAskWords(card, botName ?? t("approval.someone"));
  if (turnOn) return { line: turnOn.line, summary: turnOn.why ?? turnOn.reason, ...(turnOn.why ? { note: turnOn.reason } : {}), detail: "" };
  const ask = yourComputerAsk(card, botName);
  const detail = (pending.commandAllowlist?.command ?? ask?.detail ?? (card ? approvalDetailText(card) : pending.detail)).trim();
  if (outbound) return { line: outbound.headline, ...(outbound.summary ? { summary: outbound.summary } : {}), detail };
  if (ask) return { line: ask.line, note: ask.detail, detail: "" };
  if (card?.mcpRequest || card?.lendingLift) return { line: card.title, inline: detail, detail };
  if (isRoutineApproval(pending)) return { line: label(pending), inline: detail, detail };
  if (isDurable(pending)) return { line: label(pending), detail };
  const action = COMMAND_TOOLS.has(pending.tool) ? t("approval.tool.runCommand") : toolLabel(pending.tool);
  return { line: botName ? t("approval.card.namedWantsTo", { name: botName, action }) : label(pending), inline: detail, detail };
}

/** An inbox's copy names the conversation it was asked in, as the way back there. */
function CopyHeader({ message, asker, line }: { message: Message; asker: Asker; line: ReactNode }) {
  return <AskHeader asker={asker} line={line} origin={useInboxOrigin(message)} />;
}

export const PendingApprovalPanel = memo(function PendingApprovalPanel({
  pending,
  count,
  index,
  botName,
  asker,
  actions,
  more,
  threadId,
}: {
  pending: Pending;
  count: number;
  index: number;
  botName?: string;
  /** The bot that asks, whose face leads the card. */
  asker?: Asker;
  actions?: ReactNode;
  more?: ReactNode;
  locale?: string;
  threadId?: string;
}) {
  const [open, setOpen] = useState(false);
  const outbound = pending.message.card ? outboundSummary(pending.message.card) : undefined;
  const heldNote = outbound?.opaque && pending.heldCode === "approval.held.outbound"
    ? t("approval.opaqueCode")
    : tFromServer(pending.heldCode, pending.held);
  const { line, summary, inline, note, detail } = approvalWords(pending, botName ?? asker?.name);
  const site = cleanSiteName(pending.message.card?.yourComputer?.site);
  const start = site ? line.indexOf(site) : -1;
  let heading: ReactNode = line;
  if (site && start >= 0) {
    const rest = line.slice(start + site.length);
    const stop = rest.match(/^[.。]/u)?.[0] ?? "";
    heading = <>{line.slice(0, start)}<bdi dir="ltr" className="inline-block max-w-full"><span data-approval-site="">{site}</span>{stop}</bdi>{rest.slice(stop.length)}</>;
  }
  const detailsId = `approval-details-${pending.requestId}`;
  const hidden = detail && detail !== inline ? detail : "";
  const skill = pending.message.card?.skillRequest;
  const batch = pending.message.card?.skillBatch;
  const placeCard = Boolean(pending.message.card?.computerAsk);
  return (
    <div
      role="region"
      aria-label={
        isSkillApproval(pending)
          ? t("approval.aria.pendingSkill")
          : isRoutineApproval(pending)
            ? t("approval.aria.pendingRoutine")
            : isProfileApproval(pending)
              ? t("approval.aria.pendingProfile")
              : t("approval.aria.pending")
      }
      data-ask-card="approval" data-look="approval-card" data-shell={placeCard ? "kicker" : undefined}
      className={placeCard ? "px-4 pb-4 pt-3.5" : "px-4 pb-3.5 pt-3"}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-2" aria-live="polite">
        <div className={site ? "min-w-0 grow shrink-0 basis-[min(100%,230px)]" : "min-w-0 flex-1"}>
          {placeCard ? <AskKickerRow kicker={{ icon: <Monitor />, label: line }} /> : asker ? pending.message.inbox?.origin ? <CopyHeader message={pending.message} asker={asker} line={heading} /> : <AskHeader asker={asker} line={heading} /> : (
            <div className="flex items-center gap-1.5 text-[13px] leading-[18px] text-ink-secondary">
              <ShieldCheck size={15} className="shrink-0" aria-hidden="true" /><span className="min-w-0 [overflow-wrap:anywhere]">{heading}</span>
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 empty:hidden">
          {count > 1 && (
            <span className="shrink-0 rounded-full bg-ink/[0.06] px-2 text-[12px] leading-5 tabular-nums text-ink-secondary">
              {t("approval.position", { index: (index + 1).toLocaleString(intlLocale()), count: count.toLocaleString(intlLocale()) })}
            </span>
          )}
          {(hidden || skill || batch || more) && (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={detailsId}
              aria-label={open ? t("approval.applied.hideDetails") : t("approval.applied.details")}
              title={open ? t("approval.applied.hideDetails") : t("approval.applied.details")}
              onClick={() => setOpen((value) => !value)}
              className={cn(ASK_QUIET_BUTTON, "w-7 px-0")}
            >
              <ChevronDown size={16} aria-hidden="true" className={cn("motion-safe:transition-transform", open && "rotate-180")} />
            </button>
          )}
        </div>
      </div>
      {summary && <p dir="auto" className={cn("break-words text-[15px] leading-[22px] text-ink", placeCard ? "mt-2 font-semibold" : "mt-1.5 font-medium")}>{summary}</p>}
      {inline && <AskDetail text={inline} mono label={t("approval.aria.reviewDetails")} />}
      {note && <p dir="auto" data-computer-ask-reason className="mt-1 break-words text-[13px] leading-[18px] text-ink-secondary">{note}</p>}
      {heldNote && (outbound ? (
        <p className="mt-2 flex items-center gap-1.5 text-[13px] leading-[18px] text-warning">
          <Send size={13} aria-hidden="true" className="shrink-0" />
          <span>{heldNote}</span>
        </p>
      ) : (
        <p className="mt-2 flex items-start gap-1.5 text-[13px] leading-[18px] text-warning">
          <TriangleAlert size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
          <span>{heldNote}</span>
        </p>
      ))}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">{actions}</div>
      <div id={detailsId} hidden={!open} className="mt-3 space-y-2">
        {hidden && (
          <pre tabIndex={0} aria-label={t("approval.aria.reviewDetails")}
            className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-ink/[0.045] px-3 py-2 font-mono text-[12px] leading-[18px] text-ink-secondary">
            {hidden}
          </pre>
        )}
        {skill && <SkillRequestPreview request={skill} />}
        {batch && <SkillBatchPreview batch={batch} threadId={threadId} interactive />}
        {more}
      </div>
    </div>
  );
});

export function PendingApprovalActions({
  pending,
  threadId,
  bot,
  onCancelTurn,
  part,
  tag,
  singleDecision,
}: {
  singleDecision?: { start(): void; failed(): void };
  pending: Pending;
  threadId: string;
  bot?: Bot;
  onCancelTurn: () => void;
  part?: "primary" | "more";
  /** Marks each answer for the surface that shows it, as data-<tag>-action. */
  tag?: string;
}) {
  const dispatch = useStoreDispatch();
  const ownerOrAdmin = useOwnerOrAdmin();
  const isRoutineRequest = isRoutineApproval(pending);
  const isSkillRequest = isSkillApproval(pending);
  const isProfileRequest = isProfileApproval(pending);
  const titled = titledCard(pending.message.card);
  const durableRequest = isRoutineRequest || isSkillRequest || isProfileRequest || titled;
  const canRememberCommand = ownerOrAdmin === true && !durableRequest && !pending.allowKey && Boolean(pending.commandAllowlist);
  const reviewedSha256 = pending.message.card?.skillRequest
    ? reviewedSkillSha256(pending.message.card.skillRequest)
    : undefined;
  const batch = pending.message.card?.skillBatch;
  const batchReviewed = batch ? Object.fromEntries(batch.items.filter((item) => item.status === "pending").flatMap((item) => {
    const sha256 = reviewedSkillSha256(item);
    return sha256 ? [[item.stagedId, sha256]] : [];
  })) : undefined;
  const decide = (behavior: "allow" | "deny", always = false, rememberCommand = false) => {
    singleDecision?.start();
    dispatch({
      ...(singleDecision ? { onError: singleDecision.failed } : {}),
      type: "decideRequest",
      threadId,
      requestId: pending.requestId,
      behavior,
      message: behavior === "deny" ? "Denied by the user." : undefined,
      reviewedSha256: behavior === "allow" ? reviewedSha256 : undefined,
      reviewedSha256ByStage: behavior === "allow" ? batchReviewed : undefined,
      skillDecisions: batch && behavior === "allow"
        ? Object.fromEntries(batch.items.filter((item) => item.status === "pending").map((item) => [item.stagedId, "allow"]))
        : undefined,
      alwaysAllow: always && bot && pending.allowKey ? { botId: bot.id, key: pending.allowKey } : undefined,
      always: always && !pending.allowKey && pending.allowSession ? true : undefined,
      rememberCommand: rememberCommand || undefined,
    });
  };

  const allow = askPrimary(bot?.color);
  const marked = (action: string) => (tag ? { [`data-${tag}-action`]: action } : {});
  const showPrimary = part !== "more";
  const showMore = part !== "primary";
  const turnOn = computerAskWords(pending.message.card, bot?.name ?? t("approval.someone"));
  if (turnOn) {
    if (!showPrimary) return null;
    return (
      <>
        {turnOn.getApp && (
          <a key="get" {...marked("get-app")} href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noreferrer" className={ASK_SECONDARY_BUTTON}>{turnOn.getApp}</a>
        )}
        <button key="deny" {...marked("deny")} type="button" onClick={() => decide("deny")} className={turnOn.turnOn ? ASK_SECONDARY_BUTTON : ASK_QUIET_ANSWER}>
          {t("computerAsk.action.notNow")}
        </button>
        {turnOn.turnOn && (
          <button key="allow" {...marked("allow")} type="button" onClick={() => decide("allow")} className={ASK_DARK_PRIMARY}>{turnOn.turnOn}</button>
        )}
      </>
    );
  }
  const always = durableRequest || singleDecision ? null
    : bot && pending.allowKey
      ? { label: t("approval.action.alwaysAllow"), name: t("approval.action.alwaysAllow"), hint: t("approval.action.stopAsking", { name: bot.name, key: isolateLtr(pending.allowKey) }), run: () => decide("allow", true) }
      : canRememberCommand && pending.commandAllowlist
        ? { label: t("approval.action.alwaysAllow"), name: t("approval.action.alwaysAllowCommand"), hint: t("approval.action.alwaysAllowCommandHint", { cwd: isolateLtr(pending.commandAllowlist.cwd) }), run: () => decide("allow", false, true) }
        : !pending.allowKey && pending.allowSession
          // Nothing is saved for this one: it lasts while the AI's session does, and the button says so.
          ? { label: t("approval.action.allowSession"), name: t("approval.action.allowSession"), hint: t("approval.action.alwaysAllowSessionHint"), run: () => decide("allow", true) }
          : null;
  const more = showMore && !durableRequest ? [
    <button key="cancel" type="button" onClick={onCancelTurn} className={ASK_QUIET_ANSWER}>
      {t("approval.action.cancelTurn")}
    </button>,
  ] : [];
  const primary = showPrimary ? [
    always && <span key="scope" data-approval-scope="" className="basis-full text-start text-[12px] leading-[18px] text-ink-secondary [overflow-wrap:anywhere]">{always.hint}</span>,
    always && (
      <button
        key="always"
        type="button"
        onClick={always.run}
        aria-label={always.name}
        aria-description={always.hint}
        className={ASK_QUIET_ANSWER}
      >
        {always.label}
      </button>
    ),
    <button
      key="deny"
      {...marked("deny")}
      type="button"
      onClick={() => decide("deny")}
      autoFocus={titled}
      className={ASK_SECONDARY_BUTTON}
    >
      {pending.message.card?.lendingLift ? pending.message.card.options[1] : isRoutineRequest || isProfileRequest || titled ? t("approval.action.cancel") : t("approval.action.deny")}
    </button>,
    <button
      key="allow"
      {...marked("allow")}
      type="button"
      onClick={() => decide("allow")}
      disabled={batch ? batch.items.some((item) => item.status === "pending" && !reviewedSkillSha256(item)) : isSkillRequest && !reviewedSha256}
      className={allow.className}
      style={allow.style}
    >
      {titled && pending.message.card ? titledCardAction(pending.message.card) : batch ? t("approval.action.confirm") : isSkillRequest
        ? pending.message.card?.skillRequest?.action === "update"
          ? t("approval.action.update")
          : t("approval.action.enable")
        : isRoutineRequest || isProfileRequest
          ? t("approval.action.confirm")
          : t("approval.action.allowOnce")}
    </button>,
  ].filter(Boolean) : [];
  if (part === "primary") return <>{primary}</>;
  if (part === "more") return more.length ? <div className="flex flex-wrap items-center gap-2">{more}</div> : null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {more}
      {primary}
    </div>
  );
}
