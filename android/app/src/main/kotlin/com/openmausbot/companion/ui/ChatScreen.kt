// Modified for StartupBot; original copyright and license retained.
package com.openmausbot.companion.ui

import com.openmausbot.companion.ProductAnalytics

import android.content.ActivityNotFoundException
import android.view.KeyCharacterMap
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import com.openmausbot.companion.R
import com.openmausbot.companion.core.AttachmentPolicy
import com.openmausbot.companion.core.Chat
import com.openmausbot.companion.core.RoomCouncilMode
import com.openmausbot.companion.core.ChatTarget
import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.Dictation
import com.openmausbot.companion.dictation.VoiceMessage
import com.openmausbot.companion.core.DisplayedMessageAttachment
import com.openmausbot.companion.core.DownloadedFile
import com.openmausbot.companion.core.LocalMessageLink
import com.openmausbot.companion.core.Message
import com.openmausbot.companion.core.MobileChatSharing
import com.openmausbot.companion.core.NativeFileReviewTarget
import com.openmausbot.companion.core.NativeFileReviewScope
import com.openmausbot.companion.core.PendingMessageAttachment
import com.openmausbot.companion.core.QueuedSend
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.AgentBatchCommand
import com.openmausbot.companion.core.ThreadRef
import com.openmausbot.companion.core.TranscriptRow
import com.openmausbot.companion.core.chat
import com.openmausbot.companion.core.target
import com.openmausbot.companion.core.transcriptRows
import com.openmausbot.companion.core.unreadElsewhere
import com.openmausbot.companion.storage.hasLegacyChiefTitle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun ChatScreen(
    destination: Destination.Conversation,
    onResolved: (ChatTarget) -> Unit,
    onBack: () -> Unit,
    onOpenComputer: (String) -> Unit,
    onOpenOverview: (String) -> Unit,
    retainsDraft: (chatId: String) -> Boolean = { false },
    onOpenChat: (Chat) -> Unit = {},
) {
    val session = LocalCompanion.current.session
    val textImport: MobileTextImportModel = viewModel()
    val state by session.state.collectAsState()

    val resolution = remember(state, destination) {
        ThreadResolution.resolve(state, destination)
    }
    when (resolution) {
        ThreadResolution.Result.Waiting -> {
            BackHandler { textImport.discard(); onBack() }
            OpeningThread { textImport.discard(); onBack() }
        }
        ThreadResolution.Result.Gone -> LaunchedEffect(destination) { textImport.discard(); onBack() }
        is ThreadResolution.Result.Open -> {
            val resolved = (destination as? Destination.Thread)?.let { resolution.chat.target }
            LaunchedEffect(resolved) { if (resolved != null) onResolved(resolved) }
            key(state.clearRevisions[resolution.chat.threadId]) {
                LoadedChat(resolution.chat, state, onBack, onOpenComputer, onOpenOverview, retainsDraft, onResolved, onOpenChat)
            }
        }
    }
}

@Composable
private fun OpeningThread(onBack: () -> Unit) {
    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = CompanionSpacing.row, vertical = CompanionSpacing.tight),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BackPill(unreadElsewhere = 0, onBack = onBack)
        }
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp)
        }
    }
}

@Composable
internal fun LoadedChat(
    chat: Chat,
    state: CompanionState,
    onBack: () -> Unit,
    onOpenComputer: (String) -> Unit,
    onOpenOverview: (String) -> Unit,
    retainsDraft: (chatId: String) -> Boolean,
    onSelectTask: (ChatTarget) -> Unit,
    onOpenChat: (Chat) -> Unit,
    home: HomeComposer? = null,
) {
    val threadId = chat.threadId
    val chatId = chat.id
    val draftKey = chat.threadId
    val environment = LocalCompanion.current
    val session = environment.session
    val dictation = environment.dictation
    val chatDrafts = home?.drafts ?: environment.chatDrafts
    val haptics = rememberHaptics()
    val scope = rememberCoroutineScope()
    var threadOpenJob by remember { mutableStateOf<Job?>(null) }
    DisposableEffect(threadId) {
        onDispose { threadOpenJob?.cancel() }
    }
    val lifecycleOwner = LocalLifecycleOwner.current
    val queuedSends = state.pendingQueued[threadId].orEmpty()
    val steeringInstanceIds by session.steeringInstanceIds.collectAsState()
    val steerTarget = (chat as? Chat.BotChat)?.bot
    val engineCanSteer = steerTarget?.modelSelection?.instanceId
        ?.let { it in steeringInstanceIds }
        ?: false
    var steering by remember(threadId) { mutableStateOf(false) }
    val steerEpoch = session.clientEpoch.collectAsState().value
    val queuedNotice = stringResource(R.string.ui_steer) + " · " + stringResource(R.string.ui_attention_queued)
    val steerNow: ((String) -> Unit)? = steerTarget?.takeIf { engineCanSteer && chat.busy }?.let { target ->
        { queueId ->
            if (!steering) {
                haptics.play(HapticCue.SELECT)
                dictation.stop()
                steering = true
                scope.launch {
                    try { session.steerQueued(queueId, target, steerEpoch, queuedNotice) }
                    finally { steering = false }
                }
            }
        }
    }
    var showingTasks by remember { mutableStateOf(false) }
    var creatingThread by remember(chatId) { mutableStateOf(false) }
    var showingProfile by rememberSaveable { mutableStateOf(false) }
    var showingPlus by remember(threadId) { mutableStateOf(false) }
    val connection by session.connection.collectAsState()
    var callRequest by remember(session, chatId, threadId, connection?.id, steerEpoch) {
        mutableStateOf<MobileChatSharing.Choice?>(null)
    }
    val showingCall = callRequest != null
    val focusManager = LocalFocusManager.current
    val context = LocalContext.current
    val uriHandler = LocalUriHandler.current

    val attachmentDraft = remember(draftKey, chatDrafts) {
        chatDrafts.register(chatId, draftKey)
        chatDrafts.attachments(draftKey)
    }
    val attachments = attachmentDraft.items
    var preparingAttachments by attachmentDraft.preparing
    var sendingMessage by attachmentDraft.sending
    var attachmentError by attachmentDraft.error
    var pickerDraft by remember { mutableStateOf(attachmentDraft) }
    var openingFileName by remember(threadId) { mutableStateOf<String?>(null) }
    var fileOpenError by remember(threadId) { mutableStateOf<String?>(null) }
    var filePreview by remember(threadId) { mutableStateOf<FilePreviewItem?>(null) }
    var fileReviewScope by remember(threadId) { mutableStateOf<NativeFileReviewScope?>(null) }
    var reviewingFile by remember(threadId) { mutableStateOf(false) }
    var fileDownloadJob by remember(threadId) { mutableStateOf<Job?>(null) }
    val filePreviews = remember(context) { FilePreviews(context) }
    DisposableEffect(filePreviews) {
        onDispose {
            fileDownloadJob?.cancel()
            filePreviews.clear()
        }
    }
    DisposableEffect(filePreviews, threadId) {
        onDispose {
            filePreviews.invalidateCurrent()
            fileDownloadJob?.cancel()
        }
    }

    suspend fun importInto(target: ChatDraftHolder.Attachments, count: Int, read: suspend (Int, Int) -> PendingMessageAttachment) {
        if (target.preparing.value || target.sending.value) return
        val existing = target.items.toList()
        if (count > AttachmentPolicy.MAXIMUM_ITEMS - existing.size) {
            target.error.value = AttachmentImportRules.TOO_MANY
            return
        }
        target.preparing.value = true
        target.error.value = null
        try {
            val imported = mutableListOf<PendingMessageAttachment>()
            for (index in 0 until count) {
                val remaining = AttachmentImportRules.remainingBytes(existing + imported)
                val candidate = withContext(Dispatchers.IO) { read(index, remaining) }
                AttachmentPolicy.validate(existing + imported + candidate)
                imported += candidate
            }
            target.items += imported
            haptics.play(HapticCue.SELECT)
        } catch (error: Exception) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            target.error.value = error.message ?: context.getString(R.string.ui_attach_failure)
        } finally {
            target.preparing.value = false
        }
    }

    val pickPhotos = rememberLauncherForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(AttachmentPolicy.MAXIMUM_ITEMS),
    ) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        val target = pickerDraft
        scope.launch {
            importInto(target, uris.size) { index, remaining ->
                AttachmentImport.readPhoto(context.contentResolver, uris[index], index, uris.size, remaining)
            }
        }
    }
    val pickFiles = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        val target = pickerDraft
        scope.launch {
            importInto(target, uris.size) { index, remaining ->
                AttachmentImport.readDocument(context.contentResolver, uris[index], remaining)
            }
        }
    }

    /** Every computer-local attachment takes the authenticated message-file route. */
    fun openFile(
        path: String,
        message: Message,
        prepared: DownloadedFile? = null,
        preferredName: String? = null,
        cacheResult: Boolean = false,
        reviewLinkedFile: Boolean = false,
    ) {
        val requestGeneration = filePreviews.beginRequest()
        val requestedThreadId = threadId
        val review = if (reviewLinkedFile && chat is Chat.BotChat)
            NativeFileReviewTarget.create(chat.bot.id, requestedThreadId, message.id, path)?.let(session::nativeFileReviewScope)
        else null
        fileDownloadJob?.cancel()
        fileOpenError = null
        openingFileName = preferredName ?: prepared?.filename ?: FilePreviewRules.nameForOpening(path)
        fileDownloadJob = scope.launch {
            val fetched = prepared ?: session.downloadFile(
                requestedThreadId,
                message.id,
                path,
                cacheResult = cacheResult,
            )
            if (!filePreviews.isCurrent(requestGeneration)) return@launch
            openingFileName = null
            if (fetched == null) {
                fileOpenError = session.actionError ?: context.getString(R.string.ui_open_file_failure)
                session.actionError = null
                return@launch
            }
            val item = try {
                withContext(Dispatchers.IO) { filePreviews.store(fetched, requestGeneration) }
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (_: Throwable) {
                if (!filePreviews.isCurrent(requestGeneration)) return@launch
                fileOpenError = context.getString(R.string.ui_preview_file_failure)
                return@launch
            } ?: return@launch
            if (!filePreviews.isCurrent(requestGeneration)) return@launch
            fileReviewScope = review?.takeIf(session::nativeFileReviewIsCurrent)
            reviewingFile = false
            filePreview = item
        }
    }

    fun openLink(url: String, message: Message) {
        when (val target = LocalMessageLink.resolve(url)) {
            is LocalMessageLink.Web -> runCatching { uriHandler.openUri(target.url) }
                .onFailure { fileOpenError = context.getString(R.string.ui_open_link_failure) }
            is LocalMessageLink.DesktopFile -> openFile(target.path, message, reviewLinkedFile = true)
            null -> fileOpenError = context.getString(R.string.ui_unsafe_link)
        }
    }

    fun openAttachment(
        attachment: DisplayedMessageAttachment,
        message: Message,
        downloaded: DownloadedFile?,
    ) = openFile(
        attachment.path,
        message,
        downloaded,
        preferredName = attachment.name,
        cacheResult = true,
    )

    fun openThread(ref: ThreadRef) {
        threadOpenJob?.cancel()
        threadOpenJob = scope.launch {
            val bot = session.openThread(ref) ?: return@launch
            if (bot.id == chatId) onSelectTask(ChatTarget.Bot(bot.id, bot.threadId)) else onOpenChat(Chat.BotChat(bot))
        }
    }
    val focusedMessageId by session.focusedMessageId.collectAsState()

    val dictationListening by dictation.isListening.collectAsState()
    val dictationStarting by dictation.isStarting.collectAsState()
    val dictationError by dictation.error.collectAsState()
    val dictationLocked = dictationListening || dictationStarting

    val rawTranscript = remember(state, threadId) { state.visibleTranscript(threadId) }
    val activityDetail by environment.chatPreferences.activityDetail.collectAsState()
    val quickReplies by environment.chatPreferences.quickReplies.collectAsState()
    var revealedActivity by remember(connection?.id, threadId, activityDetail) { mutableStateOf<String?>(null) }
    val revealing = focusedMessageId ?: revealedActivity
    val transcript = remember(rawTranscript, activityDetail, revealing) {
        transcriptRows(rawTranscript, activityDetail, revealing)
    }
    var expandedTurns by remember(threadId) { mutableStateOf(emptySet<String>()) }
    var revealedTurnMessageId by remember(threadId) { mutableStateOf<String?>(null) }
    val predictiveChips = remember(quickReplies) {
        quickReplies.map { PredictiveChip(title = it.title, prompt = it.prompt, icon = it.icon) }
    }
    val streaming = state.streaming[threadId]
    val reasoning = state.reasoning[threadId]
    val tail = LiveTail.of(streaming = streaming, reasoning = reasoning, busy = chat.busy, detail = activityDetail)
    val liveText = streaming?.takeIf { tail == TranscriptTail.STREAM }
    val liveReasoning = reasoning?.takeIf { tail == TranscriptTail.REASONING }
    val hasMore = state.hasMore[threadId] == true
    val pendingApproval = remember(rawTranscript) {
        ComposerAccessories.hasPendingApproval(rawTranscript)
    }

    val heldOnEntry = remember(draftKey, chatDrafts) { chatDrafts.get(draftKey) }
    val composerSaver = remember(draftKey, chatDrafts) {
        ChatComposerDraft.saver(draftKey, chatDrafts)
    }
    // A Home draft belongs to one live owner. Never restore it into a different session.
    val composer = if (home != null) remember(draftKey, chatDrafts) {
        chatDrafts.composer(draftKey)
    } else rememberSaveable(draftKey, chatDrafts, saver = composerSaver) {
        chatDrafts.composer(
            draftKey,
            initialSaveable = heldOnEntry?.typedSnapshot.orEmpty(),
        )
    }
    val draft = composer.text
    val supportsCouncil = (chat as? Chat.RoomChat)?.room?.let { it.councilAvailable && it.dm != true } == true
    val supportsBoard = supportsCouncil && (chat as? Chat.RoomChat)?.room?.kenBoardAvailable == true
    val editorGeneration by session.draftBlockEditorGeneration.collectAsState()
    val draftEditors = rememberDraftBlockEditors(
        com.openmausbot.companion.core.DraftBlockEditorIdentity(connection?.id, editorGeneration),
        threadId,
        state.clearRevisions[threadId],
    )
    val loadedMessages = state.messages[threadId].orEmpty()
    LaunchedEffect(draftEditors, loadedMessages) { draftEditors.retain(loadedMessages) }
    val desktopControls = connection?.serverEnvironmentId?.startsWith("startupbot-mobile:") != true
    val canAddAttachment = desktopControls &&
        AttachmentImportRules.canAdd(attachments.size, preparingAttachments, sendingMessage) &&
        (!supportsCouncil || composer.council == RoomCouncilMode.OFF)
    var hudOpen by remember(draftKey, chatDrafts) {
        mutableStateOf(SlashCommands.openOnEntry(composer.text))
    }
    val listState = rememberLazyListState()

    fun publishFrom(composerDraft: ChatComposerDraft) {
        hudOpen = SlashCommands.opensOnDraft(composerDraft.text)
    }

    val textImportDestination = remember(connection?.id, composer, desktopControls) {
        connection?.id?.takeUnless { desktopControls }?.let { MobileTextImport.Destination(it, threadId) }
    }
    val currentTextImportDestination by rememberUpdatedState(textImportDestination)
    var requestedTextImport by rememberSaveable { mutableStateOf<ArrayList<String>?>(null) }
    val restoreState by session.restoreState.collectAsState()
    var importConnectionResolved by remember { mutableStateOf(false) }
    SideEffect {
        if (restoreState != Session.RestoreState.Pending) importConnectionResolved = true
        requestedTextImport = MobileTextImport.retainPickerSlot(
            requestedTextImport, textImportDestination, importConnectionResolved,
        )
    }
    val textImport: MobileTextImportModel = viewModel()
    val pendingTextImport = textImport.pending
    SideEffect {
        if (pendingTextImport != null && textImportDestination?.matchesRequest(pendingTextImport.destination) == true) {
            textImport.bindLock(attachmentDraft)
        }
    }
    LaunchedEffect(pendingTextImport, textImportDestination, importConnectionResolved) {
        val pending = pendingTextImport ?: return@LaunchedEffect
        val destination = textImportDestination
        if (destination == null && !importConnectionResolved) return@LaunchedEffect
        if (destination == null || !destination.matchesRequest(pending.destination) ||
            !destination.isCurrent(currentTextImportDestination, session.connection.value?.id)
        ) {
            textImport.discard()
            preparingAttachments = false
            return@LaunchedEffect
        }
        val result = pending.result ?: return@LaunchedEffect
        textImport.discard()
        preparingAttachments = false
        result.fold(
            onSuccess = { text ->
                try {
                    composer.onTypedChange(MobileTextImport.append(composer.text, text))
                    publishFrom(composer)
                } catch (error: MobileTextImport.Rejected) {
                    attachmentError = context.getString(R.string.mobile_import_text_limit)
                }
            },
            onFailure = { error ->
                val message = when ((error as? MobileTextImport.Rejected)?.problem) {
                    MobileTextImport.Problem.FORMAT -> R.string.mobile_import_text_format
                    MobileTextImport.Problem.TOO_LARGE -> R.string.mobile_import_text_limit
                    else -> R.string.mobile_import_text_failed
                }
                attachmentError = context.getString(message)
            },
        )
    }
    val pickTextFile = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val request = requestedTextImport
        requestedTextImport = null
        val destination = currentTextImportDestination
        if (uri == null || destination == null || !destination.matchesRequest(request) ||
            !destination.isCurrent(textImportDestination, session.connection.value?.id) ||
            preparingAttachments || sendingMessage
        ) return@rememberLauncherForActivityResult
        preparingAttachments = true
        attachmentError = null
        dictation.stop()
        textImport.start(destination.saveRequest(), context.applicationContext.contentResolver, uri, attachmentDraft)
    }
    val canImportText = textImportDestination != null && requestedTextImport == null &&
        !preparingAttachments && !sendingMessage && !dictationLocked
    val sharing = session.mobileSharing.choice.collectAsState().value
    val liveEpoch = session.workspaceLiveEpoch.collectAsState().value
    val ownerId = connection?.id
    val cleared = state.clearRevisions[threadId]
    val revision = composer.editRevision
    val selectedModel = chat.consentModel()
    val attachmentIds = attachments.map { it.id }
    val voiceDestination = VoiceDestination(chatId, threadId, ownerId, cleared, selectedModel,
        attachmentIds, revision, steerEpoch, sharing)
    var voiceReview by remember(attachmentDraft, voiceDestination) {
        mutableStateOf(attachmentDraft.resume(voiceDestination))
    }

    DisposableEffect(lifecycleOwner, threadId) {
        dictation.bind(lifecycleOwner)
        onDispose { dictation.unbind(lifecycleOwner) }
    }

    DisposableEffect(chatId) {
        onDispose {
            if (!retainsDraft(chatId)) {
                chatDrafts.clearOwner(chatId)
            }
        }
    }

    if (!showingCall) {
        LaunchedEffect(composer, dictation, textImport) {
            dictation.transcript.drop(1).collect { next ->
                if (callRequest != null || textImport.pending != null) return@collect
                val merged = Dictation.draft(base = dictation.base, transcript = next)
                composer.onDictation(merged)
                publishFrom(composer)
            }
        }
    }
    LaunchedEffect(dictationListening) {
        if (dictationListening) focusManager.clearFocus()
    }
    LaunchedEffect(showingPlus) { if (showingPlus) dictation.stop() }
    LaunchedEffect(showingTasks) { if (showingTasks) dictation.stop() }
    LaunchedEffect(showingProfile) { if (showingProfile) dictation.stop() }

    val liveCount = if (tail == TranscriptTail.NONE) 0 else 1
    if (home == null) {
        LaunchedEffect(chatId, threadId, connection?.id) {
            connection?.let { environment.chatPreferences.shortcuts(it).visited(chat) }
            environment.chatPreferences.rememberThread(chat, connection?.id)
        }

        val positioningSearch = focusedMessageId?.let { target ->
            transcript.any { it.id == target || it.containsMessage(target) }
        } == true
        if (chat.unread) {
            val pendingShare by environment.shareInbox.pending.collectAsState()
            val actionError by session.actionErrorFlow.collectAsState()
            ChatReadReceipt(chat, state, listState, steerEpoch, desktopControls,
                roomTail = rawTranscript.lastOrNull()?.id,
                roomRowKey = transcript.lastOrNull()?.id,
                covered = voiceReview != null || positioningSearch || showingPlus || showingTasks || showingProfile || showingCall ||
                    reviewingFile || filePreview != null || pendingShare != null || actionError != null)
        }
        LaunchedEffect(threadId, state.hasLoadedPage(threadId)) {
            session.loadThreadIfNeeded(threadId)
        }

        val headerCount = if (hasMore) 1 else 0
        val itemCount = headerCount + transcript.size + liveCount

        var settled by remember(threadId) { mutableStateOf(false) }
        LaunchedEffect(threadId, itemCount) {
            if (settled || itemCount == 0 || positioningSearch) return@LaunchedEffect
            listState.scrollToItem(itemCount - 1)
            settled = true
        }
        LaunchedEffect(threadId, transcript.lastOrNull()?.id) {
            if (!settled || itemCount == 0 || positioningSearch) return@LaunchedEffect
            listState.animateScrollToItem(itemCount - 1)
        }
        LaunchedEffect(threadId, tail, liveText?.length ?: 0) {
            if (liveCount == 0 || itemCount == 0) return@LaunchedEffect
            listState.scrollToItem(itemCount - 1)
        }
        LaunchedEffect(focusedMessageId, transcript.size) {
            val target = focusedMessageId ?: return@LaunchedEffect
            val index = transcript.indexOfFirst { row ->
                row.id == target || row.containsMessage(target)
            }
            if (index < 0) return@LaunchedEffect
            val turn = transcript[index] as? TranscriptRow.AssistantTurn
            revealedActivity = target.takeIf { transcript[index].kind == Message.Kind.ACTIVITY }
            if (turn != null) expandedTurns = expandedTurns + turn.turnId
            listState.scrollToItem(headerCount + index)
            settled = true
            if (turn != null) {
                revealedTurnMessageId = target
            } else {
                session.consumeFocus(target)
            }
            settled = true
        }
    }
    val bot = (chat as? Chat.BotChat)?.bot
    val canUsePrompt = attachments.isEmpty() && (draft.isEmpty() || SlashCommands.opensOnDraft(draft))
    val commands = if (desktopControls) {
        SlashCommands.forChat(chat).filterNot { it.effect is SlashEffect.Send && !canUsePrompt }
    } else {
        SlashCommands.IN_ROOM.filter { it.effect == SlashEffect.OpenTasks && chat.supportsTasks }
    }
    val pickPdf = if (!desktopControls && connection != null) {
        val clientEpoch by session.clientEpoch.collectAsState()
        key(connection?.id, clientEpoch, threadId, composer) {
            rememberPdfImport(
                guard = { connection?.id?.let(session::mobileDraftGuard) },
                append = { text, _ ->
                    composer.onTypedChange(MobileTextImport.append(composer.text, text))
                    publishFrom(composer)
                },
            )
        }
    } else null
    fun onAction(action: ChatActionId, addVoice: () -> Unit) {
        when (action) {
            ChatActionId.VOICE_NOTE -> addVoice()
            ChatActionId.DICTATE -> if (home?.current?.invoke() == true && !preparingAttachments && !sendingMessage && !dictationLocked) {
                focusManager.clearFocus()
                dictation.toggle(capturing = composer.text)
            }
            ChatActionId.CONNECT_APPS -> if (home?.current?.invoke() == true) {
                dictation.stop()
                focusManager.clearFocus()
                home.openApps()
            }
            ChatActionId.PDF -> if (canImportText) pickPdf?.invoke() else Unit
            ChatActionId.PHOTOS -> if (canAddAttachment) {
                pickerDraft = attachmentDraft
                pickPhotos.launch(
                PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                )
            }
            ChatActionId.FILES -> {
                if (canAddAttachment) {
                    pickerDraft = attachmentDraft
                    pickFiles.launch(AttachmentPolicy.PICKER_MIME_TYPES.toTypedArray())
                } else if (canImportText) {
                    requestedTextImport = textImportDestination?.saveRequest()
                    try {
                        pickTextFile.launch(MobileTextImport.mimeTypes.toTypedArray())
                    } catch (_: ActivityNotFoundException) {
                        requestedTextImport = null
                        attachmentError = context.getString(R.string.mobile_import_text_failed)
                    }
                }
            }
            ChatActionId.NEW_TASK -> if (!creatingThread && TaskRules.canCreate(chat)) {
                creatingThread = true
                scope.launch {
                    try {
                        val created = when (chat) {
                            is Chat.BotChat -> session.createTask(chat.bot, null)?.let(Chat::BotChat)
                            is Chat.RoomChat -> if (chat.supportsTasks) session.createTask(chat.room, null)
                                ?.let(Chat::RoomChat) else null
                        }
                        if (created == null) {
                            attachmentError = session.actionError ?: context.getString(R.string.ui_create_thread_failure)
                            session.actionError = null
                        } else onSelectTask(created.target)
                    } finally {
                        creatingThread = false
                    }
                }
            }
            ChatActionId.TASKS -> showingTasks = true
            ChatActionId.WATCH_COMPUTER -> {
                dictation.stop()
                if (bot != null) onOpenComputer(bot.id)
            }
            ChatActionId.SETTINGS -> if (bot != null) showingProfile = true
            ChatActionId.SHARE_MARKDOWN -> share(scope, environment, threadId, ShareFormat.MARKDOWN)
            ChatActionId.SHARE_JSON -> share(scope, environment, threadId, ShareFormat.JSON)
            ChatActionId.INTERRUPT -> if (bot != null) scope.launch { session.interrupt(bot, state.liveTurns[threadId]) }
        }
    }

    val recipients by session.providerRecipients.collectAsState()
    fun currentRecipient(labels: Map<Pair<String, String>, String>) =
        if (desktopControls) selectedModel?.let { labels[it.instanceId to it.model] }
        else confirmedRecipient(selectedModel)
    val recipient = currentRecipient(recipients)
    val batchDraft = remember(desktopControls, bot?.chiefOfStaff, draft) {
        !desktopControls && bot?.chiefOfStaff == true && AgentBatchCommand.attempted(draft)
    }
    val needsSharing = !batchDraft && ownerId != null && (sharing?.connectionId != ownerId || !sharing.allowed)
    val hasContent = draft.isNotBlank() || (desktopControls && attachmentIds.isNotEmpty())
    var sharingDeferred by remember(composer, chatId, threadId, sharing, hasContent) {
        mutableStateOf(false)
    }
    val presentation = remember(composer, chatId, threadId, ownerId, cleared, selectedModel, recipient, attachmentIds) { Any() }
    val currentPresentation by rememberUpdatedState(presentation)
    fun currentComposer(): Boolean =
        scope.isActive && callRequest == null && currentPresentation === presentation &&
            lifecycleOwner.lifecycle.currentState == Lifecycle.State.RESUMED &&
            session.connection.value?.id == ownerId && session.clientEpoch.value == steerEpoch &&
            session.workspaceLiveEpoch.value == liveEpoch && session.status.value == Session.Status.Live &&
            session.state.value.clearRevisions[threadId] == cleared &&
            currentRecipient(session.providerRecipients.value) == recipient &&
            session.state.value.chat(chat.target)?.let { (desktopControls || !it.busy) && it.consentModel() == selectedModel } == true &&
            composer.text == draft && composer.editRevision == revision && attachments.map { it.id } == attachmentIds

    fun consentCurrent() = hasContent && currentComposer()

    fun canRecordVoice() = bot != null && ownerId != null && desktopControls && currentComposer() &&
        session.state.value.chat(chat.target)?.shopReadOnly == false && (home == null || home.current()) &&
        !preparingAttachments && !sendingMessage && !showingTasks && !showingProfile &&
        session.mobileSharing.choice.value === sharing && canAddAttachment

    voiceReview?.let { review ->
        val live = session.status.collectAsState().value == Session.Status.Live
        fun discardReview() {
            attachmentDraft.discard(review)
            if (voiceReview === review) voiceReview = null
        }
        LaunchedEffect(live, recipient, review) {
            if (live && recipient != null && recipient != review.recipient) discardReview()
        }
        fun canAttach() = voiceReview === review && recipient == review.recipient && canRecordVoice()
        key(review) {
            VoiceMessageDialog(
                review = review,
                onRecorded = { attachmentDraft.retain(review) },
                connected = live && recipient == review.recipient,
                current = ::canAttach,
                captureCurrent = { review.epoch == session.workspaceLiveEpoch.value && canAttach() },
                dismiss = ::discardReview,
                attach = { file, words ->
                    if (canAttach()) {
                        AttachmentPolicy.validate(attachments + file)
                        attachments.add(file)
                        attachmentError = null
                        if (words.isNotBlank()) {
                            composer.onDictation(VoiceMessage.draft(composer.text, words))
                            publishFrom(composer)
                        }
                        discardReview()
                    }
                },
            )
        }
    }

    var showingBatch by remember(presentation, revision, liveEpoch) { mutableStateOf(false) }
    if (showingBatch && batchDraft && bot != null) {
        AgentBatchDialog(draft, bot.id,
            presented = { showingBatch && currentComposer() && (home == null || home.current()) },
            onCreated = { if (composer.onSendResult(true, draft, revision)) publishFrom(composer) },
            onDismiss = { showingBatch = false },
        )
    }

    fun submit(explicitText: String? = null, allowAndSend: Boolean = false) {
        if (chat.shopReadOnly) return
        if (home != null && (!home.current() || session.workspaceLiveEpoch.value != liveEpoch)) return
        if (allowAndSend && (!needsSharing || sharingDeferred || !consentCurrent() ||
            explicitText != null || (!desktopControls && attachments.isNotEmpty()) || dictationLocked)) return
        // Cancels an in-flight permission prompt before it can open the
        // microphone after the message has already been sent.
        dictation.stop()
        val text = (explicitText ?: draft).trim()
        val council = if (explicitText == null && supportsCouncil) composer.council else RoomCouncilMode.OFF
        if (explicitText == null && composer.council != RoomCouncilMode.OFF && !supportsCouncil) return
        if (explicitText == null && composer.council.hasTwin && (chat as? Chat.RoomChat)?.room?.kenBoardState == null) return
        if (explicitText == null && composer.council.hasBoard && !supportsBoard) return
        if (council != RoomCouncilMode.OFF && attachments.isNotEmpty()) return
        if (text.isEmpty() && (council != RoomCouncilMode.OFF || attachments.isEmpty())) return
        if (preparingAttachments || sendingMessage || (!desktopControls && chat.busy)) return
        if (batchDraft && explicitText == null) {
            if (!allowAndSend && attachments.isEmpty() && !dictationLocked && currentComposer()) {
                focusManager.clearFocus()
                attachmentError = null
                showingPlus = false
                showingBatch = true
            }
            return
        }
        if (ownerId != null) {
            val choice = session.mobileSharing.choice.value ?: return
            if (choice.connectionId != ownerId || choice !== sharing) return
            if (!choice.allowed) {
                if (!allowAndSend) {
                    if (explicitText == null) {
                        focusManager.clearFocus()
                        sharingDeferred = false
                    }
                    return
                }
                if (!session.mobileSharing.set(choice, true)) return
            }
        }
        val approval = session.mobileSharing.choice.value?.takeIf { it.connectionId == ownerId && it.allowed } ?: return
        val guard = if (home == null && !allowAndSend) null else {
            session.captureHomeDispatch {
                (home == null || home.current()) && (!allowAndSend || consentCurrent())
            } ?: run {
                attachmentError = context.getString(R.string.ui_send_failure)
                return
            }
        }
        val outgoing = attachments.toList()
        val revisionAtSend = if (home == null && !allowAndSend) null else composer.editRevision
        val draftAtSend = draft
        val originConnectionId = connection?.id
        sendingMessage = true
        attachmentError = null
        showingPlus = false
        scope.launch {
            val sent = try {
                if (home?.current?.invoke() == false) return@launch
                session.send(council.message(text), outgoing, chat, originConnectionId, guard, approval)
            } finally {
                sendingMessage = false
            }
            if (sent) ProductAnalytics.log(ProductAnalytics.Event.Message)
            val settled = composer.onSendResult(sent, draftAtSend, revisionAtSend)
            if (settled) publishFrom(composer)
            if (!sent) {
                attachmentError = when (val failure = session.actionError) {
                    Session.UNCONFIRMED_SEND_LIMIT -> context.getString(R.string.ui_send_unconfirmed_limit)
                    Session.MOBILE_MESSAGE_TOO_LONG -> context.getString(R.string.share_too_much_text)
                    Session.UNCONFIRMED_SEND_MODEL_CHANGED -> context.getString(R.string.ui_retry_original_model)
                    null -> context.getString(R.string.ui_send_failure)
                    else -> failure
                }
                session.actionError = null
                return@launch
            }
            if (attachments.map { it.id } == outgoing.map { it.id }) attachments.clear()
            haptics.play(HapticCue.SEND)
            if (home != null && settled && home.current()) onOpenChat(chat)
        }
    }

    fun selectCommand(command: SlashCommand) {
        if (!hudOpen || command !in commands || composer.editRevision != revision || composer.text != draft) return
        CompanionHaptics.forCommand(command.effect)?.let { haptics.play(it) }
        when (val effect = command.effect) {
            SlashEffect.OpenComputer -> {
                dictation.stop()
                if (SlashCommands.opensOnDraft(draft)) composer.onTypedChange("")
                if (bot != null) onOpenComputer(bot.id)
            }

            SlashEffect.OpenTasks -> {
                dictation.stop()
                if (SlashCommands.opensOnDraft(draft)) composer.onTypedChange("")
                showingTasks = true
            }

            is SlashEffect.Send -> {
                if (attachments.isNotEmpty() || chat.shopReadOnly || sendingMessage || preparingAttachments || !currentComposer()) return
                val prompt = context.getString(effect.prompt)
                if (needsSharing || session.mobileSharing.choice.value !== sharing) {
                    dictation.stop()
                    focusManager.clearFocus()
                    composer.council = RoomCouncilMode.OFF
                    composer.onTypedChange(prompt)
                    sharingDeferred = false
                } else {
                    submit(prompt)
                }
            }
        }
        hudOpen = false
    }

    fun closeHud() {
        val next = SlashCommands.draftAfterClose(draft)
        if (next != draft) {
            composer.onTypedChange(next)
            publishFrom(composer)
        }
        hudOpen = false
    }

    fun leaveToRoster() {
        textImport.discard()
        composer.onLeaveToRoster()
        publishFrom(composer)
        onBack()
    }

    BackHandler(enabled = showingPlus) { showingPlus = false }
    BackHandler(enabled = !showingPlus && hudOpen) { closeHud() }
    BackHandler(enabled = home == null && !showingPlus && !hudOpen) { leaveToRoster() }

    Box(modifier = Modifier.fillMaxSize()) {
        Column(modifier = Modifier.fillMaxSize()) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .pointerInput(Unit) {
                        detectTapGestures { focusManager.clearFocus() }
                    },
            ) {
                if (home != null) {
                    home.welcome {
                        scope.isActive && composer.editRevision == revision && composer.text.isEmpty() &&
                            attachments.isEmpty() && !preparingAttachments && !sendingMessage && !showingPlus &&
                            !showingTasks && !showingProfile && !showingCall && !reviewingFile && filePreview == null &&
                            !dictation.isListening.value && !dictation.isStarting.value && requestedTextImport == null &&
                            textImport.pending == null && environment.shareInbox.pending.value == null &&
                            session.actionErrorFlow.value == null && !session.pairingRequested.value
                    }
                } else {
                    val reading = LocalReading.current
                    ReadingPaper(0.26f)
                    LazyColumn(
                        state = listState,
                        modifier = Modifier
                            .align(Alignment.Center)
                            .widthIn(max = LocalReading.current?.maximum ?: CHAT_CONTENT_MAX_WIDTH)
                            .fillMaxSize(),
                        contentPadding = PaddingValues(
                            start = reading?.inset ?: 16.dp,
                            end = reading?.inset ?: 16.dp,
                            top = HEADER_CLEARANCE,
                            bottom = 12.dp,
                        ),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (hasMore) {
                            item(key = LOAD_EARLIER_KEY) {
                                TextButton(
                                    onClick = {
                                        val anchor = transcript.firstOrNull()?.id
                                        scope.launch {
                                            session.loadOlder(threadId)
                                            if (anchor == null) return@launch
                                            val fresh = session.state.value
                                            val freshRows = transcriptRows(
                                                fresh.visibleTranscript(threadId),
                                                activityDetail,
                                                revealing,
                                            )
                                            val index = freshRows.indexOfFirst { row ->
                                                row.id == anchor || row.containsMessage(anchor)
                                            }
                                            if (index < 0) return@launch
                                            val offset = if (fresh.hasMore[threadId] == true) 1 else 0
                                            listState.scrollToItem(index + offset)
                                        }
                                    },
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Text(stringResource(R.string.ui_load_earlier_messages), fontSize = CompanionType.detail)
                                }
                            }
                        }

                        itemsIndexedKeyed(transcript, draftEditors) { index, message ->
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                if (TranscriptLayout.startsNewRowStretch(transcript, index)) {
                                    Text(
                                        text = RelativeStamp.separator(
                                            message.at,
                                            System.currentTimeMillis(),
                                            locale = LocalConfiguration.current.locales[0],
                                        ),
                                        fontSize = CompanionType.detail,
                                        color = secondaryTint,
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(top = 6.dp),
                                        textAlign = TextAlign.Center,
                                    )
                                }
                                when (message) {
                                    is TranscriptRow.Single -> MessageRow(
                                        chat = chat,
                                        message = message.message,
                                        endsRun = TranscriptLayout.endsRowRun(transcript, index),
                                        openLink = ::openLink,
                                        openAttachment = ::openAttachment,
                                        openThread = ::openThread,
                                        useDraftText = if (dictationLocked) null else { text ->
                                            val prior = composer.text
                                            composer.onTypedChange(if (prior.isEmpty()) text else prior + "\n\n" + text)
                                            publishFrom(composer)
                                        },
                                    )
                                    is TranscriptRow.ActivityRun -> ActivityRunChip(message.items, ::openThread)
                                    is TranscriptRow.AssistantTurn -> AssistantTurnChip(
                                        turn = message,
                                        chat = chat,
                                        expanded = message.turnId in expandedTurns,
                                        revealMessageId = revealedTurnMessageId,
                                        onRevealed = { target ->
                                            session.consumeFocus(target)
                                            if (revealedTurnMessageId == target) revealedTurnMessageId = null
                                        },
                                        onToggle = {
                                            expandedTurns = if (message.turnId in expandedTurns) expandedTurns - message.turnId
                                                else expandedTurns + message.turnId
                                        },
                                        openLink = ::openLink,
                                        openAttachment = ::openAttachment,
                                        openThread = ::openThread,
                                        useDraftText = if (dictationLocked) null else { text ->
                                            val prior = composer.text
                                            composer.onTypedChange(if (prior.isEmpty()) text else prior + "\n\n" + text)
                                            publishFrom(composer)
                                        },
                                    )
                                }
                            }
                        }

                        if (liveCount == 1) {
                            item(key = LIVE_BUBBLE_KEY) {
                                if (tail == TranscriptTail.WORKING) {
                                    WorkingBubble(name = chat.name, color = chat.color)
                                } else {
                                    StreamingBubble(text = liveText, reasoning = liveReasoning)
                                }
                            }
                        }
                    }

                    ChatHeader(
                        chat = chat,
                        desktopControls = desktopControls,
                        face = remember(chat, rawTranscript) {
                            MausState.forChat(chat, rawTranscript.lastOrNull())
                        },
                        unreadElsewhere = remember(state.bots, state.rooms, state.messages,
                            state.activeLeafIds, state.pendingEdits, chat.threadId) {
                            state.unreadElsewhere(chat.threadId)
                        },
                        onBack = { leaveToRoster() },
                        onOpenThreads = {
                            dictation.stop()
                            focusManager.clearFocus()
                            showingTasks = true
                        },
                        onWatchComputer = {
                            dictation.stop()
                            if (bot != null) onOpenComputer(bot.id)
                        },
                        onCall = {
                            val choice = session.mobileSharing.choice.value ?: return@ChatHeader
                            if (chat.shopReadOnly || choice.connectionId != ownerId || !currentComposer()) return@ChatHeader
                            if (choice.allowed && choice !== sharing) return@ChatHeader
                            dictation.stop()
                            focusManager.clearFocus()
                            callRequest = choice
                        },
                        onOpenProfile = {
                            if (bot != null) {
                                showingProfile = true
                            } else {
                                dictation.stop()
                                focusManager.clearFocus()
                                showingPlus = true
                            }
                        },
                        modifier = Modifier
                            .align(Alignment.TopCenter)
                            .widthIn(max = LocalReading.current?.maximum ?: CHAT_CONTENT_MAX_WIDTH),
                    )
                }
            }

            if (chat.shopReadOnly) {
                Text(stringResource(R.string.company_index_review_only), modifier = Modifier.padding(16.dp))
            } else Composer(
                modifier = Modifier
                    .align(Alignment.CenterHorizontally)
                    .widthIn(max = LocalReading.current?.maximum ?: CHAT_CONTENT_MAX_WIDTH),
                name = chat.name,
                homePrompt = home != null && chat.name == "Ken",
                homeTools = home != null,
                draft = draft,
                council = composer.council.takeIf { supportsCouncil },
                councilRoom = (chat as? Chat.RoomChat)?.room,
                onCouncilChange = { composer.council = it },
                accessory = ComposerAccessories.accessory(
                    hudOpen = hudOpen && commands.isNotEmpty(),
                    draft = draft,
                    busy = chat.busy,
                    pendingApproval = pendingApproval,
                    hasQuickReplies = !needsSharing && predictiveChips.isNotEmpty(),
                    hasAttachments = attachments.isNotEmpty(),
                ),
                commands = commands,
                chips = predictiveChips,
                plusOpen = showingPlus,
                dictationListening = dictationListening,
                dictationLocked = dictationLocked,
                dictationError = dictationError,
                attachments = attachments,
                sending = sendingMessage,
                preparing = preparingAttachments,
                busy = chat.busy,
                mobileBusy = !desktopControls && chat.busy,
                engineCanSteer = engineCanSteer,
                queuedSends = queuedSends,
                steering = steering,
                onSteer = steerNow,
                onCancelQueued = { queued ->
                    scope.launch { session.cancelQueued(queued, chat) }
                },
                onEditQueued = { queued ->
                    val target = composer
                    scope.launch {
                        if (queued.text.isNotBlank() && session.cancelQueued(queued, chat)) {
                            target.onTypedChange(queued.editDraft(keeping = target.text))
                            publishFrom(target)
                        }
                    }
                },
                openingFileName = openingFileName,
                attachmentError = fileOpenError ?: attachmentError,
                onRemoveAttachment = { attachment ->
                    if (!preparingAttachments && !sendingMessage) {
                        attachments.removeAll { it.id == attachment.id }
                        attachmentError = null
                    }
                },
                onDismissError = {
                    fileOpenError = null
                    attachmentError = null
                },
                onTogglePlus = {
                    dictation.stop()
                    if (!showingPlus) focusManager.clearFocus()
                    showingPlus = !showingPlus
                },
                onDraftChange = { next ->
                    if (dictationLocked) return@Composer
                    composer.onTypedChange(next)
                    publishFrom(composer)
                },
                onToggleDictation = {
                    if (preparingAttachments) return@Composer
                    focusManager.clearFocus()
                    dictation.toggle(capturing = draft)
                },
                needsSharing = needsSharing,
                sharingNotice = {
                    if (needsSharing && !showingCall && !sharingDeferred && hasContent) {
                        key(presentation, sharing, revision, liveEpoch) {
                            val notice = rememberCoroutineScope()
                            val status by session.status.collectAsState()
                            ChatSharingNotice(
                                recipient = recipient,
                                paired = desktopControls,
                                enabled = status == Session.Status.Live && sharing != null && sharing.connectionId == ownerId &&
                                    (desktopControls || !chat.busy) && !dictationLocked && !sendingMessage && !preparingAttachments &&
                                    (desktopControls || attachments.isEmpty()),
                                onNotNow = { if (notice.isActive) sharingDeferred = true },
                                onAllow = { if (notice.isActive) submit(allowAndSend = true) },
                            )
                        }
                    }
                },
                onSend = { submit() },
                onToggleHud = {
                    dictation.stop()
                    haptics.play(HapticCue.SELECT)
                    hudOpen = !hudOpen
                },
                onCloseHud = {
                    haptics.play(HapticCue.SELECT)
                    closeHud()
                },
                onSelectCommand = { selectCommand(it) },
                onSelectChip = { submit(it.prompt) },
            )
        }

        val canInterrupt = queuedSends.isEmpty() || state.liveTurns[threadId] != null ||
            steerTarget?.tasks?.firstOrNull { it.threadId == threadId }?.mobileTurnId != null
        val voiceEnabled = showingPlus && session.status.collectAsState().value == Session.Status.Live &&
            !dictationLocked && canRecordVoice()
        PlusSheet(
            open = showingPlus,
            actions = (if (home != null) {
                ChatActions.homeTools(desktopControls, canAddAttachment, canImportText,
                    !preparingAttachments && !sendingMessage && !dictationLocked)
            } else remember(chat, pendingApproval, canAddAttachment, desktopControls, canImportText, canInterrupt) {
                ChatActions.sheet(chat, pendingApproval, canAddAttachment, desktopControls, canImportText, canInterrupt)
            }).map { action ->
                if (action.id == ChatActionId.VOICE_NOTE) action.copy(enabled = action.enabled && voiceEnabled) else action
            },
            onDismiss = { showingPlus = false },
            onAction = {
                showingPlus = false
                onAction(it) {
                    if (canRecordVoice() && !dictation.locksComposer()) {
                        focusManager.clearFocus()
                        voiceReview = VoiceReview(voiceDestination, liveEpoch, recipient)
                    }
                }
            },
        )
    }

    if (showingTasks) {
        if (chat.supportsTasks) TaskSheet(chat = chat, onDismiss = { showingTasks = false }, onSelectTask = onSelectTask, onDeletedCurrent = { textImport.discard(); onBack() })
    }

    if (showingProfile && bot != null) {
        AgentProfileSheet(
            bot = bot,
            modelOnly = !desktopControls,
            onDismiss = { showingProfile = false },
            onOpenOverview = {
                onOpenOverview(it)
                showingProfile = false
            },
        )
    }

    val reviewStreamLive by session.pairedReadStreamLive.collectAsState()
    val reviewStreamEpoch by session.pairedReadStreamEpoch.collectAsState()
    val reviewClientEpoch by session.clientEpoch.collectAsState()
    filePreview?.let { item ->
        FilePreviewSheet(
            item = item,
            onDismiss = {
                filePreview = null
                fileReviewScope = null
                reviewingFile = false
                scope.launch(Dispatchers.IO) { filePreviews.dismiss(item) }
            },
            onShare = { filePreviews.share(item) },
            onOpen = { filePreviews.openWithSystem(item) },
            onReview = fileReviewScope?.takeIf {
                reviewStreamLive && it.streamEpoch == reviewStreamEpoch && it.clientEpoch == reviewClientEpoch && session.nativeFileReviewIsCurrent(it)
            }?.let { { reviewingFile = true } },
        )
    }
    if (reviewingFile) fileReviewScope?.let { review ->
        NativeFileReviewSheet(session = session, scope = review, onDismiss = { reviewingFile = false })
    }

    if (bot != null) callRequest?.let { choice ->
        if (!choice.allowed) {
            PrivacyDialog(
                fromComposer = true,
                canChangeSharing = {
                    scope.isActive && callRequest === choice && session.clientEpoch.value == steerEpoch &&
                        session.connection.value?.id == choice.connectionId &&
                        session.mobileSharing.choice.value?.connectionId == choice.connectionId
                },
                directDisclosure = recipient,
                close = { callRequest = null },
            )
        } else {
            CallScreen(bot, choice, steerEpoch, onDismiss = { callRequest = null })
        }
    }
}

private fun share(
    scope: kotlinx.coroutines.CoroutineScope,
    environment: CompanionEnvironment,
    threadId: String,
    format: ShareFormat,
) {
    scope.launch {
        val session = environment.session
        val exported = session.export(threadId, format.wire) ?: return@launch
        environment.shareTranscript(exported, format)?.let { session.actionError = it }
    }
}

private const val LOAD_EARLIER_KEY = "companion.loadEarlier"
private const val LIVE_BUBBLE_KEY = "companion.live"
private val CHAT_CONTENT_MAX_WIDTH = 840.dp

private fun androidx.compose.foundation.lazy.LazyListScope.itemsIndexedKeyed(
    messages: List<TranscriptRow>,
    draftEditors: DraftBlockEditors,
    content: @Composable (Int, TranscriptRow) -> Unit,
) {
    items(
        count = messages.size,
        key = { messages[it].id },
        itemContent = { index ->
            androidx.compose.runtime.CompositionLocalProvider(LocalDraftBlockEditors provides draftEditors) {
                content(index, messages[index])
            }
        },
    )
}

private val HEADER_BAR = 56.dp
private val HEADER_SCRIM_FADE = 24.dp
private val HEADER_CLEARANCE = 128.dp

@Composable
private fun ChatHeader(
    chat: Chat,
    desktopControls: Boolean,
    face: MausState,
    unreadElsewhere: Int?,
    onBack: () -> Unit,
    onWatchComputer: () -> Unit,
    onCall: () -> Unit,
    onOpenProfile: () -> Unit,
    onOpenThreads: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val surface = MaterialTheme.colorScheme.surface
    Box(modifier = modifier.fillMaxWidth()) {
        Spacer(
            modifier = Modifier
                .fillMaxWidth()
                .height(HEADER_BAR + HEADER_SCRIM_FADE)
                .drawWithCache {
                    val solid = HEADER_BAR.toPx() / size.height
                    val brush = Brush.verticalGradient(
                        0f to surface,
                        solid to surface,
                        1f to Color.Transparent,
                    )
                    onDrawBehind { drawRect(brush) }
                },
        )

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = CompanionSpacing.row, vertical = CompanionSpacing.tight),
            verticalAlignment = Alignment.Top,
        ) {
            BackPill(unreadElsewhere = unreadElsewhere, onBack = onBack)
            Spacer(Modifier.weight(1f))
            if (chat is Chat.BotChat && desktopControls) {
                ChromeButton(
                    painter = painterResource(R.drawable.ic_phone),
                    contentDescription = stringResource(R.string.ui_call, chat.name),
                    enabled = desktopControls,
                    onClick = onCall,
                )
                Spacer(Modifier.size(8.dp))
                ChromeButton(
                    painter = painterResource(R.drawable.ic_display),
                    contentDescription = stringResource(R.string.ui_watch_s_computer, chat.name),
                    enabled = desktopControls,
                    onClick = onWatchComputer,
                )
            } else {
                Spacer(Modifier.size(MIN_TOUCH_TARGET))
            }
        }

        Column(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .padding(top = 2.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            val settingsLabel = stringResource(R.string.ui_open_chat_settings, chat.name)
            ChatAvatar(
                chat = chat,
                size = 60.dp,
                state = face,
                modifier = if (chat is Chat.BotChat && (desktopControls || phoneBotLookOwner(chat.bot) != null)) {
                    Modifier
                        .clickable(role = Role.Button, onClick = onOpenProfile)
                        .semantics { contentDescription = settingsLabel }
                } else {
                    Modifier
                },
            )
            NamePill(chat, mobile = !desktopControls, onOpen = if (chat.supportsTasks) onOpenThreads else onOpenProfile)
        }
    }
}

@Composable
private fun BackPill(unreadElsewhere: Int?, onBack: () -> Unit) {
    Row(
        modifier = Modifier
            .chromeCapsule()
            .clip(CircleShape)
            .heightIn(min = MIN_TOUCH_TARGET)
            .clickable(role = Role.Button, onClick = onBack)
            .unreadState(unreadElsewhere != 0)
            .padding(
                start = 14.dp,
                end = if (unreadElsewhere != null && unreadElsewhere > 0) 10.dp else 14.dp,
            ),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = Icons.AutoMirrored.Filled.ArrowBack,
            contentDescription = stringResource(R.string.ui_back),
            modifier = Modifier.size(20.dp),
        )
        UnreadCount(unreadElsewhere)
    }
}

internal val Chat.rosterDetail: String
    get() = if (this is Chat.BotChat) "" else subtitle

internal fun Chat.namePillSubtitle(title: String, mobile: Boolean): String {
    if (!mobile || this !is Chat.BotChat || bot.chiefOfStaff != true || id != threadId) return title
    val task = bot.tasks?.firstOrNull { it.threadId == threadId } ?: return title
    if (task.titleMode == "manual") return title
    return if (title == name || bot.hasLegacyChiefTitle(task)) "" else title
}

@Composable
private fun NamePill(chat: Chat, mobile: Boolean, onOpen: () -> Unit) {
    val hasThreads = chat.supportsTasks
    Row(
        modifier = Modifier
            .chromeCapsule()
            .clip(CircleShape)
            .heightIn(min = MIN_TOUCH_TARGET)
            .clickable(
                role = Role.Button,
                onClickLabel = if (hasThreads) {
                    stringResource(R.string.ui_switch_thread)
                } else {
                    stringResource(R.string.ui_chat_options, chat.name)
                },
                onClick = onOpen,
            )
            .padding(start = 14.dp, end = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = chat.name,
            fontSize = CompanionType.content,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        val subtitle = chat.namePillSubtitle(if (hasThreads) chat.localizedThreadTitle() else chat.rosterDetail, mobile)
        if (subtitle.isNotEmpty()) {
            Text(
                text = subtitle,
                fontSize = CompanionType.detail,
                color = secondaryTint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
        }
        Icon(
            imageVector = if (hasThreads) Icons.Filled.ArrowDropDown else Icons.Filled.MoreVert,
            contentDescription = null,
            tint = secondaryTint,
            modifier = Modifier.size(16.dp),
        )
    }
}

@Composable
private fun BoxScope.PlusSheet(
    open: Boolean,
    actions: List<ChatAction>,
    onDismiss: () -> Unit,
    onAction: (ChatActionId) -> Unit,
) {
    AnimatedVisibility(
        visible = open,
        enter = fadeIn(tween(PLUS_MILLIS)),
        exit = fadeOut(tween(PLUS_MILLIS)),
        modifier = Modifier.matchParentSize(),
    ) {
        val closeLabel = stringResource(R.string.ui_close)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.scrim.copy(alpha = 0.35f))
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    role = Role.Button,
                    onClick = onDismiss,
                )
                .semantics { contentDescription = closeLabel },
        )
    }

    AnimatedVisibility(
        visible = open,
        enter = slideInVertically(tween(PLUS_MILLIS)) { it / 2 } + fadeIn(tween(PLUS_MILLIS)),
        exit = slideOutVertically(tween(PLUS_MILLIS)) { it / 2 } + fadeOut(tween(PLUS_MILLIS)),
        modifier = Modifier
            .align(Alignment.BottomStart)
            .padding(start = 12.dp, end = 44.dp, bottom = 70.dp),
    ) {
        Column(
            modifier = Modifier
                .chromeSheet()
                .clip(RoundedCornerShape(PLUS_SHEET_RADIUS))
                .verticalScroll(rememberScrollState())
                .padding(vertical = 10.dp),
        ) {
            actions.forEach { action ->
                val tint = if (action.destructive) {
                    MaterialTheme.colorScheme.error
                } else {
                    MaterialTheme.colorScheme.onSurface
                }
                val alpha = if (action.enabled) 1f else 0.45f
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 64.dp)
                        .clickable(
                            enabled = action.enabled,
                            role = Role.Button,
                            onClick = { onAction(action.id) },
                        )
                        .padding(horizontal = 18.dp),
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier
                            .size(44.dp)
                            .background(
                                MaterialTheme.colorScheme.onSurface.copy(alpha = 0.10f * alpha),
                                CircleShape,
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        ChatActionIcon(id = action.id, tint = tint.copy(alpha = alpha))
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = stringResource(action.title),
                            fontSize = CompanionType.content,
                            fontWeight = FontWeight.Medium,
                            color = tint.copy(alpha = alpha),
                        )
                        Text(
                            text = when {
                                action.id == ChatActionId.VOICE_NOTE -> stringResource(action.subtitle) + " · WAV · 01:00"
                                action.title == R.string.chat_choose_file -> stringResource(action.subtitle) + " · MP3 · M4A · WAV"
                                action.subject != null -> stringResource(action.subtitle, action.subject)
                                else -> stringResource(action.subtitle)
                            },
                            fontSize = CompanionType.detail,
                            color = secondaryTint.copy(alpha = alpha),
                        )
                    }
                }
            }
        }
    }
}

private const val PLUS_MILLIS = 280
private val PLUS_SHEET_RADIUS = 28.dp

private const val PLUS_TURN_DEGREES = 45f

@Composable
private fun ComposerStatusLine(text: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 4.dp)
            .semantics(mergeDescendants = true) { },
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
        Text(text = text, fontSize = CompanionType.detail, fontWeight = FontWeight.Medium, color = secondaryTint, maxLines = 1)
    }
}

@Composable
private fun ChatActionIcon(id: ChatActionId, tint: Color) {
    val modifier = Modifier.size(22.dp)
    when (id) {
        ChatActionId.DICTATE, ChatActionId.VOICE_NOTE ->
            Icon(painterResource(R.drawable.ic_mic), null, tint = tint, modifier = modifier)
        ChatActionId.CONNECT_APPS ->
            ConnectMark()
        ChatActionId.PHOTOS ->
            Icon(painterResource(R.drawable.ic_photo), null, tint = tint, modifier = modifier)
        ChatActionId.FILES, ChatActionId.PDF ->
            Icon(painterResource(R.drawable.ic_attach_file), null, tint = tint, modifier = modifier)
        ChatActionId.NEW_TASK ->
            Icon(Icons.Filled.Add, null, tint = tint, modifier = modifier)
        ChatActionId.TASKS ->
            Icon(Icons.AutoMirrored.Filled.List, null, tint = tint, modifier = modifier)
        ChatActionId.WATCH_COMPUTER ->
            Icon(painterResource(R.drawable.ic_display), null, tint = tint, modifier = modifier)
        ChatActionId.SETTINGS ->
            Icon(Icons.Filled.Settings, null, tint = tint, modifier = modifier)
        ChatActionId.SHARE_MARKDOWN, ChatActionId.SHARE_JSON ->
            Icon(Icons.Filled.Share, null, tint = tint, modifier = modifier)
        ChatActionId.INTERRUPT ->
            Icon(Icons.Filled.Close, null, tint = tint, modifier = modifier)
    }
}

@Composable
private fun ChatSharingNotice(recipient: String?, paired: Boolean, enabled: Boolean, onNotNow: () -> Unit, onAllow: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().heightIn(max = 188.dp).verticalScroll(rememberScrollState())
            .padding(horizontal = 6.dp),
    ) {
        Text(when {
            paired && recipient != null -> recipient + "\n" + stringResource(R.string.startupbot_paired_disclosure)
            paired -> stringResource(R.string.startupbot_paired_examples)
            recipient == null -> stringResource(R.string.startupbot_chat_disclosure)
            else -> stringResource(R.string.startupbot_chat_recipient, recipient)
        }, style = MaterialTheme.typography.bodySmall)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            TextButton(onClick = onNotNow, modifier = Modifier.weight(1f, fill = false)) {
                Text(stringResource(R.string.ui_not_now))
            }
            TextButton(onClick = onAllow, enabled = enabled, modifier = Modifier.weight(2f, fill = false)) {
                Text(stringResource(R.string.startupbot_allow_and_send))
            }
        }
    }
}

@Composable
private fun Composer(
    modifier: Modifier = Modifier,
    name: String,
    homePrompt: Boolean,
    homeTools: Boolean,
    draft: String,
    council: RoomCouncilMode?,
    councilRoom: com.openmausbot.companion.core.Room?,
    onCouncilChange: (RoomCouncilMode) -> Unit,
    accessory: ComposerAccessory,
    commands: List<SlashCommand>,
    plusOpen: Boolean,
    dictationListening: Boolean,
    dictationLocked: Boolean,
    dictationError: String?,
    onTogglePlus: () -> Unit,
    onDraftChange: (String) -> Unit,
    onToggleDictation: () -> Unit,
    needsSharing: Boolean,
    sharingNotice: @Composable () -> Unit,
    onSend: () -> Unit,
    onToggleHud: () -> Unit,
    onCloseHud: () -> Unit,
    onSelectCommand: (SlashCommand) -> Unit,
    chips: List<PredictiveChip>,
    onSelectChip: (PredictiveChip) -> Unit,
    attachments: List<PendingMessageAttachment>,
    sending: Boolean,
    preparing: Boolean,
    busy: Boolean,
    mobileBusy: Boolean,
    engineCanSteer: Boolean,
    queuedSends: List<QueuedSend>,
    steering: Boolean,
    onSteer: ((String) -> Unit)?,
    onCancelQueued: (QueuedSend) -> Unit,
    onEditQueued: (QueuedSend) -> Unit,
    openingFileName: String?,
    attachmentError: String?,
    onRemoveAttachment: (PendingMessageAttachment) -> Unit,
    onDismissError: () -> Unit,
) {
    val pendingCommand = accessory == ComposerAccessory.HUD && draft == "/"
    val canSend = !pendingCommand && !mobileBusy && AttachmentImportRules.canSend(draft, attachments.size, preparing, sending) &&
        (council == null || council == RoomCouncilMode.OFF || (draft.isNotBlank() && attachments.isEmpty()))
    val inFlight = preparing || sending
    val turn = animateFloatAsState(
        targetValue = if (plusOpen) PLUS_TURN_DEGREES else 0f,
        animationSpec = tween(PLUS_MILLIS),
        label = "plus",
    )
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (council != null && councilRoom != null) {
            KenCouncilControls(councilRoom, council, !inFlight && (council != RoomCouncilMode.OFF || attachments.isEmpty()), onCouncilChange)
        }
        if (dictationError != null) {
            Text(
                text = dictationErrorText(dictationError),
                fontSize = CompanionType.detail,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }
        if (inFlight) {
            ComposerStatusLine(if (preparing) stringResource(R.string.ui_preparing_attachments) else stringResource(R.string.ui_sending))
        }
        if (openingFileName != null) {
            ComposerStatusLine(stringResource(R.string.ui_opening, openingFileName))
        }
        if (attachmentError != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(Color(0xFFFF9800).copy(alpha = 0.12f), RoundedCornerShape(12.dp))
                    .padding(horizontal = 12.dp, vertical = 9.dp)
                    .semantics(mergeDescendants = true) { },
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    imageVector = Icons.Filled.Warning,
                    contentDescription = null,
                    tint = Color(0xFFFF9800),
                    modifier = Modifier.size(18.dp),
                )
                Text(text = attachmentError, fontSize = CompanionType.detail, modifier = Modifier.weight(1f))
                Text(
                    text = stringResource(R.string.ui_dismiss),
                    fontSize = CompanionType.detail,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable(role = Role.Button, onClick = onDismissError)
                        .padding(horizontal = 6.dp, vertical = 4.dp),
                )
            }
        }
        queuedSends.forEachIndexed { index, queued ->
            QueuedSendRow(
                send = queued,
                queueSize = queuedSends.size,
                onSteer = if (index == 0 && onSteer != null) ({ onSteer(queued.queueId) }) else null,
                steering = steering,
                onEdit = { onEditQueued(queued) },
                onCancel = { onCancelQueued(queued) },
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (attachments.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                attachments.forEach { attachment ->
                    PendingAttachmentChip(
                        attachment = attachment,
                        enabled = !inFlight,
                        onRemove = { onRemoveAttachment(attachment) },
                    )
                }
            }
        }
        when (accessory) {
            ComposerAccessory.HUD -> CommandSkillHud(
                commands = commands,
                draft = draft,
                onSelect = onSelectCommand,
                onClose = onCloseHud,
                disabled = { mobileBusy && it.effect is SlashEffect.Send },
            )

            ComposerAccessory.CHIPS -> PredictiveChipsRow(chips = chips, onSelect = onSelectChip)

            ComposerAccessory.NONE -> Unit
        }
        if (!pendingCommand) sharingNotice()
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.Bottom,
        ) {
            TouchTarget(
                onClick = onTogglePlus,
                contentDescription = if (plusOpen) stringResource(R.string.ui_close) else stringResource(R.string.ui_more),
            ) {
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .chromeCapsule()
                        .then(
                            if (plusOpen) {
                                Modifier.background(MaterialTheme.colorScheme.onSurface, CircleShape)
                            } else {
                                Modifier
                            },
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    if (homeTools && !plusOpen) Icon(
                        painter = painterResource(R.drawable.ic_attach_file),
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.size(22.dp),
                    ) else Icon(
                        imageVector = Icons.Filled.Add,
                        contentDescription = null,
                        tint = if (plusOpen) {
                            MaterialTheme.colorScheme.surface
                        } else {
                            MaterialTheme.colorScheme.onSurface
                        },
                        modifier = Modifier
                            .size(22.dp)
                            .graphicsLayer { rotationZ = turn.value },
                    )
                }
            }

            Row(
                modifier = Modifier
                    .weight(1f)
                    .chromeSheet(cornerRadius = MIN_TOUCH_TARGET / 2)
                    .heightIn(min = MIN_TOUCH_TARGET),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.Bottom,
            ) {
                val hudState = stringResource(if (accessory == ComposerAccessory.HUD) R.string.ui_expanded else R.string.ui_collapsed)
                if (commands.isNotEmpty()) TouchTarget(
                    onClick = onToggleHud,
                    contentDescription = stringResource(R.string.ui_slash_commands_205),
                    modifier = Modifier.semantics {
                        stateDescription = hudState
                    },
                ) {
                    Text(
                        text = "/",
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace,
                        color = if (accessory == ComposerAccessory.HUD) {
                            MaterialTheme.colorScheme.onSurface
                        } else {
                            secondaryTint
                        },
                    )
                }

                Box(
                    modifier = Modifier
                        .weight(1f)
                        .padding(vertical = CompanionSpacing.row),
                ) {
                    if (draft.isEmpty()) {
                        Text(
                            text = if (homePrompt && !busy && !mobileBusy && !sending && !dictationListening)
                                stringResource(R.string.hub_home_ask) else ComposerPromise.placeholder(
                                name = name,
                                busy = busy,
                                mobileBusy = mobileBusy,
                                mobileBusyLabel = stringResource(R.string.mobile_wait_for_turn),
                                engineCanSteer = engineCanSteer,
                                sending = sending,
                                listening = dictationListening,
                            ),
                            fontSize = CompanionType.content,
                            color = secondaryTint,
                        )
                    }
                    BasicTextField(
                        value = draft,
                        onValueChange = onDraftChange,
                        readOnly = dictationLocked,
                        maxLines = 5,
                        textStyle = LocalTextStyle.current.copy(
                            fontSize = CompanionType.content,
                            color = MaterialTheme.colorScheme.onSurface,
                        ),
                        cursorBrush = SolidColor(MaterialTheme.colorScheme.onSurface),
                        modifier = Modifier
                            .fillMaxWidth()
                            .onPreviewKeyEvent { event ->
                                val sends = ComposerReturn.sends(
                                    isReturnKey = event.key == Key.Enter || event.key == Key.NumPadEnter,
                                    keyDown = event.type == KeyEventType.KeyDown,
                                    shift = event.isShiftPressed,
                                    fromSoftwareKeyboard =
                                        event.nativeKeyEvent.deviceId == KeyCharacterMap.VIRTUAL_KEYBOARD,
                                )
                                if (sends) onSend()
                                sends
                            },
                    )
                }

                TouchTarget(
                    onClick = onToggleDictation,
                    enabled = !preparing,
                    contentDescription = if (dictationLocked) {
                        stringResource(R.string.ui_stop_dictation)
                    } else {
                        stringResource(R.string.ui_start_dictation)
                    },
                ) {
                    Box(
                        modifier = Modifier
                            .alpha(if (preparing) 0.45f else 1f)
                            .size(32.dp)
                            .background(
                                if (dictationListening) {
                                    Color.Red.copy(alpha = 0.2f)
                                } else {
                                    secondaryTint.copy(alpha = 0.12f)
                                },
                                CircleShape,
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (dictationLocked && !dictationListening) {
                            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                        } else Icon(
                            painter = painterResource(R.drawable.ic_mic),
                            contentDescription = null,
                            tint = if (dictationListening) Color.Red else MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                }

                TouchTarget(onClick = onSend, enabled = canSend) {
                    Box(
                        modifier = Modifier
                            .size(32.dp)
                            .background(
                                if (canSend) BubbleColor.mine else secondaryTint.copy(alpha = 0.18f),
                                CircleShape,
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.Send,
                            contentDescription = stringResource(if (needsSharing && !mobileBusy) R.string.startupbot_privacy_title else R.string.ui_send),
                            tint = if (canSend) BubbleColor.mineText else secondaryTint,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                }
            }
        }
    }
}
