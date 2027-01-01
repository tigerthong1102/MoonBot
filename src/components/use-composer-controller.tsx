// Modified for StartupBot.
import { useZaloConnect } from "./use-zalo-connect";
import { whenQuestionAccepted } from "@/lib/update-events";
import { captureWebFrame } from "@/lib/browser-picture";
import type { VoiceMode } from "@/lib/browser-voice";
import { speaker as webSpeaker } from "@/lib/tts";
import { useComposerDraftActions } from "@/lib/use-composer-draft-actions";
import { useComposerSourceCheck } from "@/lib/use-composer-source-check";
import { directMessageSent, roomMessageSent } from "@/lib/product-events";
import { api as browserApi } from "@/state/api";
import { stopBrowserTurn, useWebFollowUp, inProgress, nextOnReply } from "@/lib/browser-turns";
import { useComposerDictation } from "@/lib/use-composer-dictation";
import { voiceMessageFormat } from "./VoiceMessageMic";
import { useComposerLayout } from "@/lib/composer-layout";
import { isPlaceId, placedWords } from "@/lib/place-chat";
import { useComposerFork } from "./ComposerFork";
import { useComposerSideQuestion } from "./SideQuestionDrawer";
import { isNewChatThread, newChatThreadId } from "@/state/new-chat";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GuestComposer, takeGuestDraft } from "@/lib/browser-guest";
import { sameFields, useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { useStoreRef } from "@/state/store-ref";
import { sameDrawnBots } from "@/lib/drawn-bots";
import { visibleMessages, currentTaskBot, type Bot } from "@/state/store";
import { useComposerFocusHandlers } from "@/lib/composer-focus";
import { PHONE_LAYOUT, useMediaQuery } from "@/lib/use-media-query";
import { useMenuMotion } from "./MenuMotion";
import { uploadDraftImage } from "@/lib/composer-uploads";
import { intakeFilesWithNotice } from "@/lib/attach-notice";
import { activeLocale, t } from "@/lib/i18n";
import { useAdvancedMode } from "@/lib/interface-mode";
import { sendKeyLabel, useSendKey } from "@/lib/send-key";
import { useFollowUpDefault } from "@/lib/follow-up";
import { resolveFollowUp, type FollowUp } from "../../shared/follow-up";
import { draftRevision, appendComposerDraft, appendDraftAttachments, changeDraftAttachmentPending, isDraftAttachmentPending, forgetFailedComposerSend, markDraftEdited, prependComposerDraft, recoverFailedComposerSend, rememberFailedComposerSend, retryPhotos, restoredSendId, restoredSendIdFor, restoredRequestText, restoredSendData, useComposerDraft, useComposerChannelMode, useDraftAttachmentPending, useSendOnRequest, keepReadingPlaceFor, useFailedComposerSends, type FailedComposerSend } from "@/lib/drafts";
import { inMentionSections, teammateChoices, unmatchedMention, type MentionChoice } from "./MentionMenu";
import { useMentionApps } from "./use-mention-apps";
import { appsField } from "@/lib/app-mentions";
import { useTeammates } from "@/state/team-people";
import { hiddenFromSidebar, useViewerEmail } from "@/lib/default-bot";
import { useMayAct } from "./SharedQueueLine";
import { useSuggestedReply } from "./use-suggested-reply";
import { localPathForFile, pathForFile } from "./ComposerAttachments";
import { takePointedChips, useFileComments } from "@/lib/pointed-chips";
import { useBrowserBatchSend } from "@/lib/browser-batch-send";
import { acceptBrowserPicks, picturesForSend, takeAllPointed, usePickPictureIntake } from "@/lib/browser-picks";
import { openPageFor } from "@/lib/open-page";
import { splitTranscriptCitations } from "@/lib/citations";
import { useOnCall } from "@/lib/call";
import { isLiveCallRunning, useLiveMedia } from "@/lib/live-call-media";
import { appendPastedText, clipboardFilesToAttach, clipboardHasImages, clipboardImageFiles, composeMessage, dataContextFor, discardUnplacedAttachments, discardUnsentUpload, composerShouldRefocus, composerTakesFocusOnOpen, imageBytesLeft, imageSlotsLeft, imagesThatFit, instanceTakesImages, replyTargetTakesFocus, isLongPaste, pasteAttachment, releaseAttachmentImagePreview, type Attachment, type PasteAttachment, selectedUploadReceipts } from "@/lib/composer-attachments";
import { goalCoordinatorForComposer, openTaskWorking, roomRouteForComposer } from "@/lib/group-routing";
import { composerForkOwner, sendLabels, slotColors } from "./composer-simple";
import { pendingApprovals } from "./PendingApproval";
import type { Place } from "@/lib/place";
import { useThreadApproval } from "./thread-approval";
import { useTallPill } from "./composer-wrap";
import { advisoryPrefix } from "@/lib/replies";
import { useThreadRefs } from "./ThreadRefs";
import { composerCanSteerQueuedMessages, doubleEnterSteerWindowExpiresAt, queuedImageNeedsStop, roomSteersQueued } from "./ComposerQueuedMessages";
import { skillAuthoringEnabled, skillsLibraryEnabled, skillReviewEnabled } from "@/lib/feature-flags";
import { departmentChoices, mentionChoicesForQuery, mentionQueryAt, teamDepartmentChoices } from "@/lib/mentions";
import { mentionPicksFor, restoreMentionPicks } from "@/lib/mention-picks";
import { serializeThreadRefs, threadTokenFromPaste, threadTokenSpacing } from "@/lib/thread-refs";
import { composerSlashTrigger, goalTextFromComposer, builtInCommandText, SIDE_QUESTION_ALIASES, replaceComposerSlashTrigger, skillSlashCommands, composerBuiltIns, rankSlashCommands, type ComposerSlashCommand } from "@/lib/composer-commands";
import { useSlashSkills } from "@/lib/use-slash-skills";
import { recordSlashSkillUse, slashSkillUsage } from "@/lib/slash-skill-usage";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { useSlashLibraryActivation } from "./use-slash-library-activation";
import { randomUuid } from "@/lib/random-uuid";
import { conversationCommands, useComposerThreadCommand } from "./use-composer-thread-command";
import { supportsAgents, type ComposerDraftSnapshot, type ComposerProps } from "./composer-types";
import { usePaidPlanChat } from "./PaidPlanChat";

export function useComposerController({
  bot: profile,
  paidTranscript,
  group,
  members,
  onEditLast,
  replyTo,
  onClearReply,
  onConsumeReply,
  onRestoreReply,
  onSendGroup,
}: ComposerProps) {
  const bot = profile ? currentTaskBot(profile) : undefined;
  const locked = Boolean(bot?.awaitingThreadSnapshot);
  const state = useStoreSelector((s) => ({ instances: s.instances, instancesLoaded: s.instancesLoaded, config: s.config, departmentMeta: s.departmentMeta, queued: s.pendingQueued[group?.threadId ?? bot?.threadId ?? ""] }), sameFields), dispatch = useStoreDispatch(), store = useStoreRef(), bots = useStoreSelector((s) => s.bots, sameDrawnBots);
  const { threads, currentBotId } = useThreadRefs();
  const advanced = useAdvancedMode();
  // On a phone the composer is a dock: a round + (attach and every other tool), then one pill with the field, the mic and the voice button.
  const singleRow = useMediaQuery(PHONE_LAYOUT);
  // Simple mode on a wider screen: one pill holding a round +, the field, the mic and one round button in the bot's colour.
  const simpleDock = !advanced && !singleRow;
  // Advanced mode on a wider screen: the field on its own line, with one quiet footer row of tools under it.
  const stacked = advanced && !singleRow;
  const sendKey = useSendKey(); const followUpDefault = useFollowUpDefault();
  const sendLabel = sendKeyLabel(sendKey);
  const remoteClient = window.ogb?.remoteClient?.active === true;
  const threadId = group?.threadId ?? bot?.threadId ?? "";
  const currentGroupTask = group?.tasks?.find((task) => task.threadId === threadId);
  const groupBusyBotId = currentGroupTask?.busyBotId ?? (currentGroupTask?.working ? group?.busyBotId : (group?.threadId === threadId ? group?.busyBotId : null));
  const groupWorking = group ? openTaskWorking(group) : false;
  const busy = group ? Boolean(groupWorking || groupBusyBotId) : Boolean(bot?.busy);
  const steerInstanceId = group
    ? members?.find((member) => member.id === groupBusyBotId)?.modelSelection.instanceId
    : bot?.modelSelection.instanceId;
  const steerCapabilities = state.instances.find((i) => i.instanceId === steerInstanceId)?.capabilities;
  const canSteer = steerCapabilities?.queueing === true;
  const composerTask = profile?.tasks?.find((task) => task.threadId === threadId);
  // Visible branch only: an approval left on an abandoned branch must not block the composer.
  const approvals = pendingApprovals(group ? group.messages : bot ? visibleMessages(bot) : []);
  const approval = approvals[0];
  // A Turn on card can wait while the person walks to their computer: they can still write meanwhile.
  const blocking = Boolean(approval && !approval.message.card?.computerAsk);
  const asker = useStoreSelector((s) => s.bots.find((one) => one.id === approval?.message.inbox?.from.botId)), approvalBot = group
    ? members?.find((member) => member.id === approval?.message.from?.botId) ??
      members?.find((member) => member.id === groupBusyBotId)
    : asker ?? bot;
  const busyName = group
    ? (members?.find((b) => b.id === groupBusyBotId)?.name ??
      (groupWorking ? t("composer.busy.team") : t("composer.busy.aBot")))
    : (bot?.name ?? t("composer.busy.theBot"));
  const draftId = group
    ? `group:${group.id}:${group.threadId}`
    : `bot:${bot?.id ?? ""}:${bot?.threadId ?? ""}`;
  const [ordinaryText, setOrdinaryText, ordinaryAttachments, setAttachments] = useComposerDraft(
    draftId,
    !group && bot && !state.config?.team ? `bot:${bot.id}` : undefined,
  );
  const greetingOnly = bot?.defaultBot && !bot.defaultBot.person && !bot.hasMore && bot.messages[0]?.helperIntro &&
    bot.messages.every(message => message.role === "bot" && (message.helperIntro || message.helperFollowup));
  const ordinaryPending = useDraftAttachmentPending(draftId);
  const ordinaryHistory = Boolean(bot?.messages.length && !greetingOnly);
  const followsDefault = Boolean(greetingOnly || composerTask?.followsBotModel);
  const inheritedSource = followsDefault && state.instances.some(engine =>
    engine.instanceId === bot?.modelSelection.instanceId && engine.snapshot?.authenticated && !engine.snapshot.freeFallback);
  const keepOrdinary = ordinaryText || ordinaryAttachments.length || ordinaryPending || replyTo || busy || state.queued?.length ||
    composerTask?.followsBotModel === false || inheritedSource || ordinaryHistory;
  const paidPlan = usePaidPlanChat(threadId, !!paidTranscript && !group, paidTranscript?.scope,
    Boolean(keepOrdinary), paidTranscript?.plan, locked || (followsDefault && !state.instancesLoaded), paidTranscript?.newChatRevision);
  const paidOnly = paidPlan.enabled;
  const setPaidMode = paidTranscript?.setPaidMode;
  useLayoutEffect(() => {
    setPaidMode?.(paidOnly);
    return () => setPaidMode?.(false);
  }, [setPaidMode, paidOnly]);
  const paidDraft = paidOnly ? paidPlan.draft : undefined;
  const attachments: Attachment[] = paidDraft?.files.documents ?? ordinaryAttachments;
  const draftText = paidDraft?.text ?? ordinaryText;
  const setText = paidDraft?.setText ?? setOrdinaryText;
  const forkOwnerId = paidOnly ? undefined : composerForkOwner({ phone: singleRow, group, botId: bot?.id, threadId: threadId && !isNewChatThread(threadId) ? threadId : undefined, startsThread: Boolean(onSendGroup) });
  const attachmentPending = paidOnly ? paidPlan.files.pending : ordinaryPending;
  const failedSends = useFailedComposerSends(draftId); const picks = mentionPicksFor(draftId);
  const [channelMode, setChannelMode] = useComposerChannelMode(draftId);
  const { editText: editOrdinary, editAttachments } = useComposerDraftActions(draftId, setOrdinaryText, setAttachments);
  const editDraft = paidDraft?.setText ?? editOrdinary;
  const commandPrefix = group?.kenBoardState && channelMode === "chat" ? advisoryPrefix(draftText) : "";
  const guest = useContext(GuestComposer);
  const text = guest?.text ?? draftText.slice(commandPrefix.length);
  useEffect(() => {
    if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1" || guest || group || !bot || draftText) return;
    const restored = takeGuestDraft();
    if (restored) setText(restored);
  }, [guest, group, bot, draftText, setText]);
  const editText = useCallback((value: string) => editDraft(commandPrefix + value), [commandPrefix, editDraft]);
  const web = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1";
  const zalo = useZaloConnect(draftId, !!bot && !locked && !guest && !group && !remoteClient && !state.config?.team && !isPlaceId(bot.id),
    state.config?.cloudHome === true, web);
  const [picture,showPicture]=useState<{draft:string;images:string[];sizes:number[];owners:string[]}>();
  const current=web && picture?.draft===draftId?picture:undefined;
  const keepPhoto=(_:unknown,i:number)=>!current?.owners[i] || attachments.some(a=>a.id===current.owners[i]);
  const batch=current?.images.some(keepPhoto) ? {
    images:current.images.filter(keepPhoto),sizes:current.sizes.filter(keepPhoto),owners:current.owners.filter(keepPhoto),
  } : undefined;
  const hasScans=!!batch?.owners.some(Boolean);
  const ocrPrompt=t("chat.file.prompt");
  const pendingImage=batch?.images.length===1?batch.images[0]:batch?.images;
  const [reading,showReading]=useState("");
  const readController=useRef<AbortController|null>(null);
  useEffect(()=>()=>{readController.current?.abort();},[draftId]);
  const imageOwner=useRef(draftId);
  imageOwner.current=draftId;
  useEffect(()=>{if(picture && picture.draft!==draftId)showPicture(undefined);},[draftId,picture]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const removePicture = (index:number) => {
    if(!batch || readController.current)return;
    markDraftEdited(draftId);
    showPicture(batch.images.length>1?{draft:draftId,images:batch.images.filter((_,i)=>i!==index),owners:batch.owners.filter((_,i)=>i!==index),sizes:batch.sizes.filter((_,i)=>i!==index)}:undefined);
    setAttachmentNotice("");
  };
  const restoreDraft = useCallback(
    /** `keepBeside`: the send's pointed parts no longer fit back into the message box, so it waits beside it. */
    (sent: ComposerDraftSnapshot, keepBeside = false) => {
      const inactivePicture = !!sent.webImage && (!mounted.current || sent.draftId !== imageOwner.current || sent.threadId.startsWith("new-chat-"));
      const outcome = recoverFailedComposerSend(sent, keepBeside || inactivePicture);
      if (outcome === "restored") {
        if (sent.webImage) {
          const images=Array.isArray(sent.webImage)?sent.webImage:[sent.webImage];
          showPicture({draft:sent.draftId,images,owners:sent.webPhotoOwners??images.map(()=>""),sizes:sent.webPhotoSizes??images.map(x=>x.length)});
        }
        restoreMentionPicks(sent.draftId, sent.mentions); if (sent.reply) onRestoreReply?.(sent.reply, sent.threadId);
      }
      return outcome;
    },
    [onRestoreReply],
  );
  const addAttachments = useCallback(
    (next: Attachment[]) => appendDraftAttachments(draftId, next),
    [draftId],
  );
  const removeAttachment = useCallback(
    (id: string) => {
      const removed = attachments.find((attachment) => attachment.id === id);
      if (removed?.kind === "image") releaseAttachmentImagePreview(removed);
      if (removed) discardUnsentUpload(removed);
      editAttachments((prev) => prev.filter((attachment) => attachment.id !== id));
    },
    [attachments, editAttachments],
  );
  const displayPasteInChatBox = useCallback(
    function displayPasteInChatBox(attachment: PasteAttachment) {
      const nextText = appendPastedText(text, attachment.text);
      editText(nextText);
      editAttachments((prev) => prev.filter((a) => a.id !== attachment.id));
      setCaret(nextText.length);
      setDismissedAt(null);
      requestAnimationFrame(() => {
        const input = inputRef.current;
        if (!input) return;
        input.focus();
        input.setSelectionRange(nextText.length, nextText.length);
      });
    },
    [text, editText, editAttachments],
  );
  const dictationId = paidDraft?.key ? JSON.stringify([paidDraft.key, paidTranscript?.newChatRevision]) : draftId;
  const composerLayout = useComposerLayout(), { recording, ready: micReady, speechError, dismissSpeechError, toggle: toggleMic, stop: stopDictation, startBrowser } = useComposerDictation({ draftId:dictationId, text, onText: editText });
  const fork = useComposerFork({ ownerId: forkOwnerId, kind: group ? "group" : "bot", threadId,
    branchLeafId: group ? undefined : bot?.activeLeafId ?? undefined, draftId, text, editText, stopDictation });
  const side = useComposerSideQuestion({ target: !group && bot && forkOwnerId && threadId ? { botId: bot.id, threadId } : undefined, text, editText, stopDictation, focusComposer: () => inputRef.current?.focus() });
  const [voice,setVoice] = useState<{id:string;mode:VoiceMode;base:string}>();
  const browserSendId = useRef<string | undefined>(undefined);
  const [readTurn,armTurn] = useState<{id:string;sendId?:string}>();
  const openWebVoice = web ? (mode:VoiceMode) => {
    if (guest) return guest.requireAccount();
    if (!locked && !busy) setVoice({id:draftId,mode,base:text});
  } : undefined;
  const browserConsent = useRef<string | null>(null);
  const startInline = () => {
    browserConsent.current = draftId;
    webSpeaker.stop();
    startBrowser();
  };
  const micClick = openWebVoice && !recording ? () => {
    if (!guest && !locked && !busy && browserConsent.current === draftId) startInline();
    else openWebVoice("dictation");
  } : recording || micReady ? toggleMic : undefined;
  useEffect(() => {
    if (locked || busy || guest || voice) stopDictation();
    if (guest || locked || browserConsent.current !== draftId) browserConsent.current = null;
  }, [guest, locked, busy, voice, draftId, stopDictation]);
  useEffect(()=>{
    if (voice && (locked || busy || voice.id!==draftId || voice.base!==text)) setVoice(undefined);
    if (readTurn && (readTurn.id!==draftId || locked || guest || document.hidden)) armTurn(undefined);
  },[voice,locked,busy,draftId,text,guest,readTurn]);
  useEffect(()=>{
    if (!web) return;
    const halt=()=>{webSpeaker.stop();armTurn(undefined);};
    const hide=()=>{if(document.hidden)halt();};
    window.addEventListener("pagehide",halt);
    document.addEventListener("visibilitychange",hide);
    return ()=>{window.removeEventListener("pagehide",halt);document.removeEventListener("visibilitychange",hide);webSpeaker.stop();};
  },[web,draftId]);
  useEffect(()=>{
    if (!readTurn?.sendId || readTurn.id!==draftId || locked || guest || document.hidden) return;
    const messages=group ? group.messages : bot ? visibleMessages(bot) : [];
    const mine=messages.find(m=>m.role==="user" && m.sendId===readTurn.sendId);
    const reply=mine && messages.find(m=>m.role==="bot" && m.parentId===mine.id && m.kind==="text");
    if (reply?.text) {
      armTurn(undefined);
      void webSpeaker.speak(reply.text,{botId:reply.from?.botId??bot?.id,messageId:reply.id});
    }
  },[readTurn,draftId,bot,group,guest,locked]);
  const [caret, setCaret] = useState(0);
  const shellRef = useRef<HTMLDivElement>(null); const composerFocus = useComposerFocusHandlers(threadId);
  const tall = useTallPill(shellRef, simpleDock);
  const multiline = simpleDock && (tall || text.includes("\n"));
  const [highlight, setHighlight] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [dismissedSlashAt, setDismissedSlashAt] = useState<number | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const draftIdRef = useRef(draftId);
  draftIdRef.current = draftId;
  const caretRef = useRef(0);
  caretRef.current = caret;
  const escapeBlurs = useRef(0);
  const refocusInput = useCallback((escapesBefore: number) => {
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (escapeBlurs.current !== escapesBefore || !input || input.disabled || !composerShouldRefocus(document.activeElement, input)) return;
      const at = Math.min(caretRef.current, input.value.length);
      input.focus();
      input.setSelectionRange(at, at);
    });
  }, []);
  // Touch screens are skipped: focusing there pops the on-screen keyboard over the conversation.
  useEffect(() => {
    if (window.matchMedia?.("(hover: none) and (pointer: coarse)").matches) return;
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input || input.disabled || !composerTakesFocusOnOpen(document.activeElement, input)) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const replyToId = replyTo?.id ?? null;
  const focusedReplyRef = useRef(replyToId);
  useEffect(() => {
    const previous = focusedReplyRef.current;
    focusedReplyRef.current = replyToId;
    if (!replyTargetTakesFocus(previous, replyToId)) return;
    if (window.matchMedia?.("(hover: none) and (pointer: coarse)").matches) return;
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input || input.disabled || !composerTakesFocusOnOpen(document.activeElement, input)) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [replyToId]);
  const mentionListRef = useRef<HTMLDivElement>(null); const spaceAfterPick = useRef<number | null>(null);
  const commandListRef = useRef<HTMLDivElement>(null);

  const botSupportsImages = (candidate?: Bot) => {
    if (!candidate) return false;
    if (!web) return instanceTakesImages(state.instances, candidate.modelSelection.instanceId);
    const route = candidate.imageModelSelection ??
      (group ? undefined : candidate.tasks?.find(task => task.threadId === threadId)?.modelSelection) ?? candidate.modelSelection;
    const instance = state.instances.find(item => item.instanceId === route.instanceId);
    const model = instance?.models.options.find(item => item.id === route.model);
    return (model as {webImageInput?: boolean} | undefined)?.webImageInput !== false;
  };
  const imageTargetsSupport = (message: string, mode: "chat" | "goal") => {
    if (!group) return botSupportsImages(bot);
    if (mode === "goal") {
      return botSupportsImages(goalCoordinatorForComposer(message, members ?? [], group, picks.ids(message)) ?? undefined);
    }
    const route = roomRouteForComposer(message, members ?? [], group, picks.ids(message));
    return route.ambiguous || (route.responders.length > 0 && route.responders.every(botSupportsImages));
  };
  const typedGoalText = !group?.dm && !commandPrefix ? goalTextFromComposer(text) : null;
  const effectiveText = guest?.text ?? typedGoalText ?? (text.trim() ? draftText : text);
  const threadCommandAvailable = !paidOnly && !group && Boolean(composerTask);
  const startedThread = Boolean(bot && threadCommandAvailable && !isNewChatThread(threadId) && visibleMessages(bot).length > 0);
  const { command: threadCommand, freshPrompt, run: runThreadCommand, dialog: threadCommandDialog, contextMenu } = useComposerThreadCommand({
    text:paidOnly ? "" : text, bot: !group && !paidOnly ? bot : undefined, threadId, mainThreadId: profile?.mainThreadId, threads: profile?.tasks, threadActions: threadCommandAvailable, started: startedThread,
    title: composerTask?.title, busy, dispatch, returnFocusRef: inputRef,
    clearText: () => { stopDictation(); editText(""); picks.clear(); setCaret(0); },
    onCleared: () => { editText(""); setAttachments([]); picks.clear(); setCaret(0); setDismissedSlashAt(null); onConsumeReply?.(); setChannelMode("chat"); },
  });
  const effectiveChannelMode = typedGoalText !== null ? "goal" : channelMode;
  const engineSupportsImages = imageTargetsSupport(effectiveText, effectiveChannelMode);

  const slash = paidOnly ? null : composerSlashTrigger(text, caret);
  const locale = activeLocale();
  const ownerOrAdmin = useOwnerOrAdmin();
  const allowLibrary = skillsLibraryEnabled(state.config) && !window.ogb?.remoteClient?.active && (!state.config?.team || ownerOrAdmin === true);
  const slashOpen = Boolean(slash && slash.start !== dismissedSlashAt);
  const slashSkills = useSlashSkills(group || isPlaceId(bot?.id) ? undefined : bot?.id, threadId, slashOpen, allowLibrary, locale);
  const activation = useSlashLibraryActivation(group || isPlaceId(bot?.id) ? undefined : bot?.id, threadId, (message) => dispatch({ type: "error", message }));
  const [webLesson,showLesson]=useState<{draft:string;initial:string}>();
  const canLearn = web ? !guest && !locked && !isPlaceId(bot?.id) && skillsLibraryEnabled(state.config) : skillAuthoringEnabled(state.config) && !isPlaceId(bot?.id) &&
    (group ? (members ?? []).some((member) => supportsAgents(state.instances, member)) : supportsAgents(state.instances, bot)), canRefine = !group && skillReviewEnabled(state.config);
  const commandCandidates = useMemo(() => {
    if (!slash || slash.start === dismissedSlashAt) return [];
    const available: ComposerSlashCommand[] = [];
    const builtIns = slash.start === 0; // Built-in commands only work at the start of a message; skills can be named anywhere.
    if (builtIns) available.push(...composerBuiltIns(!group, Boolean(group?.dm), canLearn, !group && supportsAgents(state.instances, bot)));
    if (builtIns && forkOwnerId) available.push({ kind: "command", id: "fork", label: "/fork", description: t("composer.command.forkDesc") }); if (builtIns && side.available) available.push({ kind: "command", id: "btw", label: "/btw", description: t("composer.command.btwDesc"), aliases: SIDE_QUESTION_ALIASES }); if (builtIns && canRefine) available.push({ kind: "command", id: "refine", label: "/refine", description: t("chat.reviewNow") });
    if (builtIns && threadCommandAvailable && bot) available.push(...conversationCommands(startedThread));
    available.push(...skillSlashCommands(slashSkills).filter((command) => !available.some((builtIn) => builtIn.id === command.id)));
    return rankSlashCommands(available, slash.query, slashSkillUsage());
  }, [slash, dismissedSlashAt, group, bot, threadCommandAvailable, startedThread, canLearn, state.instances, locale, slashSkills, forkOwnerId, side.available, canRefine]);
  const commandPickerOpen = commandCandidates.length > 0;

  const mention = paidOnly ? null : mentionQueryAt(text, caret); const teammates = useTeammates(); const viewer = useViewerEmail(); const appChoices = useMentionApps(bot, Boolean(!paidOnly && bot && !group && !isPlaceId(bot.id)), paidOnly ? "" : text, bots, teammates.people);
  const candidates = useMemo(() => {
    if (!mention || mention.start === dismissedAt || isPlaceId(bot?.id)) return []; // a My Cloud bot's chat names none of this computer's
    const pool: MentionChoice[] = group
      ? [
          ...(!group.dm ? [{ id: "__everyone__", name: "everyone" }, ...departmentChoices(members ?? []), ...teamDepartmentChoices(bots, state.departmentMeta.members, departmentChoices(members ?? []))] : []),
          ...(members ?? []).map((member) => ({ id: member.id, name: member.name, bot: member })),
        ]
      : [...(!bot?.defaultBot?.person ? teamDepartmentChoices(bots, state.departmentMeta.members) : []), ...bots.filter((member) => member.id !== bot?.id && !member.hidden && !isPlaceId(member.id) && !hiddenFromSidebar(member, viewer)).map((member) => ({ id: member.id, name: member.name, bot: member })), ...appChoices];
    return inMentionSections(mentionChoicesForQuery([...pool, ...teammateChoices(teammates.people)], mention.query));
  }, [mention, dismissedAt, bots, bot?.id, bot?.defaultBot?.person, group, members, teammates, viewer, state.config?.bugReportsEnabled, state.departmentMeta.members, appChoices]);
  const mentionPickerOpen = candidates.length > 0;
  const unmatched = mention && mention.start !== dismissedAt && !isPlaceId(bot?.id) ? unmatchedMention(mention.query, candidates) : null;
  const commandMotion = useMenuMotion(commandPickerOpen);
  const mentionMotion = useMenuMotion(mentionPickerOpen || unmatched !== null);

  useEffect(
    () => setHighlight(0),
    [mention?.start, mention?.query, slash?.start, slash?.query],
  );

  useEffect(() => {
    if (!commandPickerOpen) return;
    setHighlight((current) => Math.min(current, commandCandidates.length - 1));
  }, [commandCandidates.length, commandPickerOpen]);

  useEffect(() => {
    if (!commandPickerOpen) return;
    commandListRef.current
      ?.querySelector<HTMLElement>(`[data-command-index="${highlight}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [highlight, commandPickerOpen]);

  useEffect(() => {
    if (!mentionPickerOpen) return;
    mentionListRef.current
      ?.querySelector<HTMLElement>(`[data-mention-index="${highlight}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [highlight, mentionPickerOpen]);

  const pickMention = (peer: MentionChoice) => {
    if (!mention) return;
    const after = text.slice(caret);
    const next = `${text.slice(0, mention.start)}@${peer.name}${/^\s/.test(after) ? "" : " "}${after}`;
    picks.pick(peer); editText(next);
    const newCaret = mention.start + peer.name.length + 2; spaceAfterPick.current = after ? null : newCaret;
    setCaret(newCaret);
    setDismissedAt(mention.start);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(newCaret, newCaret);
    });
  };

  const pickCommand = (command: ComposerSlashCommand | undefined) => {
    if (!slash || !command) return;
    const spaceAfter = /^\s/.test(text.slice(slash.end)) ? "" : " ";
    const replacement = command.kind === "skill" ? `${command.label}${spaceAfter}`
      : builtInCommandText(command.id);
    const next = replaceComposerSlashTrigger(text, slash, replacement);
    const revision = draftRevision(draftId);
    const insert = () => {
      if (draftRevision(draftId) !== revision) return;
      if (command.kind === "command" && command.id === "goal") editDraft(next.text); else editText(next.text);
      setCaret(next.caret);
      setDismissedSlashAt(slash.start);
      setChannelMode(command.kind === "command" && command.id === "goal" ? "goal" : "chat");
      requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.setSelectionRange(next.caret, next.caret); });
    };
    if (command.kind === "skill" && command.activate) {
      setDismissedSlashAt(slash.start);
      void activation.pick(command, insert);
    } else insert();
  };
  const teachTask = () => {
    if(web){showLesson({draft:draftId,initial:text.replace(/^\/learn(?:\s|$)/i,"").trimStart()});return;}
    const learn = "/learn ";
    editText(learn + text.replace(/^\/learn\s*/, "").trimStart());
    setCaret(learn.length);
    setChannelMode("chat");
    requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.setSelectionRange(learn.length, learn.length); });
  };

  const sharedChat = Boolean(state.config?.team && !group && profile?.tasks?.some((task) => task.threadId === threadId && !task.private));
  const queuedMessages = sharedChat ? [] : state.queued ?? [];
  const pendingCount = queuedMessages.length, queuedImagesNeedStop = queuedImageNeedsStop(queuedMessages[0]?.text, steerCapabilities?.steerImages, Boolean(group));
  const canSteerQueued = composerCanSteerQueuedMessages(busy, locked, pendingCount, blocking);
  const roomSteers = Boolean(group) && roomSteersQueued(canSteer, groupBusyBotId);
  const quickSteer = canSteerQueued && (group ? roomSteers : canSteer && !queuedImagesNeedStop);
  const [steering, setSteering] = useState(false);
  const interruptTurn = () => {
    if (web) {
      void stopBrowserTurn(threadId,(threadId,sendId)=>browserApi("/api/web/interrupt",{
        method:"POST",body:JSON.stringify({threadId,sendId}),
      })).catch(()=>dispatch({type:"error",message:t("chat.file.stop")}));
      return;
    }
    if (group) dispatch({ type: "interruptGroup", groupId: group.id, threadId });
    else if (bot) dispatch({ type: "interrupt", botId: bot.id, threadId });
  };
  const queueHeadId = queuedMessages[0]?.queueId;
  const steerQueued = () => {
    if (!queueHeadId) return;
    setSteering(true);
    const settle = () => setSteering(false);
    if (group) {
      if (roomSteers) dispatch({ type: "steerGroupQueued", groupId: group.id, threadId, queueId: queueHeadId, onError: settle, onSettled: settle });
      else settle();
    } else if (bot && canSteer && !queuedImagesNeedStop) {
      dispatch({ type: "steerQueued", botId: bot.id, threadId, queueId: queueHeadId, onError: settle, onSettled: settle });
    } else if (bot) {
      dispatch({ type: "interrupt", botId: bot.id, threadId, onError: settle });
    }
  };
  useEffect(() => setSteering(false), [threadId, queueHeadId]);
  // Only a confirmed removal hands the words back, so a message that already drained into a turn is never resent.
  const editQueued = (queueId: string) => {
    const queued = queuedMessages.find((item) => item.queueId === queueId);
    if (!queued) return;
    const targetDraftId = draftId;
    const onCancelled = () => {
      const cited = splitTranscriptCitations(queued.text);
      if (cited.display) prependComposerDraft(targetDraftId, cited.display);
      appendDraftAttachments(targetDraftId, cited.citations);
      if (targetDraftId !== draftIdRef.current) return;
      requestAnimationFrame(() => {
        const input = inputRef.current;
        if (!input) return;
        input.focus();
        input.setSelectionRange(cited.display.length, cited.display.length);
      });
    };
    if (group) dispatch({ type: "cancelGroupQueued", groupId: group.id, threadId, queueId, onCancelled });
    else if (bot) dispatch({ type: "cancelQueued", botId: bot.id, threadId, queueId, onCancelled });
  };
  const steerAgainUntilRef = useRef(0);
  const prevPendingCountRef = useRef(pendingCount);
  useEffect(() => {
    const expiresAt = doubleEnterSteerWindowExpiresAt(
      prevPendingCountRef.current,
      pendingCount,
      busy,
      quickSteer,
    );
    steerAgainUntilRef.current = expiresAt ?? 0;
    prevPendingCountRef.current = pendingCount;
  }, [pendingCount, busy, quickSteer, queueHeadId, threadId]);
  useEffect(() => {
    if (!busy || pendingCount === 0) {
      setSteering(false);
      return;
    }
    if (!steering) return;
    const timeout = window.setTimeout(() => setSteering(false), 20_000);
    return () => window.clearTimeout(timeout);
  }, [busy, pendingCount, steering]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null), placed = isPlaceId(bot?.id), filesThere = () => setAttachmentNotice(placedWords(bot?.id, "files")); // a My Cloud bot open in place takes no files here
  const modeBot = group ? undefined : bot;
  const pinPlace = (surface: Place | null) => modeBot && dispatch({ type: "updateTask", botId: modeBot.id, threadId: modeBot.threadId, patch: { surface } });
  const place = modeBot && !remoteClient && advanced ? { bot: modeBot, task: composerTask, disabled: Boolean(modeBot.busy), onPin: pinPlace } : undefined;
  const { choice: approvalChoice, dialogs: approvalDialogs } = useThreadApproval(modeBot);
  const portable = Boolean(!group && bot?.defaultBot && !state.config?.team);
  const uploadImage = useCallback((file: File) => (placed ? Promise.resolve(null) : uploadDraftImage(draftId, file, portable)), [draftId, placed, portable]);
  const readWebFiles=async (source:File[]|typeof captureWebFrame):Promise<Attachment[]>=>{
    if(guest){guest.requireAccount();return [];}
    if(isDraftAttachmentPending(draftId) || readController.current)return [];
    const ctl=new AbortController();
    readController.current=ctl;
    changeDraftAttachmentPending(draftId,true);
    setAttachmentNotice("");
    showReading(t("chat.file.reading"));
    try{
      let files:File[];
      if (typeof source==="function") {
        try { files=[await source()]; }
        catch(error) {
          if (!ctl.signal.aborted && !["NotAllowedError","AbortError"].includes((error as Error)?.name))
            setAttachmentNotice(t("chat.file.captureFailed"));
          return [];
        }
        if (ctl.signal.aborted || imageOwner.current!==draftId) return [];
      } else files=source;
      const {intake,intakeError}=await import("@/lib/browser-chat-intake");
      try{
        const result=await intake(files,batch,attachments,(name,i,n,recognizing)=>{
          if(!ctl.signal.aborted)showReading((recognizing?"OCR · ":"")+name+(n?" · "+i+"/"+n:""));
        },ctl.signal);
        if(ctl.signal.aborted || imageOwner.current!==draftId)return [];
        markDraftEdited(draftId);
        showPicture(result.photos?{draft:draftId,...result.photos}:undefined);
        if(result.attachments.length)addAttachments(result.attachments);
        return result.attachments;
      }catch(error){
        if(!ctl.signal.aborted)setAttachmentNotice(intakeError(error));
        return [];
      }
    }catch{
      if(!ctl.signal.aborted)setAttachmentNotice(t("chat.file.unavailable"));
      return [];
    }finally{
      if(readController.current===ctl){readController.current=null;showReading("");}
      changeDraftAttachmentPending(draftId,false);
    }
  };
  const pickFiles = async (picked: FileList | readonly File[] | null, keep?: (attachment: Attachment) => boolean, fileSignal?: AbortSignal): Promise<Attachment[]> => {
    if (paidOnly) {
      if (!keep && !locked && !paidPlan.isBusy()) paidPlan.files.pick(picked);
      return [];
    }
    if (!picked?.length) return []; if (placed) { filesThere(); return []; }
    if(web)return readWebFiles(Array.from(picked));
    const escapesBefore = escapeBlurs.current;
    changeDraftAttachmentPending(draftId, true);
    let added: Attachment[] = [];
    try {
      const { attachments: taken, notice } = await intakeFilesWithNotice(Array.from(picked), {
        allowImages: engineSupportsImages, getPath: pathForFile, localPath: localPathForFile, uploadImage,
        portable, fileSignal,
        imageSlots: imageSlotsLeft(attachments), imageBytes: imageBytesLeft(attachments),
      });
      added = keep ? taken.filter(keep) : taken; discardUnplacedAttachments(taken.filter((each) => !added.includes(each)));
      if (added.length) addAttachments(added);
      if (notice && !fileSignal?.aborted) setAttachmentNotice(notice);
    } finally { changeDraftAttachmentPending(draftId, false); }
    if (!fileSignal?.aborted) refocusInput(escapesBefore);
    return added;
  };

  const [voiceUpload, setVoiceUpload] = useState<string>();
  const attachVoice = async (file: File, caption: string, signal: AbortSignal) => {
    const current = () => !signal.aborted && mounted.current && imageOwner.current === draftId;
    if (!current() || isDraftAttachmentPending(draftId)) return false;
    setVoiceUpload(draftId);
    try {
      const added = await pickFiles([file], current, signal);
      if (!added.length || !current()) return false;
      if (caption) appendComposerDraft(draftId, caption);
      setAttachmentNotice(null);
      return true;
    } finally {
      setVoiceUpload(owner => owner === draftId ? undefined : owner);
    }
  };
  usePickPictureIntake(draftId, threadId, pickFiles);
  const hasContent = paidOnly ? Boolean(text.trim() || paidPlan.files.payload) : Boolean(pendingImage || effectiveText.trim()) || attachments.length > 0;
  const commentsQueued = useFileComments(threadId).some((comment) => comment.status === "queued") && !group && effectiveChannelMode !== "goal";
  const sendable = hasContent || (!paidOnly && commentsQueued);
  const historyAtEnd = !paidOnly && !!state.config && !state.config.team && !group && !guest && !web && !remoteClient &&
    ownerOrAdmin === true && channelMode === "chat" && !commandPickerOpen && !mentionPickerOpen && !unmatched &&
    !commentsQueued && !attachmentPending && caret === text.length && !bot?.awaitingThreadSnapshot;
  const suggestion = useSuggestedReply({ historyAtEnd, localSendId:web ? browserSendId.current : undefined, botId: group || paidOnly ? undefined : bot?.id, threadId, messages: !paidOnly && !group && bot ? visibleMessages(bot) : [], working: busy || Boolean(bot?.waitingForTeammates), held: paidOnly || locked || blocking || pendingCount > 0 || Boolean(replyTo) || recording, draft: paidOnly ? "" : text, attached: !!pendingImage || attachments.length > 0, inputRef, fill: (value) => { editText(value); setCaret(value.length); } });
  const onCall = useOnCall();
  const media = useLiveMedia();
  const allowVoiceMessage = !paidOnly && !web && !guest && !placed && (!attachmentPending || voiceUpload === draftId) &&
    (!remoteClient || window.ogb?.app?.ownPage === true) &&
    onCall === null && !isLiveCallRunning(media.phase) && Boolean(voiceMessageFormat());
  const micShown = !locked && !busy && (micReady || allowVoiceMessage || (web && !guest));
  const callTarget = group?.id ?? bot?.id;
  const calling = callTarget !== undefined && (onCall === callTarget || (isLiveCallRunning(media.phase) && media.botId === callTarget));
  const mayAct = useMayAct(), mayStop = !sharedChat || mayAct(profile?.tasks?.find((task) => task.threadId === threadId)?.askedBy);
  const stoppable = (busy || Boolean(!group && bot?.waitingForTeammates)) && mayStop;
  const stopInSlot = simpleDock && stoppable && !locked && !sendable && !calling;
  const callShown = import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1" &&
    (singleRow || !sendable || busy || Boolean(!group && bot?.waitingForTeammates) || calling);
  const slot = slotColors(bot?.color, Boolean(group));
  // A bot at work: Enter does the chosen follow-up and Ctrl/⌘ with it the other one. A room joins in when its speaking engine can steer,
  // without the send menu: a room's turn has no restart.
  const followUpFor = (alternate: boolean) => resolveFollowUp({ running: busy && (group ? roomSteers : Boolean(bot)), alternate, preferred: followUpDefault, canSteer }) ?? undefined;
  const steersNow = followUpFor(false) === "steer";
  const sendNames = fork.command || side.command ? { label: t(fork.command ? "composer.command.forkDesc" : "composer.command.btwSend"), title: t(fork.command ? "composer.command.forkDesc" : "composer.command.btwSend") }
    : sendLabels({ simple: !advanced, busy, canSteer: steersNow, name: busyName, sendLabel });
  const sources = useComposerSourceCheck(threadId, draftId, draftIdRef, setAttachmentNotice);
  const retryFailedSend = async (failed: FailedComposerSend) => {
    if (failed.sourceReferences?.length && !await sources.verify(failed.sourceReferences)) return;
    const failedMode = failed.channelMode ?? "chat";
    if (failed.requestText.includes("<attached-image ") && !imageTargetsSupport(failed.requestText, failedMode)) {
      dispatch({ type: "error", message: t("composer.error.noImages") });
      return;
    }
    forgetFailedComposerSend(draftId, failed.id);
    const retry = {
      ...retryPhotos(failed),
      ...(failed.webDocuments && { webDocuments: failed.webDocuments }),
      dataContext: failed.dataContext,
      workBotUploadReceipts: failed.workBotUploadReceipts,
      sendId: failed.sendId,
      text: failed.requestText,
      replyToId: failed.replyToId,
      threadId: failed.threadId, mentions: failed.mentions,
      onError: () => {
        const { id: _id, ...again } = failed;
        rememberFailedComposerSend(draftId, again);
      },
    };
    if (group) {
      (onSendGroup ?? dispatch)({ type: "sendGroup", groupId: group.id, mode: failedMode, ...(failed.followUp ? { followUp: failed.followUp } : {}), ...retry });
    } else if (bot) {
      dispatch({ type: "send", botId: bot.id, mode: failedMode, followUp: failed.followUp, ...(failed.pointed ? { pointed: failed.pointed } : {}), ...(failed.webAppRoute ?? appsField(failed.requestText, appChoices, bots)), ...retry, onAccepted: () => { acceptBrowserPicks(failed.pointed); recordSlashSkillUse(failed.text, failed.sendId); } });
    }
  };
  const canWait = web && !!threadId && !locked && !guest && !recording && !pendingImage && !attachments.length &&
    !replyTo && !fork.command && !side.command && !threadCommand && !commandPrefix && !freshPrompt &&
    !attachmentPending && !calling && !placed && effectiveChannelMode==="chat" && Boolean(text.trim());
  const nextText = useWebFollowUp(web ? threadId : "", ()=>canWait ? JSON.stringify([draftId,text,
    group ? group.memberIds : bot?.modelSelection,bot?.webBackupModel]) : "",()=>{void send();});
  const viFollow=web && activeLocale()==="vi";
  const webModel=bot?.tasks?.find(t=>t.threadId===threadId)?.modelSelection ?? bot?.modelSelection;
  const canSearch=web && !group && !guest && !locked && webModel?.instanceId==="openai" && !attachments.length;
  const searchCommand=/^\/search(?:\s|$)/i.test(text.trimStart());
  const webFind=canSearch ? () => {
    if (!searchCommand) editText("/search "+text);
    requestAnimationFrame(()=>inputRef.current?.focus());
  } : undefined;
  const send = async (followUp: FollowUp | undefined = followUpFor(false), fromCiteCard = false) => {
    if (guest) { guest.requireAccount(); return; }
    if (paidOnly || locked || isDraftAttachmentPending(draftId) || activation.pending || sources.busy.current) return;
    if (zalo.open && !fromCiteCard && !attachments.length && !commentsQueued && !replyTo && !placed &&
        channelMode === "chat" && zalo.command(text)) {
      stopDictation(); editText(""); picks.clear(); setCaret(0);
      return;
    }
    if(web && searchCommand && (!canSearch || !text.trimStart().slice(7).trim())){
      setAttachmentNotice(!canSearch ? (viFollow?"Hãy chọn OpenAI và gửi tin nhắn văn bản.":"Choose OpenAI and send text only.") :
        (viFollow?"Nhập nội dung cần tìm sau /search":"Enter your query after /search"));
      return;
    }
    if(web && /^\/learn(?:\s|$)/i.test(text.trimStart())){
      if(canLearn)teachTask();else setAttachmentNotice(t("settings.section.skills"));
      return;
    }
    if(web && inProgress(threadId)){
      if(nextText.eligible && nextOnReply() && !fromCiteCard) nextText.arm();
      return;
    }
    if (web && attachments.some(a=>a.kind==="paste" && a.webScanCount && a.webScanCount!==batch?.owners.filter(id=>id===a.id).length)) {
      setAttachmentNotice(t("chat.file.reattach"));return;
    }
    if (web && pendingImage && !engineSupportsImages) {
      setAttachmentNotice(t("composer.error.noImages"));
      return;
    }
    if (pendingImage && (busy || commandPrefix || threadCommand || fork.command || side.command || effectiveChannelMode==="goal" || placed)) {
      setAttachmentNotice(t("chat.file.photoBusy"));return;
    }
    if (threadCommand && !freshPrompt) { setDismissedSlashAt(slash?.start ?? 0); runThreadCommand(); return; }
    if (fork.command || side.command) {
      setDismissedSlashAt(slash?.start ?? 0);
      (fork.command ? fork : side).submit();
      return;
    }
    if (group && effectiveChannelMode === "chat" && /^(?:\/(?:council|twin)|@AI(?:Council|Twin)(?:\.[\w-]+)?)(?:[\s,:：]|$)/i.test(draftText.trim()) && attachments.length) {
      setAttachmentNotice(t("server.roomCouncil.textOnly"));
      return;
    }
    if (
      attachments.some((attachment) => attachment.kind === "image") &&
      !imageTargetsSupport(effectiveText, effectiveChannelMode)
    ) {
      dispatch({ type: "error", message: t("composer.error.noImages") });
      return;
    }
    const sentThread = freshPrompt && startedThread && bot ? newChatThreadId(bot.id) : threadId, sentDraftId = sentThread === threadId ? draftId : `bot:${bot?.id ?? ""}:${sentThread}`;
    const { sent: sentAttachments, left: leftPictures } = picturesForSend(threadId, attachments, !bot || Boolean(group) || (effectiveChannelMode !== "goal" && sentThread === threadId));
    const sourceReferences = sentAttachments.flatMap(a => a.kind === "paste" && a.resource ? [a.resource] : []);
    const resolved = sourceReferences.length ? await sources.prepare(sentAttachments, sourceReferences) : sentAttachments;
    if (!resolved) return;
    const fileTurn = web && Boolean(pendingImage || resolved.length);
    let sendChoices=appChoices;
    if(web && !fileTurn && bot && !group && !guest && /(?:^|\s)@|^(?:ken[, ]+)?(?:please |hãy )?(?:đọc|tìm|xem|kiểm tra|liệt kê|tóm tắt|phân tích|read|check|list|find|show|summari[zs]e|analy[sz]e)\s/iu.test(effectiveText.trim())){
      const [{botAppsFrom,loadAppCards},{preloadConnectedApps},{appMentionChoices}]=await Promise.all([
        import("./bot-settings/useBotApps"),import("@/lib/connected-apps"),import("@/lib/app-mentions")]);
      const [inventory,cards]=await Promise.all([preloadConnectedApps(),loadAppCards()]);
      const {apps}=botAppsFrom(bot,inventory,cards);
      sendChoices=appMentionChoices(apps,{composioMcp:true},[...bots,...teammates.people]);
    }
    const tagged = fileTurn ? undefined : appsField(effectiveText, sendChoices, bots).apps;
    if(web && bot && !group && !guest && tagged?.length &&
      /(?:^|\s)(send|delete|create|update|post|edit|share|gửi|xóa|xoá|tạo|sửa|đăng|chia sẻ)(?:\s|$)/iu.test(effectiveText) &&
      !/(?:^|\s)(read|list|find|show|summarize|đọc|liệt kê|tìm|xem|tóm tắt)(?:\s|$)/iu.test(effectiveText)){
      dispatch({type:"togglePlugins",open:true,surface:"apps",search:"@"+tagged[0]});
      return;
    }
    const webPhotoOnly = Boolean(web && pendingImage && !effectiveText.trim() && !freshPrompt && !resolved.length && !hasScans);
    const webPhotos = pendingImage ? { webImage: pendingImage, webPhotoOnly, webPhotoHistory: batch?.owners.map(owner => !owner) } : {};
    const question = !web || effectiveText.trim() || freshPrompt ? freshPrompt || effectiveText : hasScans ? ocrPrompt : pendingImage
      ? (Array.isArray(pendingImage)?t("chat.file.describeAll"):t("chat.file.describe"))
      : resolved.length ? (t("chat.file.summary")) : effectiveText;
    const documents = web ? resolved.flatMap((a, i) => a.kind === "paste" && a.webFileName
      ? [[i + 1, a.text.length] as [number, number]] : []) : [];
    const webDocuments = documents.length ? { webDocuments: documents } : {};
    const composed = composeMessage(serializeThreadRefs(question, threads, currentBotId), resolved);
    if (web && (resolved.length ? new TextEncoder().encode(composed).length>524288 : composed.length>60000)) {
      setAttachmentNotice(t("chat.file.tooLong"));return;
    }
    if (!composed && !commentsQueued) return;
    stopDictation();
    const body = restoredRequestText(draftId) ?? composed;
    const dataContext = restoredSendId(draftId) ? restoredSendData(draftId) : dataContextFor(body, store.state().computerOpen ? store.state().dataView : null, !group && bot ? { botId: bot.id, threadId: sentThread } : undefined);
    const sentDraft: ComposerDraftSnapshot = {
      draftId: sentDraftId, ...webDocuments,
      ...(pendingImage ? { ...webPhotos, webPhotoSizes:batch?.sizes, webPhotoOwners:batch?.owners } : {}),
      revision: draftRevision(sentDraftId),
      sendId: restoredSendId(sentDraftId) ?? randomUuid(),
      text: freshPrompt || draftText,
      requestText: body,
      attachments: sentThread === threadId ? [...attachments] : sentAttachments,
      ...(sourceReferences.length ? { sourceReferences } : {}),
      dataContext,
      workBotUploadReceipts: selectedUploadReceipts(attachments),
      reply: sentThread === threadId ? replyTo ?? null : null,
      replyToId: sentThread === threadId ? replyTo?.id : undefined,
      threadId: sentThread,
      channelMode: effectiveChannelMode, mentions: picks.ids(body), followUp,
    };
    if (pendingImage) showPicture(undefined);
    if (readTurn?.id===draftId && !readTurn.sendId) armTurn({id:draftId,sendId:sentDraft.sendId});
    if (group) {
      const points = effectiveChannelMode === "goal" ? null : takePointedChips(threadId, { files: false }); if (fromCiteCard) keepReadingPlaceFor(sentDraft.sendId);
      (onSendGroup ?? dispatch)({
        type: "sendGroup",
        ...webPhotos, ...webDocuments,
        groupId: group.id,
        text: body,
        sendId: sentDraft.sendId,
        replyToId: replyTo?.id,
        threadId,
        mode: effectiveChannelMode, mentions: sentDraft.mentions,
        ...(points ? { pointed: points.pointed } : {}), ...(followUp ? { followUp } : {}),
        onError: () => { points?.restore(); restoreDraft(sentDraft); },
      });
      roomMessageSent(effectiveChannelMode, busy);
    } else if (bot) {
      if (freshPrompt && startedThread) dispatch({ type: "newTask", botId: bot.id });
      const points = effectiveChannelMode === "goal" ? null : takeAllPointed(sentThread, attachments); const page = effectiveChannelMode === "goal" ? undefined : openPageFor(sentThread);
      const pointed = points?.pointed;
      const appRoute = fileTurn ? {} : appsField(body, sendChoices, bots);
      const sending: ComposerDraftSnapshot = {
        ...sentDraft, ...(web ? { webAppRoute: appRoute } : {}), ...(points ? { pointed: points.pointed, commentIds: points.commentIds } : {}),
        sendId: restoredSendId(sentDraftId) === undefined ? sentDraft.sendId : restoredSendIdFor(sentDraftId, points?.commentIds ?? []) ?? randomUuid(),
      }; if (fromCiteCard) keepReadingPlaceFor(sending.sendId);
      if (web) browserSendId.current=sending.sendId;
      dispatch({
        ...webPhotos, ...webDocuments,
        type: "send", botId: bot.id, text: body, workBotUploadReceipts: sentDraft.workBotUploadReceipts, sendId: sending.sendId, replyToId: sentThread === threadId ? replyTo?.id : undefined, threadId: sentThread, dataContext, mode: effectiveChannelMode, mentions: sentDraft.mentions,
        ...(pointed ? { pointed } : {}), ...(page ? { openPage: page } : {}), ...(followUp ? { followUp } : {}), ...appRoute,
        onAccepted: whenQuestionAccepted(!attachments.length && !group && !replyTo && effectiveChannelMode === "chat" ? text : "", () => { acceptBrowserPicks(pointed); recordSlashSkillUse(effectiveText, sentDraft.sendId); }),
        onError: () => { if (restoreDraft(sending, points ? !points.fits() : false) === "restored") points?.restore(); },
      });
      directMessageSent(state.instances, bot.modelSelection?.instanceId, busy && followUp !== "steer");
    }
    setText("");
    setAttachments(leftPictures); picks.clear();
    onConsumeReply?.();
    setChannelMode("chat");
  };

  useBrowserBatchSend(draftId, threadId, draftText, attachments,
    !paidOnly && !web && !group && !guest && !locked && !attachmentPending && !busy && !calling && !placed &&
    !recording && !replyTo && !commentsQueued && !freshPrompt && !pendingImage && effectiveChannelMode === "chat",
    () => void send());
  useSendOnRequest(draftId, () => send(followUpFor(false), true), !paidOnly && !locked && !attachmentPending);
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (paidOnly) {
      const files = Array.from(e.clipboardData.files ?? []);
      if (files.length || clipboardHasImages(e.clipboardData)) {
        e.preventDefault();
        void pickFiles(files.length ? files : clipboardImageFiles(e.clipboardData));
      }
      return;
    }
    const pastedFiles = clipboardFilesToAttach(e.clipboardData); if (placed && (pastedFiles.length || clipboardHasImages(e.clipboardData))) { e.preventDefault(); filesThere(); return; }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      void pickFiles(pastedFiles);
      return;
    }
    const imageFiles = clipboardImageFiles(e.clipboardData);
    if (imageFiles.length > 0 || clipboardHasImages(e.clipboardData)) {
      e.preventDefault();
      if (web && imageFiles.length) {void pickFiles(imageFiles);return;}
      if (!engineSupportsImages) {
        dispatch({
          type: "error",
          message: t("composer.error.noImages"),
        });
        return;
      }
      if (!imageFiles.length) {
        dispatch({ type: "error", message: t("composer.error.clipboardImage") });
        return;
      }
      const kept = imagesThatFit(imageFiles, imageSlotsLeft(attachments), setAttachmentNotice, imageBytesLeft(attachments));
      changeDraftAttachmentPending(draftId, true);
      void (async () => {
        try {
          const results = await Promise.allSettled(kept.map(uploadImage));
          for (const result of results) {
            if (result.status === "rejected") {
              dispatch({
                type: "error",
                message: result.reason instanceof Error ? result.reason.message : "image upload failed",
              });
            }
          }
        } finally {
          changeDraftAttachmentPending(draftId, false);
        }
      })();
      return;
    }
    const pasted = e.clipboardData.getData("text/plain");
    const reference = threadTokenFromPaste(pasted, threads, currentBotId);
    if (reference) {
      e.preventDefault();
      const start = e.currentTarget.selectionStart ?? text.length;
      const end = e.currentTarget.selectionEnd ?? start;
      const { lead, trail } = threadTokenSpacing(text, start, end);
      const token = lead + reference.token + trail;
      editText(text.slice(0, start) + token + text.slice(end));
      const at = start + token.length;
      setCaret(at);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.setSelectionRange(at, at);
      });
      return;
    }
    if (!isLongPaste(pasted)) return;
    e.preventDefault();
    const start = e.currentTarget.selectionStart;
    const end = e.currentTarget.selectionEnd;
    if (start !== end) {
      editText(`${text.slice(0, start)}${text.slice(end)}`);
      setCaret(start);
    }
    editAttachments((prev) => [...prev, pasteAttachment(pasted)]);
  };

  const toggleGoal = () => {
    markDraftEdited(draftId);
    if (typedGoalText !== null) {
      const nextCaret = Math.max(0, caret - (text.length - typedGoalText.length));
      editText(typedGoalText);
      setCaret(nextCaret);
      setChannelMode("chat");
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.setSelectionRange(nextCaret, nextCaret);
      });
      return;
    }
    if (commandPrefix) editDraft(text);
    setChannelMode((current) => current === "goal" ? "chat" : "goal");
  };
  const [mediaKind,chooseMedia]=useState<"image"|"video"|null>(null);
  const onMedia=import.meta.env.VITE_STARTUPBOT_BROWSER_APP==="1" ? (kind:"image"|"video"|"screen")=>{
    if (guest) return guest.requireAccount();
    if (kind!=="screen") return chooseMedia(kind);
    if (locked || attachmentPending || (batch?.images.length??0)>=10) {
      setAttachmentNotice(t("chat.file.captureBusy"));
      return;
    }
    void readWebFiles(captureWebFrame);
  } : undefined;
  const goal = import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1" && !group?.dm ? { on: effectiveChannelMode === "goal", onToggle: toggleGoal, solo: !group } : undefined;

  return {
    paidPlan, simpleDock, canSearch, searchCommand, text, viFollow, editText,
    ordinaryEmpty: !ordinaryText && !ordinaryAttachments.length && !ordinaryPending && !replyTo && !commentsQueued &&
      !failedSends.length && !pendingCount && !approvals.length && !calling && !ordinaryHistory &&
      !bot?.switchingTo && !bot?.waitingForTeammates && channelMode === "chat" && !placed,
    web, canLearn, webLesson, draftId, group, bot,
    reading, cancelReading:()=>readController.current?.abort(), photoOwners:batch?.owners, extractText:()=>{
      if(!text.includes(ocrPrompt)) editText(text.trim()?ocrPrompt+"\n"+text:ocrPrompt);
      inputRef.current?.focus();
    },
    showLesson, nextText, guest, locked, mediaKind, chooseMedia,
    threadId, state, remoteClient, attachments, busy, blocking,
    replyTo, attachmentPending, channelMode, voice, setVoice, setCaret, startInline,
    armTurn, inputRef, readTurn, pendingImage, removePicture, setAttachmentNotice,
    speechError, dismissSpeechError, side, fork, send, failedSends,
    retryFailedSend, commandListRef, commandMotion, commandCandidates, highlight, pickCommand,
    setHighlight, activation, mentionListRef, mentionMotion, candidates, unmatched,
    pickMention, approval, approvalBot, approvals, interruptTurn, removeAttachment,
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
    callShown, pinPlace, composerLayout, stoppable, mayStop, stopInSlot,
    slot, contextMenu, sendNames, followUpDefault, approvalDialogs, threadCommandDialog, zalo
  };
}
