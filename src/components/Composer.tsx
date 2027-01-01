// Modified for StartupBot.
import { ActionIcon } from "@/components/ActionIcon";
import { Phone as DesktopCallIcon } from "lucide-react";
import { useState } from "react";
import { ZaloOwnerNotice } from "./ZaloOwnerNotice";
import { BrowserVoiceDialog } from "./BrowserVoice";
import { CouncilPicker } from "./CouncilPicker";
import { MobileDraftReceiver } from "./MobileDraftReceiver";
import { ComposerSourceLines } from "./ComposerSourceLines";
import { groupDisplayName } from "@/lib/group-name";
import { FollowConversationSide } from "./TeamSideSwitch";
import { BrowserTeach } from "./BrowserTeach";
import { DismissWarning } from "./DismissWarning";
import { composerOrderStyle } from "@/lib/composer-layout";
import { ComposerForkError } from "./ComposerFork";
import { SideQuestionDrawer } from "./SideQuestionDrawer";
import { Paperclip, Square } from "lucide-react";
import { VoiceMessageMic } from "./VoiceMessageMic";
import { visibleMessages } from "@/state/store";
import { cn } from "@/lib/cn";
import { tapHaptic } from "@/lib/haptics";
import { ELEVATED_CARD, ELEVATED_COMPOSER, ELEVATED_FLOAT } from "./elevated";
import { activeLocale, t } from "@/lib/i18n";
import { randomUuid } from "@/lib/random-uuid";
import { isDictationToggle } from "@/lib/keyboard-shortcuts";
import { applyComposerListKey } from "@/lib/composer-list";
import { imeComposing, sendsMessage } from "@/lib/send-key";
import { alternateSend, alternateSendLabel } from "@/lib/follow-up";
import { followUpChoices } from "../../shared/follow-up";
import { changeDraftAttachmentPending } from "@/lib/drafts";
import { MentionMenu, typedSpaceAgain } from "./MentionMenu";
import { SlashCommandMenu } from "./SlashCommandMenu";
import { ComposerFailedSends } from "./ComposerFailedSends";
import { MentionTextarea } from "./MentionTextarea";
import { SUGGESTION_HINT_ID, SuggestedReplyGhost } from "./SuggestedReplyGhost";
import { ComposerAttachments } from "./ComposerAttachments";
import { ConfirmDialog } from "./ConfirmDialog";
import { PointedChips } from "./app/PointedChips";
import { SetupRequestChip, setupRequestPlaceholder } from "./SetupOffer";
import { requeueFileComments } from "@/lib/pointed-chips";
import { type CitationAttachment } from "@/lib/citations";
import { BrowserMediaDialog } from "./BrowserMedia";
import { ComposerAdvancedTools } from "./ComposerAdvancedTools";
import { approvalModeFor } from "../../shared/approval-mode";
import { jevRoomRoutingOn } from "@/lib/group-routing";
import { composerPlaceholder, SIMPLE_COMPOSER, SIMPLE_CONTROL } from "./composer-simple";
import { ComposerSendButton } from "./ComposerSendButton";
import { ComposerContextMenu } from "./ComposerContextMenu";
import { PendingApprovalActions, PendingApprovalPanel } from "./PendingApproval";
import { CallButton } from "./CallView";
import { GroupCallButton } from "./GroupCallView";
import { ApprovalChip, ComposerPlusMenu, GoalToggle } from "./ComposerPlusMenu";
import { PlaceMark } from "./PlaceChip";
import { PhonePlus } from "./PhonePlus";
import { ComposerReplyStrip } from "./ReplyQuote";
import { escapeCancelsReply } from "@/lib/replies";
import { QueuedComposerMessages, doubleEnterSteersQueue } from "./ComposerQueuedMessages";
import { departmentChoices, teamDepartmentChoices } from "@/lib/mentions";
import { useComposerController } from "./use-composer-controller";
import type { ComposerProps } from "./composer-types";
import { PaidPlanModelPicker } from "./PaidPlanChat";
import { PlanSignInAgain } from "./StartupBotPlanStatus";
import { usePaidRecovery } from "./paid-recovery";
import { noteLiveReplyEvent } from "@/state/live-reply";

function DiscardInterruptedDraft({ disabled, discard }: {disabled: boolean; discard(): void}) {
  const [asking, setAsking] = useState(false);
  const name = t("chat.draftBlock.title");
  return <>
    <button type="button" data-paid-discard="" disabled={disabled} className="ms-3 min-h-8 text-danger underline"
      onClick={() => setAsking(true)}>{t("sidebar.archived.deleteAria", {name})}</button>
    <ConfirmDialog open={asking} title={t("sidebar.confirm.deleteTitle", {name})} body={t("browserMedia.unknown")}
      confirmLabel={t("common.delete")} confirmDisabled={disabled} onCancel={() => setAsking(false)}
      onConfirm={() => { setAsking(false); if (!disabled) discard(); }} />
  </>;
}

export function Composer(props: ComposerProps) {
  const {
    paidPlan, ordinaryEmpty, simpleDock, canSearch, searchCommand, text, viFollow, editText,
    web, canLearn, webLesson, draftId, group, bot,
    reading, cancelReading, photoOwners, extractText, showLesson, nextText, guest, locked, mediaKind, chooseMedia,
    threadId, state, remoteClient, attachments, busy: normalBusy, blocking,
    replyTo, attachmentPending, channelMode, voice, setVoice, setCaret, startInline,
    armTurn, inputRef, readTurn, pendingImage, removePicture, setAttachmentNotice,
    speechError, dismissSpeechError, side, fork, send: sendNormal, failedSends,
    retryFailedSend, commandListRef, commandMotion, commandCandidates, highlight, pickCommand,
    setHighlight, activation, mentionListRef, mentionMotion, candidates, unmatched,
    pickMention, approval, approvalBot, approvals, interruptTurn: interruptNormal, removeAttachment,
    editAttachments, placed, filesThere, addAttachments, displayPasteInChatBox, engineSupportsImages,
    portable, attachmentNotice, uploadImage, queuedMessages, dispatch, canSteerQueued,
    roomSteers, steerQueued, canSteer, queuedImagesNeedStop, steering, editQueued,
    draftText, editDraft, singleRow, shellRef, multiline, openWebVoice,
    onMedia, fileInput, goal, webFind, teachTask, approvalChoice,
    modeBot, place, onClearReply, stacked, pickFiles,
    profile, composerTask, suggestion, composerFocus, members, bots,
    appChoices, teammates, recording, stopDictation, spaceAfterPick, setDismissedAt,
    setDismissedSlashAt, handlePaste, sendKey, threadCommand, commandPickerOpen, slash,
    mentionPickerOpen, mention, micShown, micClick, allowVoiceMessage, attachVoice, hasContent, onEditLast,
    quickSteer, steerAgainUntilRef, pendingCount, sendable, followUpFor, caret,
    escapeBlurs, advanced, steersNow, busyName, sendLabel, onSendGroup,
    callShown, pinPlace, composerLayout, stoppable: normalStoppable, mayStop: normalMayStop, stopInSlot,
    slot, contextMenu, sendNames, followUpDefault, approvalDialogs, threadCommandDialog, zalo
  } = useComposerController(props);
  const transcript = props.paidTranscript;
  const [paidNotice, notice] = useState<{key?:string; text:string}>();
  const setPaidPlanError = (message:string) => notice({key:paidPlan.draft.key, text:message});
  const paidPlanError = paidPlan.draft.key && paidNotice?.key === paidPlan.draft.key && paidNotice.text;
  const paid = paidPlan.enabled, files = paidPlan.files;
  const photos = paidPlan.draft.files.photos;
  const denied = files.denied || paidPlan.draft.rejectedForSize;
  const recovery = state.config?.automaticRecovery;
  const backup = bot?.fallback?.[0] ?? (recovery?.enabled ? recovery.backup : undefined);
  const busy = normalBusy || paidPlan.busy;
  const [choosingFile, chooseFile] = useState<string>();
  const handoff = usePaidRecovery({bot, instances:state.instances, config:state.config, transcript, leave:paidPlan.leaveEmptyPlan,
    empty: paid && paidPlan.draft.verified && ordinaryEmpty && !busy && !recording && !locked && !group &&
      !text && !files.payload && !files.pending && !files.notice && !paidPlan.needsConfirmation && !paidPlan.draft.held && !paidPlanError &&
      !transcript?.history.length && choosingFile !== paidPlan.draft.key });
  const stoppable = normalStoppable || paidPlan.busy;
  const mayStop = normalMayStop || paidPlan.busy;
  const interruptTurn = () => paidPlan.busy ? paidPlan.cancel() : interruptNormal();
  const connectApps = zalo.open ? () => dispatch({ type: "togglePlugins", open: true, surface: "apps" }) : undefined;
  const send = async (followUp?: Parameters<typeof sendNormal>[0], fromCiteCard = false, confirm = false) => {
    if (!paidPlan.enabled) return sendNormal(followUp, fromCiteCard);
    if (paidPlan.unavailable || denied || files.pending) return;
    const question = text.trim() || files.prompt;
    if (paidPlan.isBusy() || !question || !bot || group || !transcript || !paidPlan.accountId || locked || normalBusy) return;
    if (question.length > 1000) {
      setPaidPlanError(t("chat.citation.commentTooLong", { count: 1000 }));
      return;
    }
    const owner = paidPlan.accountId;
    if (!transcript.paidMode || transcript.owner !== owner) return;
    if (recording) stopDictation();
    const restore = paidPlan.takePrompt(confirm);
    if (!restore) return;
    const sendId = randomUuid();
    const streamId = randomUuid();
    const userMessage = { id: sendId, role: "user" as const, kind: "text" as const, text: question, at: Date.now(), parentId: null, sendId };
    const recent = transcript.history;
    const privateThread = `paid:${streamId}`;
    transcript.update(userMessage, undefined, privateThread);
    setPaidPlanError("");
    files.dismiss();
    let answer = "", seq = 0, finished = false;
    const finish = (ok: boolean) => {
      finished = true;
      noteLiveReplyEvent({ type: "turn.completed", eventId: `${streamId}:end`, provider: "startupbot-paid-plan", threadId: privateThread, turnId: streamId, createdAt: new Date().toISOString(), ok });
    };
    noteLiveReplyEvent({ type: "turn.started", eventId: `${streamId}:start`, provider: "startupbot-paid-plan", threadId: privateThread, turnId: streamId, createdAt: new Date().toISOString() });
    try {
      await paidPlan.start({ id: sendId, streamId, accountId: owner, text: question, ...(recent.length ? { history: recent } : {}) }, {
        delta: (delta) => {
          answer += delta;
          seq += 1;
          noteLiveReplyEvent({ type: "content.delta", eventId: `${streamId}:${seq}`, provider: "startupbot-paid-plan", threadId: privateThread, turnId: streamId, itemId: streamId, createdAt: new Date().toISOString(), streamKind: "assistant_text", delta });
        },
        done: (_actualModel, historyTruncated, truncated) => {
          if (truncated) setPaidPlanError(t("mobileChat.limited"));
          else if (historyTruncated) setPaidPlanError(t("chat.compactionExcerptTitle"));
          finish(true);
          if (!answer.trim()) {
            transcript.remove(sendId);
            restore();
            return;
          }
          const message = { id: randomUuid(), role: "bot" as const, kind: "text" as const, text: answer, at: Date.now(), parentId: userMessage.id,
            turnId: streamId, itemId: streamId };
          transcript.update(userMessage, message);
        },
        error: (reason) => {
          finish(false);
          transcript.remove(sendId);
          if (reason === "too_large" && !answer) return restore("too_large");
          restore();
          if (reason !== "thread_changed") setPaidPlanError(reason === "owner_changed" ? t("accounts.signInAgain") : reason === "timeout" ? t("error.plain.timeout") : t("widget.sendFailed"));
        },
      });
    } catch {
      if (finished) return;
      transcript.remove(sendId);
      finish(false);
      setPaidPlanError(t("widget.sendFailed"));
      restore();
    }
  };
  const hasMedia = !!pendingImage || (web && attachments.some(a => a.kind === "paste" && a.webFileName));
  const planTools = transcript && !group && !locked && <>
    <PaidPlanModelPicker available={paidPlan.available} models={paidPlan.models} model={paidPlan.model} enabled={paidPlan.enabled} busy={paidPlan.busy || recording} locked={paidPlan.locked}
      ownProvider={state.instances.find(i=>i.instanceId === bot?.modelSelection.instanceId)?.displayName}
      backup={backup?.model} recovery={handoff.option} onDisable={() => { files.cancel(); chooseFile(undefined); paidPlan.setEnabled(false); }} onChoose={paidPlan.chooseModel} />
    {paid && <button type="button" className="grid size-8 shrink-0 place-items-center rounded-full text-ink-secondary hover:bg-raised disabled:opacity-50"
      aria-label={t("composer.attachFiles")} title={t(files.accept ? "composer.attachFiles" : "server.roomCouncil.textOnly")}
      disabled={paidPlan.busy || !paidPlan.draft.verified || files.pending} onClick={() => {
        if (!files.open() || !fileInput.current) return;
        chooseFile(paidPlan.draft.key);
        fileInput.current.addEventListener("cancel", () => chooseFile(undefined), {once:true});
        fileInput.current.click();
      }}>
      <Paperclip size={17} aria-hidden />
    </button>}
  </>;
  const draftAttachments = (
    <ComposerAttachments
      key={paid ? paidPlan.draft.key ?? "waiting" : "ordinary"}
      threadId={threadId}
      onBrowserDrop={web || paid ? pickFiles : undefined}
      browserPhotos={paid && photos ? {photos:photos.images, owners:photos.owners, reading:files.pending, remove:files.removePhoto, extractText} : pendingImage ? {
        photos: typeof pendingImage === "string" ? [pendingImage] : pendingImage,
        owners: photoOwners, route: group ? undefined : bot?.imageModelSelection?.model,
        reading: !!reading, remove: removePicture, extractText,
      } : undefined}
      items={attachments}
      onAdd={placed ? filesThere : addAttachments}
      onRemove={paid ? files.remove : removeAttachment}
      onChangeCitation={(citation: CitationAttachment) => editAttachments((current) => current.map((attachment) => attachment.id === citation.id ? citation : attachment))}
      onDisplayInChatBox={displayPasteInChatBox}
      allowImages={engineSupportsImages}
      portable={portable}
      notice={paid ? files.notice : attachmentNotice}
      onNotice={paid ? files.dismiss : setAttachmentNotice}
      onPendingChange={(pending) => changeDraftAttachmentPending(draftId, pending)}
      uploadImage={uploadImage}
    />
  );
  const phonePlus = singleRow && !locked && !paid && (
    <div className="flex shrink-0 items-center">
      <PhonePlus onConnectApps={connectApps}
        onVoice={openWebVoice} onMedia={onMedia} onAttach={() => fileInput.current?.click()}
        goal={goal}
        webFind={webFind} teach={canLearn ? teachTask : undefined}
        approval={approvalChoice && modeBot && { name: modeBot.name, choice: approvalChoice }}
        callBotId={bot && !group ? bot.id : undefined}
        place={place}
      />
    </div>
  );
  return (
    <div className={cn("pointer-events-none relative px-4", simpleDock ? "pb-4" : "pb-3")}>
      {zalo.review && <ZaloOwnerNotice web={web} review={zalo.review} />}
      {canSearch && (searchCommand || /^(?:tìm|tìm kiếm|tra cứu|search|web search|search the web|tìm trên web)(?:[.!?]*$)/iu.test(text.trim())) &&
        <div role="status" data-web-search="" className="pointer-events-auto mx-auto flex max-w-full items-center justify-center gap-2 px-2 text-xs text-ink-secondary">
          {viFollow?"Tìm trên web · OpenAI có thể tính thêm phí":"Web search · OpenAI may charge extra"}
          {searchCommand && <button type="button" className="min-h-10 underline" onClick={()=>editText(text.trimStart().slice(7).trimStart())}>{t("common.cancel")}</button>}
        </div>}
      {web && canLearn && webLesson?.draft===draftId && <BrowserTeach key={draftId} initial={webLesson.initial}
        messages={group || !bot ? [] : visibleMessages(bot)} bot={group?undefined:bot} close={()=>showLesson(undefined)}/>}
      {web && nextText.pending && !guest && !locked && (
        <div data-web-pending="" className="pointer-events-auto mx-auto flex max-w-full items-center justify-center gap-2 px-2 text-xs text-ink-secondary">
          <span role="status">{nextText.queued ? (viFollow?"Sẽ gửi sau khi trả lời. Sửa để hủy.":"Queued for after this reply. Edit to cancel.") :
            !text.trim() ? (viFollow?"Đang trả lời…":"Replying…") : nextText.eligible ?
              (viFollow?"Chờ câu trả lời hoặc chọn gửi tiếp.":"Wait for the reply or send next.") :
              (viFollow?"Hãy gửi khi có câu trả lời.":"Send this when the reply is ready.")}</span>
          {nextText.eligible && <button type="button" className="min-h-11 shrink-0 px-2 font-medium text-accent-text"
            data-web-next={nextText.queued?"cancel":"queue"} onClick={nextText.queued?nextText.cancel:nextText.arm}>
            {nextText.queued?(viFollow?"Hủy":"Cancel"):(viFollow?"Gửi tiếp sau":"Send next")}</button>}
        </div>
      )}
      {import.meta.env.VITE_STARTUPBOT_BROWSER_APP==="1" && mediaKind && !guest && !locked &&
        <BrowserMediaDialog key={mediaKind} type={mediaKind} draft={text} close={()=>chooseMedia(null)}/>}
      {!paid && window.ogb?.mobileDraft && bot && threadId && !group && !state.config?.team && !remoteClient && !text &&
        !attachments.length && !busy && !locked && !blocking && !replyTo && !attachmentPending && channelMode === "chat" &&
        <MobileDraftReceiver key={draftId} receive={editText} />}
      {web && voice && !guest && !locked && !busy && voice.id===draftId && text===voice.base &&
        <BrowserVoiceDialog mode={voice.mode} close={()=>setVoice(undefined)} startInline={startInline} insert={(words,read)=>{
          const next=voice.base && !/\s$/.test(voice.base)?voice.base+" "+words:voice.base+words;
          editText(next);setCaret(next.length);
          armTurn(read?{id:draftId}:undefined);
          requestAnimationFrame(()=>inputRef.current?.focus());
        }}/>}
      {readTurn?.id===draftId && <button type="button" className="pointer-events-auto mb-1 flex min-h-9 items-center gap-2 rounded-lg bg-control px-3 text-sm"
        onClick={()=>armTurn(undefined)}>{t("call.mode.turns")} · {t("common.cancel")} ×</button>}
      {(reading || files.pending) && <div className="pointer-events-auto mb-1 flex items-center gap-3 px-2 text-sm">
        <span role="status" className="min-w-0 flex-1 truncate">{files.pending ? t("chat.file.reading") : reading}</span>
        <button type="button" className="min-h-10 shrink-0 font-medium" onClick={files.pending ? files.cancel : cancelReading}>{t("common.cancel")}</button>
      </div>}
      {speechError && <div className="pointer-events-auto mb-2 flex w-full items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-[12px] text-warning">
        <span role="status" className="min-w-0 flex-1 break-words">{speechError}</span><DismissWarning onDismiss={() => { dismissSpeechError(); inputRef.current?.focus(); }} /></div>}
      <div className="pointer-events-auto relative w-full">
        {side.target && <SideQuestionDrawer target={side.target} onClosed={side.focusComposer} />}{fork.error && <ComposerForkError message={fork.error} onRetry={() => { inputRef.current?.focus(); send(); }} />}
        {!paid && <ComposerFailedSends draftId={draftId} failedSends={failedSends} onRetry={retryFailedSend} onDismiss={(failed) => requeueFileComments(failed.threadId, failed.commentIds ?? [])} />}
        <SlashCommandMenu listRef={commandListRef} motion={commandMotion} commands={commandCandidates} highlight={highlight}
          onPick={pickCommand} onHighlight={setHighlight} />
        {activation.dialog}
        <MentionMenu listRef={mentionListRef} motion={mentionMotion} choices={candidates} highlight={highlight} unmatched={unmatched} onPick={pickMention} onHighlight={setHighlight} />
        {approval && (
          <div className={cn("mb-2 overflow-hidden rounded-[18px]", ELEVATED_CARD)}>
            <PendingApprovalPanel
              key={approval.requestId}
              pending={approval}
              botName={approvalBot?.name} asker={approvalBot}
              count={approvals.length}
              index={0}
              locale={activeLocale()} threadId={threadId}
              actions={<PendingApprovalActions part="primary" pending={approval} threadId={threadId} bot={approvalBot} onCancelTurn={interruptTurn} />}
              more={approval.message.inbox ? undefined : <PendingApprovalActions part="more" pending={approval} threadId={threadId} bot={approvalBot} onCancelTurn={interruptTurn} />}
            />
          </div>
        )}
        {suggestion.completion && (
          <button type="button" data-prompt-completion="" aria-describedby={SUGGESTION_HINT_ID}
            className="pointer-events-auto mb-1 flex w-full min-w-0 items-center gap-2 rounded-lg bg-raised px-3 py-2 text-start text-[13px] text-ink-secondary hover:bg-raised-hover"
            onMouseDown={event => event.preventDefault()} onClick={suggestion.accept}>
            <span dir="auto" className="min-w-0 flex-1 break-words"><span className="font-medium text-ink">{text}</span>{suggestion.completion.slice(text.length)}</span>
            <kbd aria-hidden="true" className="shrink-0 rounded border border-hairline/50 px-1.5 text-[11px]">{t("composer.suggestion.key")}</kbd>
            <span className="sr-only" id={SUGGESTION_HINT_ID}>{t("composer.suggestion.hint")}</span>
          </button>
        )}
        {!paid && <PointedChips threadId={threadId} onPictureRemoved={(name) => { const picture = attachments.find((attachment) => "name" in attachment && attachment.name === name); if (picture) removeAttachment(picture.id); }} />}{!paid && !group && bot && <SetupRequestChip bot={bot} threadId={threadId} />}
        {!paid && !locked && <ComposerSourceLines key={draftId} draftId={draftId} threadId={threadId} messages={group ? group.messages : bot ? visibleMessages(bot) : []} attach={a => editAttachments(current => [...current, a])} />}
        {!web && draftAttachments}
        <QueuedComposerMessages
          items={paid ? [] : queuedMessages}
          oneThreadPerBot={state.config?.cloudStarter === true}
          onSeePlans={() => dispatch({ type: "toggleAppSettings", open: true, section: "cloudAccount" })}
          onSteer={canSteerQueued && (!group || roomSteers) ? steerQueued : undefined}
          steerInterrupts={!group && (!canSteer || queuedImagesNeedStop)}
          held={Boolean(group) && busy && !roomSteers}
          steerMode={group ? "next" : "all"}
          steering={steering}
          onCancel={(queueId) => {
            if (group) dispatch({ type: "cancelGroupQueued", groupId: group.id, threadId, queueId });
            else if (bot) dispatch({ type: "cancelQueued", botId: bot.id, threadId, queueId });
          }}
          onEdit={locked ? undefined : editQueued}
        /><FollowConversationSide bot={bot} group={group} />
        {group?.councilAvailable && !group.dm && !locked && channelMode === "chat" && (
          <CouncilPicker key={threadId} group={group} text={draftText} edit={editDraft} board={group.kenBoardAvailable === true} />
        )}
        <div className="relative">
          {/* Plain canvas from the composer's middle down, so the transcript wraps the corners of its top half. The
              phone row starts it at the top in both modes: its + stands apart from the pill. */}
          <div
            aria-hidden
            data-composer-backdrop
            className={cn("pointer-events-none absolute -left-4 -right-4 bg-app", singleRow ? "top-0" : "top-1/2", simpleDock ? "-bottom-4" : "-bottom-3")}
          />
        <div ref={shellRef} data-tour="composer" data-look="composer" data-multiline={multiline ? "" : undefined} className={cn("@container/composer relative z-[1]", singleRow ? "flex items-end gap-2" : simpleDock ? cn(SIMPLE_COMPOSER, hasMedia ? "rounded-[26px]" : multiline ? "rounded-[18px]" : "rounded-[22px]") : cn("rounded-[18px] px-2 pb-2 pt-2.5", ELEVATED_COMPOSER))}>
        {!hasMedia && phonePlus}
        <div className={singleRow ? cn("min-w-0 flex-1 rounded-[26px] px-3 py-1.5", ELEVATED_FLOAT) : "contents"}>
        {!paid && replyTo && <ComposerReplyStrip message={replyTo} fallbackName={bot?.name} onClear={onClearReply} />}
        {web && draftAttachments}
        {handoff.switched && <div role="status" data-paid-switched="" className="mb-1 px-2 text-xs text-ink-secondary">
          {t("limits.atLimit",{engine:"StartupBot AI"})} → <bdi>{handoff.option?.label}</bdi>
        </div>}
        {transcript?.plan.requiresSignIn ? <PlanSignInAgain openAccount={() => dispatch({type:"toggleAppSettings",open:true,section:"account"})} />
        : paidPlan.unavailable && <div role="status" className="mb-1 px-2 text-xs text-ink-secondary">
          {paidPlan.exhausted ? t("limits.windowAtLimit") : paidPlan.failed ? t("planUsage.fetchError") : paidPlan.receiptReview ? t("paidChat.usageReview") : paidPlan.settling ? t("planUsage.loading") : t("model.chooseThreadHint")}
          <button type="button" className="ms-2 underline" onClick={paidPlan.refresh} title={t("planUsage.refresh")}><ActionIcon label={t("planUsage.refresh")} name="RefreshCw" /></button>
        </div>}
        {paidPlan.draft.held && <div role="status" data-paid-held="" className="mb-1 px-2 text-xs text-ink-secondary">
          {paidPlan.draft.held.unconfirmed ? t("browserMedia.unknown") : t("chat.draftBlock.title")}
          <bdi className="block truncate">{paidPlan.draft.held.text || paidPlan.draft.held.files.documents[0]?.webFileName || t("composer.attachFiles")}</bdi>
          <button type="button" disabled={busy || locked || files.pending || recording} className="min-h-8 underline"
            onClick={paidPlan.draft.swap}>{t("chat.editMessage")}</button>
          <button type="button" disabled={busy || locked || files.pending} className="ms-3 min-h-8 underline"
            onClick={paidPlan.draft.discardHeld}>{t("composer.failed.dismiss")}</button>
        </div>}
        {paidPlan.draft.rejectedForSize && <div role="alert" className="mb-1 px-2 text-xs text-danger">{t("error.plain.tooLarge")}</div>}
        {paidPlan.needsConfirmation && <div role="alert" className="mb-1 px-2 text-xs text-warning">
          {t("browserMedia.unknown")}
          <button type="button" data-paid-retry="" disabled={!hasContent || paidPlan.unavailable || denied || files.pending || busy || locked}
            className="ms-2 min-h-8 underline" onClick={() => void send(undefined, false, true)}>{t("chat.retry")}</button>
          <DiscardInterruptedDraft key={paidPlan.draft.key}
            disabled={busy || locked || recording || files.pending || choosingFile === paidPlan.draft.key}
            discard={() => {
              if (paidPlan.isBusy() || !paidPlan.draft.discardInterrupted()) return;
              files.cancel();
              files.dismiss();
              setPaidPlanError("");
            }} />
        </div>}
        {paidPlanError && !paidPlan.needsConfirmation && <div role="alert" className="mb-1 px-2 text-xs text-danger">{paidPlanError}</div>}
        <div data-composer-row className={cn("flex items-end", hasMedia ? "flex-wrap gap-x-1 gap-y-2" : simpleDock ? "gap-1.5" : stacked ? "flex-wrap gap-x-1 gap-y-1.5" : "gap-1")}>
          {!stacked && planTools}
          <input
            key={paid ? transcript?.scope : "ordinary"}
            ref={fileInput}
            accept={paid ? files.accept : import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" ? "image/jpeg,image/png,image/webp,image/bmp,image/avif,image/gif,text/*,.txt,.csv,.tsv,.md,.markdown,.json,.jsonl,.xml,.log,.yaml,.yml,.pdf,.xls,.xlsx,.xlsb,.xlsm,.ods,.docx,.odt,.pptx,.sql,.srt,.vtt,.py,.js,.ts,.css,.html,.java,.cpp,.c,.go,.rs,.toml,.ini" : undefined}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              chooseFile(undefined);
              if (paid) { if (!paidPlan.isBusy()) files.pick(e.target.files, true); }
              else void pickFiles(e.target.files);
              // Reset so picking the same file again still fires onChange.
              e.target.value = "";
            }}
          />
          {hasMedia && phonePlus}
          {!paid && !locked && simpleDock && (
            <div className="flex items-center gap-1 shrink-0">
              <ComposerPlusMenu onConnectApps={connectApps} onVoice={openWebVoice} onMedia={onMedia} onAttach={() => fileInput.current?.click()} goal={goal} webFind={webFind} teach={canLearn ? teachTask : undefined} />
              {/* Simple mode shows a mode's chip only while it is on, so a choice made in the tools menu or the bot panel stays in view. */}
              {goal?.on && <GoalToggle {...goal} />}
              {approvalChoice && profile && bot && approvalModeFor(bot) !== approvalModeFor(profile) && <ApprovalChip choice={approvalChoice} />}
              {modeBot && <PlaceMark bot={modeBot} task={composerTask} />}
            </div>
          )}
          <MentionTextarea
          wrapperClassName={hasMedia ? "-order-1 basis-full px-1 py-1 sm:py-2" : stacked ? "basis-full" : undefined} ghost={suggestion.text ? <SuggestedReplyGhost text={suggestion.text} onUse={suggestion.accept} /> : undefined}
          inputRef={inputRef} {...composerFocus} onFocusCapture={paidPlan.prime}
          peers={[...(group ? [...(members ?? []), ...(group.dm ? [] : [...departmentChoices(members ?? []), ...teamDepartmentChoices(bots, state.departmentMeta.members, departmentChoices(members ?? []))]) ] : [...bots.filter((member) => member.id !== bot?.id), ...teamDepartmentChoices(bots, state.departmentMeta.members), ...appChoices]), ...teammates.peers]}
          everyone={Boolean(group && !group.dm)}
          dir="auto"
          rows={1}
          value={text}
          onCompositionEnd={guest ? e => guest.edit(e.currentTarget.value, false) : undefined}
          onChange={(e) => {
            if (guest) { guest.edit(e.target.value, (e.nativeEvent as InputEvent).isComposing); return; }
            if (recording) stopDictation();
            if (typedSpaceAgain(text, e.target.value, spaceAfterPick.current)) return; spaceAfterPick.current = null;
            paidPlan.edit(e.currentTarget);
            editText(e.target.value);
            setCaret(e.target.selectionStart ?? e.target.value.length);
            setDismissedAt(null);
            setDismissedSlashAt(null);
          }}
          onPaste={guest ? undefined : handlePaste}
          onKeyUp={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
          onClick={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
          onKeyDown={(e) => {
            if (guest) {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); guest.requireAccount(); }
              return;
            }
            // An input method's confirming Enter and arrows pick its own candidates, not a mention or command.
            if (imeComposing(e.nativeEvent) || suggestion.onKeyDown(e)) return;
            const submitsFork = ((fork.command && commandCandidates[highlight]?.id === "fork") || (side.command && commandCandidates[highlight]?.id === "btw")) && sendsMessage(e.nativeEvent, sendKey);
            const submitsThreadCommand = Boolean(threadCommand) && commandCandidates[highlight]?.id === threadCommand && sendsMessage(e.nativeEvent, sendKey);
            if (commandPickerOpen && !submitsFork && !submitsThreadCommand) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const delta = e.key === "ArrowDown" ? 1 : -1;
                setHighlight((current) =>
                  (current + delta + commandCandidates.length) % commandCandidates.length,
                );
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                pickCommand(commandCandidates[highlight]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissedSlashAt(slash?.start ?? null);
                return;
              }
            }
            if (mentionPickerOpen) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const delta = e.key === "ArrowDown" ? 1 : -1;
                setHighlight((h) => (h + delta + candidates.length) % candidates.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                pickMention(candidates[highlight]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissedAt(mention?.start ?? null);
                return;
              }
            }
            if (micShown && micClick && isDictationToggle(e.nativeEvent)) {
              e.preventDefault();
              if (!e.nativeEvent.repeat) micClick();
              return;
            }
            if (!paid && onClearReply && escapeCancelsReply(e.nativeEvent, { replying: Boolean(replyTo), recording })) {
              e.preventDefault();
              onClearReply();
              return;
            }
            if (!paid && e.key === "ArrowUp" && !hasContent && onEditLast) {
              e.preventDefault();
              onEditLast();
              return;
            }
            if (sendsMessage(e.nativeEvent, sendKey)) {
              e.preventDefault();
              if (
                !paid && quickSteer && !steering &&
                doubleEnterSteersQueue(steerAgainUntilRef.current, Date.now(), pendingCount, sendable)
              ) {
                steerAgainUntilRef.current = 0;
                steerQueued();
                return;
              }
              send(followUpFor(alternateSend(e.nativeEvent, sendKey)));
            } else if (applyComposerListKey(e, text, caret, (n) => { if (recording) stopDictation(); editText(n.text); setCaret(n.caret); requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.setSelectionRange(n.caret, n.caret); }); })) return;
            if (e.key !== "Escape") return;
            if (recording) stopDictation();
            else if (!e.defaultPrevented) {
              escapeBlurs.current += 1;
              e.currentTarget.blur();
            }
          }}
          // Not disabled during an upload: a disabled element drops keyboard focus for good. send() refuses while one
          // is pending.
          disabled={blocking || locked || (paidPlan.enabled && !paidPlan.draft.verified)}
          aria-busy={bot?.awaitingThreadSnapshot || undefined} aria-describedby={suggestion.text || suggestion.completion ? SUGGESTION_HINT_ID : undefined}
          placeholder={suggestion.text ?? composerPlaceholder({
            simple: !advanced, approval: blocking, attaching: attachmentPending, listening: recording,
            replying: !paid && Boolean(replyTo), busy, canSteer: !paid && steersNow, queued: !paid && pendingCount > 0, busyName, sendLabel, group, members: members ?? [],
            jevOn: jevRoomRoutingOn(state.config), goal: !paid && channelMode === "goal", botName: bot?.name ?? "",
            setupHint: group || paid ? null : setupRequestPlaceholder(bot, threadId), startsThread: Boolean(onSendGroup),
          })}
          aria-label={t("composer.placeholder.bot", { name: group ? groupDisplayName(group) : (bot?.name ?? "") })}
            className={cn(
              "block max-h-[9rem] w-full resize-none overflow-y-auto bg-transparent placeholder:text-ink-tertiary focus:outline-none",
              !simpleDock && cn(stacked ? "px-2" : "px-1", "text-[15px]"),
              simpleDock ? "min-h-7 px-0.5 py-1 text-[14px] leading-5" : "min-h-6 py-1 leading-6",
            )}
          />
          {stacked && planTools}
          {stacked && !paid && (
            <ComposerAdvancedTools onConnectApps={connectApps} profile={profile} bot={modeBot} task={composerTask} locked={locked} remoteClient={remoteClient}
              onVoice={openWebVoice} onMedia={onMedia} onAttach={() => fileInput.current?.click()} goal={goal} webFind={webFind} teach={canLearn ? teachTask : undefined} approval={approvalChoice}
              callBotId={callShown && bot && !group && !placed ? bot.id : undefined}
              onPin={pinPlace} />
          )}
          <div data-composer-actions style={composerOrderStyle(composerLayout.order)} className={cn("flex items-center", simpleDock ? "gap-2" : "gap-1", (stacked || hasMedia) && "ms-auto")}>
          {(web ? nextText.pending : simpleDock ? stoppable : busy && mayStop) && !locked && (
          <button
            onClick={() => { tapHaptic(); interruptTurn(); }} data-composer-end="stop"
            aria-label={t("chat.stopTurn")}
            data-composer-stop={simpleDock ? (stopInSlot ? "slot" : "beside") : undefined}
            className={cn(
              "flex shrink-0 items-center justify-center rounded-full",
              !simpleDock ? "size-8 text-ink-secondary hover:bg-raised hover:text-ink"
                : stopInSlot ? cn("size-7", slot.button.className)
                : SIMPLE_CONTROL,
            )}
            style={stopInSlot ? slot.button.style : undefined}
            title={t("chat.stop")}
          >
            <Square size={simpleDock ? 10 : 14} className="fill-current" />
          </button>
        )}
        {!paid && !locked && <ComposerContextMenu bot={bot} group={group} members={members} handle={contextMenu} className={cn(simpleDock ? "size-7" : "size-8", advanced || singleRow ? "text-ink-secondary hover:bg-raised hover:text-ink" : SIMPLE_CONTROL)} />}
        {micShown && !nextText.pending && (
          <VoiceMessageMic key={draftId} dictating={recording} toggle={micClick}
            attach={allowVoiceMessage ? attachVoice : undefined} error={setAttachmentNotice}
            className={cn(
              "flex shrink-0 items-center justify-center rounded-full",
              simpleDock ? "size-7" : "size-8",
              recording
                ? "animate-pulse bg-danger/20 text-danger"
                : advanced || singleRow ? "text-ink-secondary hover:bg-raised hover:text-ink" : SIMPLE_CONTROL,
            )}
          />
        )}
        {import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" && !guest && !locked && !sendable && !nextText.pending && !busy && !placed && (bot || group) &&
          <button type="button" onClick={()=>openWebVoice?.("turns")} title={t("call.mode.menu")} aria-label={t("call.mode.menu")} data-call-root="composer"
            className="grid size-9 shrink-0 place-items-center rounded-full bg-ink text-app hover:opacity-80">
            <DesktopCallIcon size={16}/>
          </button>}
        {!paid && callShown && bot && !group && !placed && <CallButton bot={bot} placement="composer" fill={advanced || singleRow ? undefined : slot.fill} ink={slot.ink} inverse={singleRow} modeMenu={!stacked} />}
        {callShown && group && !advanced && <GroupCallButton group={group} members={members ?? []} placement="composer" fill={slot.fill} ink={slot.ink} />}
        {sendable && !locked && !nextText.pending && (
          <ComposerSendButton compact={simpleDock} waits={!fork.command && !side.command && busy && !steersNow} label={sendNames.label} title={sendNames.title} look={slot.button}
            disabled={attachmentPending || (paid && (denied || paidPlan.unavailable || paidPlan.needsConfirmation || !!paidPlan.draft.held?.unconfirmed || busy))} onSend={(alternate) => send(followUpFor(alternate))} onChoose={send}
            menu={!paid && !fork.command && !side.command && !group && followUpFor(false) ? { choices: followUpChoices(followUpDefault, canSteer), name: busyName, sendKey: sendLabel, alternateKey: alternateSendLabel(sendKey) } : undefined} />
          )}
          </div>
        </div>
        </div>
        </div>
        </div>
      </div>
      <div className="pointer-events-auto">
      {approvalDialogs}
      </div>
      {threadCommandDialog}
      {zalo.dialog}
    </div>
  );
}
