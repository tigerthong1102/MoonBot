// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import CompanionCore
import PhotosUI
import UniformTypeIdentifiers
import ImageIO
import UIKit
import AVFoundation

struct ChatView: View {
    @AppStorage("reading.width") private var readingWidth = ReadingWidth.standard
    let chat: Chat
    let homeLaunch: HomeChatLaunch?
    @State private var selectedThreadId: String
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    @State private var draft = ""
    struct DraftRequest: Equatable {
        let store: LocalChatDrafts?
        let revision: UUID
        let thread: String
        let active: Bool
        let retry: Int
        var key: TemporaryChatText.Key { .init(store: store, revision: revision, thread: thread) }

        func microphone(current: DraftRequest, verified: DraftRequest?, phase: ScenePhase,
                        unavailable: Bool, editable: Bool) -> SpeechDictation.Readiness {
            guard active, key == current.key, retry == current.retry, editable, phase != .background else { return .cancelled }
            guard phase == .active, current.active else { return .waiting }
            guard store != nil else { return .ready }
            if unavailable { return .cancelled }
            return verified == self ? .ready : .waiting
        }
    }
    private var draftRequest: DraftRequest {
        DraftRequest(store: session.localDrafts.flatMap { $0.enabled ? $0 : nil },
                     revision: session.clientRevision, thread: threadId, active: scenePhase == .active, retry: draftRetry)
    }
    @State private var temporaryText = TemporaryChatText()
    @State private var draftRetry = 0
    @State private var verifiedDraft: DraftRequest?
    @State private var permissionRequest: SendApproval?
    @State private var personalApproval: SendApproval?
    @State private var batchReview: AccountBatchReview?
    @State private var batchTask: Task<Void, Never>?
    @State private var createdAgentCount: Int?
    @State private var deferredSharing = false
    @State private var draftScope: CompanionClient.DraftScope?
    @State private var draftUnavailable = false
    @State private var oversizedPaste = false
    @State private var excludedDraft: String?

    private func restoreDraft(_ request: DraftRequest) async {
        guard request == draftRequest else { return }
        verifiedDraft = nil
        guard let store = request.store, request.active, !temporaryText.blocked.contains(request.key) else { return }
        do {
            let scope = try await session.verifiedDraftScope(thread: request.thread, revision: request.revision)
            guard !Task.isCancelled, draftRequest == request, !temporaryText.blocked.contains(request.key) else { return }
            temporaryText.revalidate(request.key, scope: scope)
            if let previous = draftScope, previous != scope {
                refuseDraft(request, scope: previous)
                return
            }
            guard !temporaryText.blocked.contains(request.key) else { return }
            let saved = try store.restore(request.thread, scope: scope)
            draftScope = scope
            verifiedDraft = request
            draftUnavailable = false
            if draft.isEmpty, let saved {
                excludedDraft = saved
                draft = saved
            }
        } catch {
            guard !Task.isCancelled, draftRequest == request else { return }
            verifiedDraft = nil
            draftUnavailable = true
            cancelDictation()
            discardVoice()
        }
    }

    private func refuseDraft(_ request: DraftRequest, scope: CompanionClient.DraftScope) {
        guard request.store == draftRequest.store, request.revision == session.clientRevision else { return }
        if request.thread == threadId {
            guard draftScope == scope else { return }
            textImport = nil
            verifiedDraft = nil
            temporaryText.reject(request.key, text: draft)
            draftScope = nil
            excludedDraft = nil
            dictation.stop()
            draft = ""
            attachments = []
            council = .off
            draftRetry += 1
        } else {
            guard let snapshot = threadDrafts[request.thread], snapshot.scope == scope else { return }
            temporaryText.reject(request.key, text: snapshot.text)
            threadDrafts[request.thread] = nil
        }
        try? request.store?.clear(request.thread, scope: scope)
    }

    @discardableResult
    private func replaceComposerText(_ text: String) -> Bool {
        guard draftRequest.store == nil || LocalChatDrafts.accepts(text) else {
            oversizedPaste = true
            return false
        }
        draft = text
        persistDraft(text)
        return true
    }

    private func persistDraft(_ text: String) {
        let request = draftRequest
        guard verifiedDraft == request, let store = request.store, let draftScope else { return }
        guard excludedDraft?.utf8.elementsEqual(text.utf8) != true else { return }
        excludedDraft = nil
        do {
            try store.save(text, thread: request.thread, scope: draftScope)
            excludedDraft = text
            draftUnavailable = false
        } catch { draftUnavailable = true }
    }

    @State private var council = RoomCouncilMode.off
    @State private var showingTasks = false
    @State private var showingComputer = false
    @State private var showingPlus = false
    @State private var showingConnectedApps = false
    @State private var showingProfile = false
    @State private var showCommandHUD = false
    @State private var typedCommandQuery: String?
    @State private var shareFile: ShareFile?
    @State private var showingPhotoPicker = false
    struct TextImportTarget: Identifiable {
        let id = UUID()
        let connectionID: String
        let revision: UUID
        let threadID: String

        func matches(presentation: UUID?, connection: String?, revision: UUID, thread: String) -> Bool {
            id == presentation && connectionID == connection && self.revision == revision && threadID == thread
        }
    }

    @State private var textImport: TextImportTarget?
    @State private var selecting: SelectableText?
    @State private var showingFileImporter = false
    @State private var selectedPhotos: [PhotosPickerItem] = []
    @State private var attachments: [PendingMessageAttachment] = []
    struct ComposerSnapshot {
        var text = ""
        var scope: CompanionClient.DraftScope?
        var excluded: String?
        var council = RoomCouncilMode.off
        var attachments: [PendingMessageAttachment] = []
        var error: String?

        @MainActor mutating func acknowledge(_ submitted: String) {
            ChatView.acknowledge(submitted, text: &text, council: &council)
        }
    }
    @State private var threadDrafts: [String: ComposerSnapshot] = [:]
    @State private var preparingAttachments = false
    @State private var sendingMessage = false
    @State private var attachmentError: String?
    @State private var openingFileName: String?
    @State private var fileOpenError: String?
    @State private var filePreview: FilePreviewItem?
    @State private var fileDownloadTask: Task<Void, Never>?
    @State private var fileDownloadRequestID: UUID?
    @State private var threadOpenTask: Task<Void, Never>?
    @State private var acceptsNextHardwareLineBreak = false

    @State private var steering = false
    @FocusState private var composerFocused: Bool
    @StateObject private var dictation = SpeechDictation()
    @State private var voiceMessage: VoiceMessage?
    @State private var dictationRequest: DraftRequest?
    @State private var dictationPhase = ScenePhase.inactive

    private var dictating: Bool { dictation.isStarting || dictation.isListening }

    private func cancelDictation() {
        dictationRequest = nil
        dictation.stop()
    }

    private func toggleDictation() {
        composerFocused = false
        if dictating { dictation.finish(); return }
        let request = draftRequest
        let original = draft
        guard request.active, !current.shopReadOnly, request.store == nil || verifiedDraft == request else { return }
        dictationRequest = request
        dictation.toggle(capturing: original) {
            guard dictationRequest == request, draft == original else { return .cancelled }
            return request.microphone(
                current: draftRequest, verified: verifiedDraft, phase: dictationPhase,
                unavailable: draftUnavailable || temporaryText.blocked.contains(request.key),
                editable: !current.shopReadOnly && !sendingMessage && !preparingAttachments && !selectedThreadWasRemoved
            )
        }
    }
    @State private var islandExpanded = false
    @State private var islandVisible = false
    @State private var facePhase: CGFloat = 0

    @AppStorage(PrefKey.islandIntro) private var islandIntro = IslandIntro.defaultValue.rawValue
    @AppStorage(PrefKey.islandSeen) private var islandSeen = ""
    @AppStorage(PrefKey.activityDetail) private var activityDetail = ActivityDetail.full.rawValue
    @AppStorage(PrefKey.quickReplies) private var quickReplies = ""

    init(chat: Chat, homeLaunch: HomeChatLaunch? = nil) {
        self.chat = chat
        self.homeLaunch = homeLaunch
        _selectedThreadId = State(initialValue: chat.threadId)
    }

    private func finishHomeLaunch(_ request: DraftRequest) {
        guard let launch = homeLaunch, !Task.isCancelled, request == draftRequest,
              request.active, session.status == .live, session.matches(launch),
              threadId == launch.context.threadID, !selectedThreadWasRemoved,
              request.store == nil || (verifiedDraft == request && draftScope != nil && !draftUnavailable),
              let incoming = launch.payload.take() else { return }
        if let fileSource = launch.fileSource, !session.isMobileAccount {
            guard canAddAttachment else { return }
            switch fileSource {
            case .files: showingFileImporter = true
            case .photos: showingPhotoPicker = true
            }
            if incoming.isEmpty { return }
        }
        let merged = HomeChatLaunch.combinedDraft(existing: draft, incoming: incoming)
        guard replaceComposerText(merged.text) else { return }
        launch.payload.stage(merged.text)
        if merged.send, !launch.reviewOnly, !launch.openAttachments, !draftUnavailable, canSend { submit() }
    }

    static let liveBubbleId = "companion.live"

    private var current: Chat {
        if let view = chat.projected(in: session.state, forThread: selectedThreadId) { return view }
        switch chat {
        case var .bot(bot):
            bot.threadId = selectedThreadId
            bot.busy = false
            return .bot(bot)
        case var .room(room):
            room.threadId = selectedThreadId
            room.busyBotId = nil
            room.messages = nil
            return .room(room)
        }
    }

    private var threadId: String { current.threadId }

    private var selectedThreadWasRemoved: Bool {
        chat.projected(in: session.state, forThread: selectedThreadId) == nil
    }

    private var islandIntroID: String {
        switch current {
        case let .bot(bot): "bot.\(bot.id)"
        case let .room(room): "room.\(room.id)"
        }
    }

    private var messages: [Message] {
        session.state.visibleTranscript(forThread: threadId)
    }

    @State private var revealedHit: String?
    private var rows: [TranscriptRow] {
        transcriptRows(messages, detail: ActivityDetail(rawValue: activityDetail) ?? .full,
                       revealing: session.focusedMessageId ?? revealedHit)
    }

    private var storedChips: [ActionChipItem] {
        QuickReply.composerReplies(quickReplies, standalone: session.isMobileAccount).map {
            ActionChipItem(id: $0.id, title: $0.title, icon: $0.icon, prompt: $0.prompt,
                           localizeTitle: QuickReply.defaults.contains($0))
        }
    }

    private var canShowReceipt: Bool {
        session.status == .live && !selectedThreadWasRemoved &&
        !showingPlus && !showingProfile && !showingTasks && !showingConnectedApps && !showingComputer &&
        !showingPhotoPicker && !showingFileImporter && !oversizedPaste && !showCommandHUD &&
        selecting == nil && session.actionError == nil && textImport == nil && shareFile == nil &&
        voiceMessage == nil && filePreview == nil && permissionRequest == nil && personalApproval == nil
    }

    struct PairedReceipt: Hashable {
        let revision: UUID
        let streamEpoch: UInt64
        let conversationID: String
        let throughID: String

        init?(_ chat: Chat, state: CompanionState, revision: UUID, streamEpoch: UInt64?, mobile: Bool, phase: ScenePhase) {
            guard !mobile, phase == .active, let streamEpoch, chat.unread,
                  let tail = state.unreadPairedTail(for: chat) else { return nil }
            self.revision = revision
            self.streamEpoch = streamEpoch
            conversationID = chat.conversationID
            throughID = tail
        }
    }

    private var pairedReceipt: PairedReceipt? {
        guard canShowReceipt, !session.pairingRequested, batchReview == nil else { return nil }
        if let focus = session.focusedMessageId, messages.contains(where: { $0.id == focus }) { return nil }
        return PairedReceipt(current, state: session.state, revision: session.clientRevision,
                                streamEpoch: session.hasActivePairedReadSession ? session.pairedReadStreamEpoch : nil,
                                mobile: session.isMobileAccount, phase: scenePhase)
    }

    private var unreadReplyID: String? {
        guard scenePhase == .active, current.unread, canShowReceipt else { return nil }
        guard session.isMobileAccount, case let .bot(bot) = current else { return nil }
        return bot.tasks?.first { $0.threadId == bot.threadId }?.unreadThroughId
    }

    private var unreadElsewhere: MessageNotice {
        session.state.messageNotices(excluding: current.threadId)
    }

    @ViewBuilder
    private var chatContent: some View {
        let transcript = rows
        let throughID = unreadReplyID
        let paired = pairedReceipt
        VStack(spacing: 0) {
            conversationHeader.id(threadId)
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 6) {
                        if session.state.hasMore[threadId] == true {
                            Button("Load earlier messages") {
                                let anchor = transcript.first?.id
                                Task {
                                    await session.loadOlder(threadId: threadId)
                                    if let anchor { proxy.scrollTo(anchor, anchor: .top) }
                                }
                            }
                            .font(CompanionType.detail)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                        }

                        ForEach(Array(transcript.enumerated()), id: \.element.id) { index, row in
                            VStack(alignment: .leading, spacing: 6) {
                                if startsANewStretch(at: index, in: transcript) {
                                    Text(RelativeStamp.separator(row.head.date))
                                        .font(CompanionType.detail.weight(.medium))
                                        .foregroundStyle(CompanionType.detailColor)
                                        .frame(maxWidth: .infinity)
                                        .padding(.top, 10)
                                        .padding(.bottom, 4)
                                }
                                switch row {
                                case let .message(message):
                                    MessageRow(
                                        chat: current,
                                        message: message,
                                        selectText: { selecting = SelectableText(text: $0) },
                                        endsRun: endsRun(at: index, in: transcript),
                                        openLink: openLink,
                                        openThread: openThread,
                                        useDraftText: (dictation.isListening || dictation.isStarting) ? nil : { text in
                                            guard !dictation.isListening, !dictation.isStarting else { return }
                                            replaceComposerText(draft.isEmpty ? text : draft + "\n\n" + text)
                                            composerFocused = true
                                        }
                                    )
                                    .background {
                                        if session.isMobileAccount, throughID == message.id, message.canAcknowledgeReply {
                                            VisibleReplyReceipt(id: message.id, chat: current)
                                                .id(message.id)
                                        }
                                    }
                                case let .activityRun(items):
                                    ActivityRunChip(items: items, openThread: openThread)
                                }
                            }
                            .background {
                                if index == transcript.count - 1 {
                                    if let paired {
                                        VisibleReplyReceipt(id: paired.throughID, chat: current, paired: paired)
                                            .id(paired)
                                    }
                                }
                            }
                            .id(row.id)
                        }

                        if current.busy, let live = session.state.streaming[threadId], !live.isEmpty {
                            StreamingBubble(text: live, reasoning: nil, color: current.color)
                                .id(Self.liveBubbleId)
                        } else if current.busy, let thinking = session.state.reasoning[threadId], !thinking.isEmpty {
                            StreamingBubble(text: nil, reasoning: thinking, color: current.color)
                                .id(Self.liveBubbleId)
                        } else if current.busy {
                            TypingIndicatorView(tintColor: MausPalette.color(current.color))
                                .id(Self.liveBubbleId)
                                .accessibilityLabel("\(current.name) is working")
                        }

                    }
                    .padding(.horizontal, readingWidth.inset)
                    .padding(.vertical, CompanionSpacing.row)
                    .frame(maxWidth: readingWidth.maximum, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                .background { ChatPaperView().opacity(0.26) }
                .defaultScrollAnchor(.bottom)
                .simultaneousGesture(TapGesture().onEnded {
                    if composerFocused { composerFocused = false }
                })
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: transcript.last?.id) { _, _ in
                    guard let last = transcript.last else { return }
                    withAnimation { proxy.scrollTo(last.id, anchor: .bottom) }
                }
                .onChange(of: session.state.streaming[threadId]?.utf8.count ?? 0) { _, length in
                    guard length > 0 else { return }
                    proxy.scrollTo(Self.liveBubbleId, anchor: .bottom)
                }
                .onChange(of: session.focusedMessageId) { _, messageId in
                    guard let messageId,
                          messages.contains(where: { $0.id == messageId })
                    else { return }
                    revealedHit = messageId
                    proxy.scrollTo(messageId, anchor: .center)
                    session.consumeFocus(messageId)
                }
                .task {
                    guard let messageId = session.focusedMessageId,
                          messages.contains(where: { $0.id == messageId })
                    else { return }
                    revealedHit = messageId
                    proxy.scrollTo(messageId, anchor: .center)
                    session.consumeFocus(messageId)
                }
            }
            .id(threadId)
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            if let copies = temporaryText.copies[draftRequest.key], draftRequest.active {
                Text("This chat changed or could not be verified. The text below is only on this screen. Check the chat again and copy what you need.", tableName: "StartupBotMobile").font(CompanionType.detail)
                ScrollView {
                    ForEach(copies.indices, id: \.self) { i in Text(verbatim: copies[i]).textSelection(.enabled) }
                }.frame(maxHeight: 100)
                Button { temporaryText.dismissCopies(draftRequest.key) } label: {
                    Text("Discard copies", tableName: "StartupBotMobile")
                }
            }
            if current.shopReadOnly {
                Label("Messages", systemImage: "lock.fill").foregroundStyle(.secondary).padding(.vertical, 12)
                if !draft.isEmpty { Text(verbatim: draft).textSelection(.enabled).lineLimit(4) }
            } else if draftRequest.store != nil && verifiedDraft != draftRequest {
                if draftRequest.active {
                    if dictating {
                        Button("Stop dictation", action: cancelDictation)
                            .frame(minHeight: CompanionSpacing.tapTarget)
                    }
                    temporaryComposer
                    if draftUnavailable || temporaryText.blocked.contains(draftRequest.key) {
                        draftWarning
                        Button {
                            temporaryText.retry(draftRequest.key)
                            draftRetry += 1
                        } label: {
                            Text("Retry draft check", tableName: "StartupBotMobile")
                        }
                    } else {
                        ProgressView()
                    }
                }
            } else {
                if !temporaryText.text(for: draftRequest.key).isEmpty { temporaryComposer }
                composer
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        .overlay(alignment: .bottom) { plusSheet }
        .overlay(alignment: .top) {
            HStack {
                backButton.padding(.leading, 16).padding(.top, 4)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: CompanionLayout.headerWidth)
            .frame(maxWidth: .infinity)
            .allowsHitTesting(!showingPlus)
            .accessibilityHidden(showingPlus)
        }
        .toolbar(.hidden, for: .navigationBar)
        .navigationBarBackButtonHidden(true)
        .navigationDestination(isPresented: $showingConnectedApps) { ConnectedAppsView() }
        .navigationDestination(isPresented: $showingComputer) {
            if case let .bot(bot) = current { ComputerView(bot: bot) }
        }
    }

    private var threadContent: some View {
        chatContent
        .onChange(of: draftRequest.key) { _, key in
            if dictationRequest?.key != key { cancelDictation() }
            discardVoice()
            temporaryText.retainSession(of: key)
        }
        .onChange(of: current.shopReadOnly) { _, readOnly in
            if readOnly { cancelDictation() }
        }
        .task(id: draftRequest) { [request = draftRequest] in
            await restoreDraft(request)
            finishHomeLaunch(request)
        }
        .onChange(of: draft) { _, text in
            if !text.isEmpty { createdAgentCount = nil }
            persistDraft(text)
        }
        .task(id: threadId) {
            if selectedThreadWasRemoved { dismiss(); return }
            let openedChat = current
            if let connection = session.connection { ThreadShortcuts(connection).visited(openedChat) }
            await session.loadThreadIfNeeded(openedChat.threadId)
#if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-open-plus") { showingPlus = true }
            if ProcessInfo.processInfo.arguments.contains("-open-profile") { showingProfile = true }
#endif
        }
        .onChange(of: selectedThreadWasRemoved) { _, removed in
            if removed { dismiss() }
        }
        .onChange(of: session.state.hasLoadedPage(forThread: threadId)) { _, loaded in
            let requestedThread = threadId
            if !loaded { Task { await session.loadThreadIfNeeded(requestedThread) } }
        }
        .onChange(of: threadId) { previous, next in
            resetBatchReview()
            revealedHit = nil
            permissionRequest = nil
            selecting = nil
            textImport = nil
            dictation.stop()
            threadDrafts[previous] = ComposerSnapshot(text: draft, scope: draftScope, excluded: excludedDraft, council: council, attachments: attachments, error: attachmentError)
            let restored = threadDrafts.removeValue(forKey: next) ?? ComposerSnapshot()
            verifiedDraft = nil
            draftScope = restored.scope
            excludedDraft = restored.excluded
            draft = restored.text
            council = restored.council
            attachments = restored.attachments
            attachmentError = restored.error
            selectedPhotos = []
            acceptsNextHardwareLineBreak = false
            typedCommandQuery = nil
            showCommandHUD = false
            showingPlus = false
            resetFilePreview()
            cancelThreadOpen()
        }
        .onChange(of: session.clientRevision) { _, _ in
            resetBatchReview()
            deferredSharing = false
            permissionRequest = nil
            selecting = nil
            textImport = nil
            cancelThreadOpen()
        }
        .onDisappear {
            discardVoice()
            resetBatchReview()
            permissionRequest = nil
            textImport = nil
            dictation.stop()
            resetFilePreview()
            cancelThreadOpen()
        }
    }

    private var conversation: some View {
        threadContent
        .sheet(item: $voiceMessage, content: voiceSheet)
        .onChange(of: voiceMessage == nil ? nil : voiceOwner) { _, owner in
            if let voiceMessage, voiceMessage.owner != owner { discardVoice() }
        }
        .onChange(of: scenePhase, initial: true) { _, phase in
            dictationPhase = phase
            if phase == .background || (phase == .inactive && voiceMessage?.requestingPermission == false) { discardVoice() }
            if phase != .active {
                batchReview = nil
                verifiedDraft = nil
            }
            if phase == .background || (phase != .active && dictation.isListening) { cancelDictation() }
            if phase == .background { permissionRequest = nil; personalApproval = nil; textImport = nil }
        }
        .onChange(of: showingComputer) { _, shown in
            if shown { dictation.stop() }
        }
        .onChange(of: showingTasks) { _, shown in
            if shown { dictation.stop() }
        }
        .onChange(of: showingProfile) { _, shown in
            if shown { dictation.stop() }
        }
        .onChange(of: showingPlus) { _, shown in
            if shown { dictation.stop() }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey]
            let value = (raw as? NSNumber)?.uintValue ?? (raw as? UInt)
            if value == AVAudioSession.InterruptionType.began.rawValue {
                discardVoice()
                dictation.stop()
            }
        }
        .onReceive(dictation.$transcript.dropFirst()) { spoken in
            guard !spoken.isEmpty, !current.shopReadOnly, let request = dictationRequest,
                  request == draftRequest, request.active,
                  request.store == nil || request == verifiedDraft else { return }
            replaceComposerText(Dictation.draft(base: dictation.base, transcript: spoken))
        }
        .onChange(of: dictation.isListening) { _, listening in
            if listening { composerFocused = false }
        }
    }

    var body: some View {
        conversation
        .onChange(of: session.liveChatRevision) { _, _ in
            permissionRequest = nil
            personalApproval = nil
        }
        .alert(Text(verbatim: "Use your OpenAI key?"), isPresented: Binding(
            get: { personalApproval != nil }, set: { if !$0 { personalApproval = nil } }
        ), presenting: personalApproval) { pending in
            Button("Cancel", role: .cancel) { personalApproval = nil }
            Button(String("Send with OpenAI")) {
                guard pending.context == sendContext, pending.context.request.active, scenePhase == .active,
                      pending.context.liveRevision != nil,
                      current.personalOpenAI, session.isMobileAccount, session.allowsAI else { return }
                personalApproval = nil
                submit(pending.explicitText, commandQuery: pending.commandQuery, personalApproved: true)
            }
        } message: { _ in
            Text(verbatim: PersonalQuote.notice)
        }
        .sheet(item: $batchReview) { review in
            AccountBatchConfirmation(review: review, confirm: { createAgents(review) }, cancel: { batchReview = nil })
                .onChange(of: session.accountWorkspaceScope) { _, scope in
                    if review.workspace != scope { batchReview = nil }
                }
        }
        .sheet(isPresented: $showingTasks) {
            if current.supportsTasks {
                TaskManagerView(chat: current) { selectedThreadId = $0 }
            }
        }
        .sheet(isPresented: $showingProfile) {
            if case let .bot(bot) = current { AgentProfileView(bot: bot) }
        }
        .sheet(item: $selecting) { SelectableTextSheet(text: $0.text) }
        .sheet(item: $textImport) { target in
            MobileTextImportSheet { text in
                guard scenePhase == .active, session.isMobileAccount,
                      target.matches(presentation: textImport?.id, connection: session.connection?.id, revision: session.clientRevision, thread: threadId),
                      !sendingMessage, !dictation.isListening, !dictation.isStarting else { return }
                replaceComposerText(try MobileTextDraft.appending(text, to: draft))
                textImport = nil
            }
        }
        .alert(Text("Size limit", tableName: "BotMemoryUsage"), isPresented: $oversizedPaste) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("Shorten your question or remove an attachment.")
        }
        .sheet(item: $shareFile) { file in
            ActivityShareSheet(file: file)
        }
        .photosPicker(
            isPresented: $showingPhotoPicker,
            selection: $selectedPhotos,
            maxSelectionCount: max(1, AttachmentPolicy.maximumItems - attachments.count),
            matching: .images,
            preferredItemEncoding: .current
        )
        .onChange(of: selectedPhotos) { _, items in
            guard !items.isEmpty else { return }
            Task { await importPhotos(items) }
        }
        .fileImporter(
            isPresented: $showingFileImporter,
            allowedContentTypes: [.content],
            allowsMultipleSelection: true,
            onCompletion: importFiles
        )
        .fullScreenCover(item: $filePreview) { preview in
            FilePreviewView(item: preview) {
                filePreview = nil
            }
        }
    }

    private var backButton: some View {
        Button { dismiss() } label: {
            HStack(spacing: 4) {
                Image(systemName: "chevron.left")
                    .font(CompanionType.title)
                UnreadMessageCount(notice: unreadElsewhere)
            }
            .foregroundStyle(Color.primary)
            .padding(.leading, 12)
            .padding(.trailing, unreadElsewhere.count != nil ? 8 : 12)
            .frame(minWidth: 44, minHeight: 44)
            .background(.ultraThinMaterial, in: Capsule())
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Back")
        .accessibilityIdentifier("chat-back")
    }

    static func displayedThreadTitle(_ chat: Chat, mobile: Bool) -> String {
        guard case let .bot(bot) = chat else { return chat.threadTitle }
        return HomeChatLaunch.displayThreadTitle(chat.threadTitle, threadID: chat.threadId, bot: bot, mobile: mobile)
    }

    private var displayedThreadTitle: String {
        Self.displayedThreadTitle(current, mobile: session.isMobileAccount)
    }

    private var headerAvatarSize: CGFloat { session.isMobileAccount ? 48 : 60 }

    private var conversationHeader: some View {
        ZStack(alignment: .top) {
            headerBar
            headerFace
        }
        .fixedSize(horizontal: false, vertical: true)
        .overlay(alignment: .top) {
            let topInset = IslandGeometry.topInset
            let hasIsland = IslandGeometry.hasIsland(topInset: topInset)
            let islandSide: CGFloat = 220
            let islandFaceCentre = IslandGeometry.top + IslandGeometry.size.height + (islandSide - IslandGeometry.size.height) / 2
            let headerFaceCentre = topInset + headerAvatarSize / 2 - 4
            let faceSize = headerAvatarSize + (132 - headerAvatarSize) * facePhase
            let faceCentre = headerFaceCentre + (islandFaceCentre - headerFaceCentre) * facePhase
            ZStack(alignment: .top) {
                if islandVisible {
                    IslandShell(expanded: islandExpanded, hasIsland: hasIsland, expandedSize: CGSize(width: islandSide, height: islandSide)) {
                        Color.clear
                    }
                }
                if !inlineBotFace {
                    chatFace(size: faceSize)
                        .offset(y: faceCentre - faceSize / 2)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .top)
            .ignoresSafeArea(edges: .top)
        }
        .task {
            guard CompanionLayout.supportsIslandPresentation, !reduceMotion else { return }
            let intro = IslandIntro(rawValue: islandIntro) ?? .defaultValue
            switch intro {
            case .never:
                return
            case .oncePerBot:
                guard !IslandSeen.contains(islandIntroID, in: islandSeen) else { return }
                islandSeen = IslandSeen.adding(islandIntroID, to: islandSeen)
            case .always:
                break
            }
            islandVisible = true
            try? await Task.sleep(for: .milliseconds(40))
            withAnimation(.spring(response: 0.5, dampingFraction: 0.8)) { islandExpanded = true; facePhase = 1 }
            try? await Task.sleep(for: .milliseconds(1000))
            withAnimation(.spring(response: 0.55, dampingFraction: 0.82)) { islandExpanded = false; facePhase = 0 }
            try? await Task.sleep(for: .milliseconds(600))
            islandVisible = false
        }
    }

    private var headerBar: some View {
        HStack(alignment: .top) {
            Color.clear.frame(width: 44, height: 44).allowsHitTesting(false)

            Spacer(minLength: 4)

            if case .bot = current, !session.isMobileAccount {
                GlassButton(systemImage: "display", size: 44, weight: .medium) {
                    showingComputer = true
                }
                .accessibilityLabel("Watch \(current.name)'s computer")
            } else {
                Color.clear.frame(width: 44, height: 44)
            }
        }
        .padding(.horizontal, CompanionSpacing.row)
        .padding(.top, 4)
        .padding(.bottom, 8)
        .frame(maxWidth: CompanionLayout.headerWidth)
        .frame(maxWidth: .infinity)
        .background(
            Rectangle()
                .fill(.ultraThinMaterial)
                .mask(
                    VStack(spacing: 0) {
                        Color.black
                        LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                            .frame(height: 20)
                    }
                )
                .padding(.bottom, -20)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        )
    }

    private var inlineBotFace: Bool {
        guard !islandVisible, case let .bot(bot) = current else { return false }
        return session.botLookFile(bot) != nil
    }

    private func chatFace(size: CGFloat) -> some View {
        let state = MausState.forChat(current, in: session.state)
        return ChatAvatarView(chat: current, size: size, state: state, animated: state.showsActivity || islandExpanded, comets: islandExpanded)
    }

    private var headerFace: some View {
        VStack(spacing: session.isMobileAccount ? 2 : 6) {
            if case let .bot(bot) = current {
                Button { showingProfile = true } label: {
                    Group {
                        if inlineBotFace { chatFace(size: headerAvatarSize) }
                        else { Color.clear }
                    }
                    .frame(width: headerAvatarSize, height: headerAvatarSize)
                    .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .disabled(session.isMobileAccount && session.botLookFile(bot) == nil)
                .accessibilityIdentifier("chat-bot-profile")
                .allowsHitTesting(!islandVisible)
                .accessibilityHidden(islandVisible)
                .accessibilityLabel("Open \(current.name) settings")
                .accessibilityHint(session.isMobileAccount ? Text("Bot settings") : Text("Changes this bot's model, profile, notifications, and voice"))
            } else {
                Color.clear.frame(width: headerAvatarSize, height: headerAvatarSize)
            }
            Button {
                if current.supportsTasks { showingTasks = true }
                else { showingPlus = true }
            } label: {
                HStack(spacing: 6) {
                    Text(current.name)
                        .font(CompanionType.content.weight(.semibold))
                        .foregroundStyle(Color.primary)
                        .lineLimit(1)
                    let detail = current.supportsTasks ? displayedThreadTitle : current.rosterDetail
                    if !detail.isEmpty && detail != current.name {
                        Text(detail)
                            .font(CompanionType.detail)
                            .foregroundStyle(CompanionType.detailColor)
                            .lineLimit(1)
                    }
                    Image(systemName: current.supportsTasks ? "chevron.down" : "ellipsis")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(Color.secondary)
                }
                .padding(.leading, 12)
                .padding(.trailing, 10)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .glassCapsule()
            .disabled(preparingAttachments || sendingMessage)
            .accessibilityLabel(current.supportsTasks
                ? Text("Switch thread: \(displayedThreadTitle)")
                : Text("Open \(current.name) thread options"))
            .accessibilityHint("Choose a conversation or start a new thread")
            .accessibilityIdentifier("thread-switcher")
        }
        .padding(.top, -4)
    }

    @ViewBuilder
    private var plusSheet: some View {
        if showingPlus {
            ZStack(alignment: .bottom) {
                Color.black.opacity(0.35)
                    .ignoresSafeArea()
                    .onTapGesture { withAnimation(.snappy(duration: 0.28)) { showingPlus = false } }

                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(plusActions) { action in
                            Button {
                                withAnimation(.snappy(duration: 0.28)) { showingPlus = false }
                                action.run()
                            } label: {
                                HStack(spacing: 16) {
                                    Image(systemName: action.systemImage)
                                        .font(.system(size: 20, weight: .medium))
                                        .foregroundStyle(action.destructive ? Color.red : Color.primary)
                                        .frame(width: 44, height: 44)
                                        .background(Circle().fill(Color.primary.opacity(0.10)))
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(action.title)
                                            .font(.body.weight(.medium))
                                            .foregroundStyle(action.destructive ? Color.red : Color.primary)
                                        Text(action.subtitle)
                                            .font(CompanionType.detail)
                                            .foregroundStyle(Color.secondary)
                                    }
                                    Spacer(minLength: 0)
                                }
                                .padding(.horizontal, 18)
                                .padding(.vertical, 6)
                                .frame(minHeight: 64)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(action.disabled)
                            .opacity(action.disabled ? 0.45 : 1)
                        }
                    }
                }
                .scrollBounceBehavior(.basedOnSize)
                .padding(.vertical, 10)
                .frame(maxWidth: readingWidth.maximum, maxHeight: CGFloat(plusActions.count * 72 + 20), alignment: .leading)
                .glassSheet(cornerRadius: 30)
                .padding(.horizontal, 12)
                .padding(.bottom, 70)
                .frame(maxWidth: .infinity)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            .transition(.opacity)
        }
    }

    private struct PlusAction: Identifiable {
        let id: String
        let systemImage: String
        let title: LocalizedStringKey
        let subtitle: LocalizedStringKey
        var destructive = false
        var disabled = false
        let run: () -> Void
    }

    private var canAddAttachment: Bool {
        (!supportsCouncil || council == .off) && attachments.count < AttachmentPolicy.maximumItems
            && !preparingAttachments && !sendingMessage && !session.isMobileAccount
    }

    private var voiceOwner: VoiceMessage.Owner? {
        guard canAddAttachment, current.isBot, !current.shopReadOnly, !selectedThreadWasRemoved, !dictating,
              session.status != .unauthorized, session.status != .unpaired, let connection = session.connection else { return nil }
        return .init(connection: connection.id, revision: session.clientRevision, conversation: current.conversationID,
                     thread: threadId, draft: Data(draft.utf8), attachments: attachments.map(\.id))
    }

    private func discardVoice() {
        voiceMessage?.close()
        voiceMessage = nil
    }

    private var voiceReadiness: SpeechDictation.Readiness {
        guard dictationPhase != .background else { return .cancelled }
        guard dictationPhase == .active else { return .waiting }
        let request = draftRequest
        guard request.store != nil else { return .ready }
        if temporaryText.blocked.contains(request.key) || draftUnavailable { return .cancelled }
        return verifiedDraft == request ? .ready : .waiting
    }

    private func voiceSheet(_ message: VoiceMessage) -> some View {
        VoiceMessageSheet(message: message, readiness: {
            guard voiceMessage === message, message.owner == voiceOwner else { return .cancelled }
            return voiceReadiness
        }, add: {
            guard voiceMessage === message, message.owner == voiceOwner, voiceReadiness == .ready,
                  message.phase == .review, !message.transcribing, let audio = message.attachment else { return }
            do { try AttachmentPolicy.validate(attachments + [audio]) }
            catch { message.exceedsLimit = true; return }
            guard replaceComposerText(VoiceClip.draft(draft, adding: message.transcript)) else { return }
            attachments.append(audio)
            attachmentError = nil
            discardVoice()
        }, discard: {
            if voiceMessage === message { discardVoice() }
        })
    }

    private var plusActions: [PlusAction] {
        var out: [PlusAction] = [
            PlusAction(id: "connect", systemImage: "link", title: "Connect Apps", subtitle: "Connect") {
                showingConnectedApps = true
            },
            PlusAction(
                id: "photos", systemImage: "photo.on.rectangle", title: "Photo Library",
                subtitle: "Add a photo to this message", disabled: !canAddAttachment
            ) { showingPhotoPicker = true },
            session.isMobileAccount ? PlusAction(
                id: "import-text", systemImage: "doc.text", title: "Import text",
                subtitle: "Preview a text file or a PDF page", disabled: sendingMessage || dictation.isListening || dictation.isStarting
            ) {
                guard let connectionID = session.connection?.id else { return }
                textImport = TextImportTarget(connectionID: connectionID, revision: session.clientRevision, threadID: threadId)
            } : PlusAction(
                id: "files", systemImage: "paperclip", title: "Choose File",
                subtitle: "Add a document from Files", disabled: !canAddAttachment
            ) { showingFileImporter = true },
        ]
        if case let .bot(bot) = current {
            if !session.isMobileAccount {
                out.append(PlusAction(id: "voice", systemImage: "waveform", title: "Voice",
                                      subtitle: "Add to draft", disabled: voiceOwner == nil || voiceReadiness != .ready) {
                    guard let owner = voiceOwner, voiceReadiness == .ready, voiceMessage == nil else { return }
                    cancelDictation()
                    voiceMessage = VoiceMessage(owner: owner)
                })
            }
            out.append(PlusAction(
                id: "task", systemImage: "plus.square.on.square", title: "New thread",
                subtitle: "Start a fresh thread with \(bot.name)"
            ) { Task {
                if let created = await session.createTask(for: bot, title: nil) {
                    selectedThreadId = created.threadId
                }
            } })
            out.append(PlusAction(
                id: "tasks", systemImage: "square.stack", title: "Threads",
                subtitle: "Switch, rename or remove one"
            ) { showingTasks = true })
            out.append(PlusAction(
                id: "settings", systemImage: "gearshape", title: session.isMobileAccount ? "Model" : "Bot settings",
                subtitle: session.isMobileAccount ? "Choose a model for this thread" : "Model, profile, voice and notifications"
            ) { showingProfile = true })
            if !session.isMobileAccount {
                out.append(PlusAction(
                    id: "computer", systemImage: "display", title: "Watch computer",
                    subtitle: "Live view of what \(bot.name) is doing"
                ) { showingComputer = true })
            }
        }
        if case let .room(room) = current, room.dm != true {
            out.append(PlusAction(
                id: "task", systemImage: "plus.square.on.square", title: "New thread",
                subtitle: "Start a fresh conversation in \(room.name)",
                disabled: current.busy || hasPendingApproval
            ) { Task {
                if await session.createTask(for: room, title: nil),
                   let updated = session.state.rooms.first(where: { $0.id == room.id }) {
                    selectedThreadId = updated.threadId
                }
            } })
            out.append(PlusAction(
                id: "tasks", systemImage: "square.stack", title: "Threads",
                subtitle: "Switch, rename or remove one"
            ) { showingTasks = true })
        }
        out.append(PlusAction(
            id: "share", systemImage: "doc.plaintext", title: "Share transcript",
            subtitle: "This thread as Markdown"
        ) {
            Task {
                if let url = await session.export(threadId: current.threadId, format: "markdown") {
                    shareFile = ShareFile(url: url)
                }
            }
        })
        out.append(PlusAction(
            id: "share-json", systemImage: "curlybraces", title: "Share as JSON",
            subtitle: "Structured transcript data"
        ) {
            Task {
                if let url = await session.export(threadId: current.threadId, format: "json") {
                    shareFile = ShareFile(url: url)
                }
            }
        })
        if current.busy, case let .bot(bot) = current,
           session.isMobileAccount || session.state.liveTurns[bot.threadId] != nil || queuedSends.isEmpty {
            let observed = session.state.liveTurns[bot.threadId]
            out.append(PlusAction(
                id: "stop", systemImage: "stop.fill", title: "Interrupt",
                subtitle: "Stop the current turn", destructive: true
            ) { Task { await session.interrupt(bot: bot, observedTurn: observed) } })
        }
        return session.isMobileAccount ? out.filter { $0.id != "photos" } : out
    }

    private func startsANewStretch(at index: Int, in rows: [TranscriptRow]) -> Bool {
        guard index > 0 else { return true }
        return rows[index].at - rows[index - 1].endAt > 30 * 60 * 1000
    }

    private func endsRun(at index: Int, in rows: [TranscriptRow]) -> Bool {
        guard index + 1 < rows.count else { return true }
        let this = rows[index], next = rows[index + 1]
        if this.role != next.role { return true }
        if this.senderName != next.senderName { return true }
        return next.kind != .text
    }

    private var supportsCouncil: Bool {
        if case let .room(room) = current { return room.councilAvailable == true && room.dm != true }
        return false
    }

    private var supportsBoard: Bool {
        if case let .room(room) = current { return supportsCouncil && room.kenBoardAvailable == true }
        return false
    }

    private var canSend: Bool {
        guard !current.shopReadOnly else { return false }
        let hasText = !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let acceptsAttachmentsOnly = !supportsCouncil || council == .off
        return (acceptsAttachmentsOnly || attachments.isEmpty) && (hasText || !attachments.isEmpty) && !preparingAttachments && !sendingMessage && !(session.isMobileAccount && current.busy)
    }

    private var commandOptions: [CommandSkillItem] {
        CommandSkillHUDView.commands(standalone: session.isMobileAccount, bot: current.isBot,
                                     supportsTasks: current.supportsTasks)
    }

    private var composerDraft: Binding<String> {
        let request = draftRequest
        let scope = draftScope
        return Self.composerBinding(text: $draft, lineBreak: $acceptsNextHardwareLineBreak,
                                    isCurrent: {
                                        !dictating && request == draftRequest && scope == draftScope &&
                                        (request.store == nil || verifiedDraft == request)
                                    },
                                    byteLimit: request.store == nil ? nil : LocalChatDrafts.maxBytes,
                                    onOverflow: { oversizedPaste = true },
                                    save: { value in
                                        persistDraft(value)
                                        typedCommandQuery = value.hasPrefix("/") && !CommandSkillHUDView.matching(commandOptions, text: value).isEmpty ? value : nil
                                        showCommandHUD = typedCommandQuery != nil
                                    }, submit: { submit() })
    }

    static func composerBinding(text: Binding<String>, lineBreak: Binding<Bool>,
                                isCurrent: @escaping () -> Bool,
                                byteLimit: Int? = nil, onOverflow: @escaping () -> Void = {},
                                save: @escaping (String) -> Void, submit: @escaping () -> Void) -> Binding<String> {
        Binding(get: { text.wrappedValue }, set: { proposed in
            guard isCurrent() else { return }
            if lineBreak.wrappedValue {
                lineBreak.wrappedValue = false
            } else if ComposerKeyboard.shouldSubmit(previousText: text.wrappedValue, proposedText: proposed) {
                submit()
                return
            }
            if !LocalChatDrafts.accepts(proposed, limit: byteLimit), proposed.utf8.count >= text.wrappedValue.utf8.count {
                onOverflow()
                return
            }
            text.wrappedValue = proposed
            save(proposed)
        })
    }

    private var hasPendingApproval: Bool {
        messages.contains { $0.card?.isPending == true }
    }

    private var queuedSends: [QueuedSend] {
        session.state.pendingQueued[current.threadId] ?? []
    }

    private var engineCanSteer: Bool {
        guard case let .bot(bot) = current else { return false }
        return session.steeringInstanceIds.contains(bot.modelSelection.instanceId)
    }

    private func steer(_ send: QueuedSend) -> (() -> Void)? {
        guard case let .bot(bot) = current, engineCanSteer, current.busy, !session.isMobileAccount else { return nil }
        let revision = session.clientRevision
        return {
            guard !steering else { return }
            Haptics.impact(.medium)
            dictation.stop()
            steering = true
            Task {
                defer { steering = false }
                await session.steerQueued(send, bot: bot, revision: revision)
            }
        }
    }

    private var willQueue: Bool {
        current.busy && !engineCanSteer && !session.isMobileAccount
    }

    private var composerPrompt: String {
        if sendingMessage { return AppLanguage.message("Sending…") }
        if dictation.isListening { return AppLanguage.message("Listening…") }
        if session.isMobileAccount && current.busy { return AppLanguage.message("Wait for this turn to finish") }
        guard current.busy else { return AppLanguage.message("Ask \(current.name)") }
        if engineCanSteer { return AppLanguage.message("Sends into this turn") }
        return AppLanguage.message("Sends after this turn")
    }

    static func acknowledge(_ submitted: String, text: inout String, council: inout RoomCouncilMode) {
        guard text.utf8.elementsEqual(submitted.utf8) else { return }
        text = ""
        council = .off
    }

    static func selectedCommandQuery(_ query: String?, draft: String, command: CommandSkillItem) -> String? {
        guard let query, query.hasPrefix("/"), draft.utf8.elementsEqual(query.utf8),
              !CommandSkillHUDView.matching([command], text: query).isEmpty else { return nil }
        return query
    }

    struct ComposerSubmission {
        let text: String
        let submittedDraft: String?
        let attachments: [PendingMessageAttachment]

        init(draft: String, attachments: [PendingMessageAttachment], explicitText: String?, commandQuery: String?) {
            self.text = (explicitText ?? draft).trimmingCharacters(in: .whitespacesAndNewlines)
            self.submittedDraft = explicitText == nil ? draft : commandQuery
            self.attachments = explicitText == nil ? attachments : []
        }
    }

    struct SendApproval: Identifiable {
        struct Context: Equatable {
            let request: DraftRequest
            let scope: CompanionClient.DraftScope?
            let conversation: String
            let draft: Data
            let attachments: [PendingMessageAttachment]
            let council: RoomCouncilMode
            var selection: ModelSelection? = nil
            var recipient: String? = nil
            var liveRevision: UUID? = nil
        }

        let id = UUID()
        let context: Context
        let explicitText: String?
        let commandQuery: String?

        static func personal(context: Context, explicitText: String?, commandQuery: String?) -> Self? {
            guard context.liveRevision != nil, context.request.active else { return nil }
            return Self(context: context, explicitText: explicitText, commandQuery: commandQuery)
        }

        static func take(_ pending: inout Self?, id: UUID, context: Context) -> Self? {
            guard let current = pending, current.id == id else { return nil }
            pending = nil
            return context.request.active && context == current.context ? current : nil
        }
    }

    private var selectedRoute: ModelSelection? {
        guard case let .bot(bot) = current, !selectedThreadWasRemoved else { return nil }
        return bot.tasks?.first(where: { $0.threadId == selectedThreadId })?.modelSelection
    }

    private var recipient: String? {
        guard let route = selectedRoute else { return nil }
        if session.isMobileAccount { return route.accountRecipient }
        return session.pairedRecipients[route.instanceId]?[route.model]
    }

    private var sendContext: SendApproval.Context {
        .init(request: draftRequest, scope: draftScope, conversation: current.conversationID,
              draft: Data(draft.utf8), attachments: attachments, council: supportsCouncil ? council : .off,
              selection: selectedRoute, recipient: recipient, liveRevision: session.liveChatRevision)
    }

    private var isAgentBatchDraft: Bool {
        guard session.isMobileAccount, case let .bot(bot) = current, bot.chiefOfStaff == true else { return false }
        return AccountAgentBatch.attempted(draft)
    }

    private func resetBatchReview() {
        batchTask?.cancel()
        batchReview = nil
        createdAgentCount = nil
    }

    private func reviewAgents(_ command: AccountAgentBatch.Command) {
        let context = sendContext
        permissionRequest = nil
        personalApproval = nil
        guard case let .create(batch) = command, batchReview == nil, !selectedThreadWasRemoved else {
            attachmentError = String(localized: "Unable to create", table: "AccountWorkspace", locale: AppLanguage.currentLocale)
            return
        }
        attachmentError = nil
        sendingMessage = true
        batchTask = Task { @MainActor in
            defer { sendingMessage = false; batchTask = nil }
            do {
                let review = try await AccountBatchReview.prepare(batch, chat: current, session: session, context: context)
                guard !Task.isCancelled, context == sendContext, review.matches(session) else { return }
                composerFocused = false
                batchReview = review
            } catch {
                if !Task.isCancelled, context == sendContext {
                    attachmentError = String(localized: "Unable to create", table: "AccountWorkspace", locale: AppLanguage.currentLocale)
                }
            }
        }
    }

    private func createAgents(_ review: AccountBatchReview) {
        guard batchReview?.id == review.id else { return }
        batchReview = nil
        guard !sendingMessage, review.matches(session), review.context == sendContext else { return }
        let submitted = draft
        sendingMessage = true
        batchTask = Task { @MainActor in
            defer { sendingMessage = false; batchTask = nil }
            do {
                let request = try await review.create(session) {
                    review.context == sendContext && scenePhase == .active && !selectedThreadWasRemoved
                }
                guard !Task.isCancelled, review.workspace.identity == session.accountWorkspaceIdentity else { return }
                if review.context.request.key == draftRequest.key, draft.utf8.elementsEqual(submitted.utf8) {
                    if let launch = homeLaunch, session.owns(launch) {
                        launch.payload.acknowledgeSend(submitted: submitted, ordinary: true)
                    }
                    replaceComposerText("")
                    createdAgentCount = review.batch.count
                }
                request.acknowledge()
                Haptics.success()
                await session.refresh()
            } catch {
                guard !Task.isCancelled, review.workspace.identity == session.accountWorkspaceIdentity,
                      review.context.request.key == draftRequest.key else { return }
                attachmentError = String(localized: "Creation not confirmed. Retry the same request.",
                                         table: "AccountWorkspace", locale: AppLanguage.currentLocale)
            }
        }
    }

    private func submit(_ explicitText: String? = nil, commandQuery: String? = nil, approving revision: UUID? = nil, personalApproved: Bool = false) {
        guard voiceMessage == nil, !current.shopReadOnly else { return }
        // This also cancels an in-flight permission prompt before it can
        // open the microphone after the message has already been sent.
        dictation.stop()
        let submission = ComposerSubmission(draft: draft, attachments: attachments, explicitText: explicitText, commandQuery: commandQuery)
        let submittedDraft = submission.submittedDraft
        let text = submission.text
        let modeAtSend = explicitText == nil && supportsCouncil ? council : .off
        guard explicitText != nil || council == .off || supportsCouncil else { return }
        guard explicitText != nil || !council.hasBoard || supportsBoard else { return }
        if explicitText == nil, council.hasTwin {
            guard case let .room(room) = current, room.kenBoardState != nil else { return }
        }
        guard modeAtSend == .off || (!text.isEmpty && attachments.isEmpty) else { return }
        let outgoingAttachments = submission.attachments
        let chatAtSend = current
        guard !text.isEmpty || !outgoingAttachments.isEmpty,
              !preparingAttachments,
              !sendingMessage,
              !(session.isMobileAccount && chatAtSend.busy)
        else { return }
        let request = draftRequest
        let scope = draftScope
        if request.store != nil || scope != nil {
            guard verifiedDraft == request, request.store != nil, scope != nil else {
                draftUnavailable = true
                return
            }
        }
        if explicitText == nil, isAgentBatchDraft {
            reviewAgents(AccountAgentBatch.parse(draft))
            return
        }
        let approvedLiveRevision = revision != nil || personalApproved ? session.liveChatRevision : nil
        if let revision {
            guard !session.allowsAI, request.active, scenePhase == .active, !selectedThreadWasRemoved,
                  revision == request.revision, let approvedLiveRevision,
                  session.approveChatSend(for: revision, liveRevision: approvedLiveRevision) else { return }
        } else if !session.allowsAI {
            guard !personalApproved, request.active else { return }
            deferredSharing = false
            permissionRequest = SendApproval(context: sendContext, explicitText: explicitText, commandQuery: commandQuery)
            return
        }
        if session.isMobileAccount && chatAtSend.personalOpenAI && !personalApproved {
            guard outgoingAttachments.isEmpty else { attachmentError = "This chat supports text only."; return }
            guard let approval = SendApproval.personal(context: sendContext, explicitText: explicitText, commandQuery: commandQuery) else {
                attachmentError = AppLanguage.message("Lost the connection.")
                return
            }
            attachmentError = nil
            personalApproval = approval
            return
        }
        guard !personalApproved || (session.isMobileAccount && chatAtSend.personalOpenAI && approvedLiveRevision != nil) else { return }
        sendingMessage = true
        attachmentError = nil
        showCommandHUD = false
        showingPlus = false
        let analytics = ProductAnalytics.startMessage()
        Task {
            var excludedSubmission: UUID?
            let sent = await session.send(
                text: modeAtSend.message(text),
                attachments: outgoingAttachments,
                to: chatAtSend, draftScope: scope, expectedRevision: request.revision,
                approvedLiveRevision: approvedLiveRevision,
                prepareScopedSend: {
                    guard request == draftRequest, verifiedDraft == request, let store = request.store,
                          let scope, draftScope == scope else { return false }
                    guard let submittedDraft else { return true }
                    guard draft.utf8.elementsEqual(submittedDraft.utf8) else { return false }
                    do { excludedSubmission = try store.excludeForSend(submittedDraft, thread: request.thread, scope: scope) }
                    catch { draftUnavailable = true; return false }
                    excludedDraft = submittedDraft
                    return true
                },
                scopeRefused: { if let scope { refuseDraft(request, scope: scope) } },
                scopeUnavailable: {
                    guard request == verifiedDraft, request == draftRequest, scope == draftScope else { return }
                    verifiedDraft = nil
                    draftUnavailable = true
                },
                personalApproved: personalApproved,
                sendUnadmitted: {
                    guard let submittedDraft, let excludedSubmission, let scope, let store = request.store,
                          session.clientRevision == request.revision, session.localDrafts == store else { return }
                    do {
                        try store.restoreUnadmitted(submittedDraft, thread: request.thread, scope: scope, submission: excludedSubmission)
                    } catch {
                        if request == draftRequest { draftUnavailable = true }
                    }
                }
            )
            sendingMessage = false
            guard request.store == draftRequest.store, request.revision == session.clientRevision else { return }
            let activeScope = threadId == chatAtSend.threadId ? draftScope : threadDrafts[chatAtSend.threadId]?.scope
            guard activeScope == scope else { return }
            guard sent else {
                let failure = session.actionError ?? AppLanguage.message("Couldn't send this message. Try again.")
                if threadId == chatAtSend.threadId { attachmentError = failure }
                else { threadDrafts[chatAtSend.threadId]?.error = failure }
                session.actionError = nil
                return
            }
            if let launch = homeLaunch, request.revision == launch.context.revision,
               chatAtSend.threadId == launch.context.threadID, let submittedDraft {
                launch.payload.acknowledgeSend(submitted: submittedDraft, ordinary: explicitText == nil && modeAtSend == .off)
            }
            if !Task.isCancelled { ProductAnalytics.finishMessage(analytics) }
            if threadId != chatAtSend.threadId {
                if let submittedDraft { threadDrafts[chatAtSend.threadId]?.acknowledge(submittedDraft) }
                if threadDrafts[chatAtSend.threadId]?.attachments.map(\.id) == outgoingAttachments.map(\.id) {
                    threadDrafts[chatAtSend.threadId]?.attachments = []
                }
                return
            }
            if let submittedDraft { Self.acknowledge(submittedDraft, text: &draft, council: &council) }
            if attachments.map(\.id) == outgoingAttachments.map(\.id) {
                attachments = []
            }
            SoundEffects.playSent()
            Haptics.impact(.medium)
        }
    }

    private func importPhotos(_ items: [PhotosPickerItem]) async {
        guard !preparingAttachments, !sendingMessage else { return }
        let importingThread = threadId
        let existingAttachments = attachments
        let available = AttachmentPolicy.maximumItems - existingAttachments.count
        guard items.count <= available else {
            selectedPhotos = []
            attachmentError = "Send up to \(AttachmentPolicy.maximumItems) items at a time."
            return
        }

        preparingAttachments = true
        attachmentError = nil
        defer {
            preparingAttachments = false
            selectedPhotos = []
        }

        do {
            var imported: [PendingMessageAttachment] = []
            for (index, item) in items.enumerated() {
                guard let raw = try await item.loadTransferable(type: Data.self) else {
                    throw AttachmentImportError.unreadable("that photo")
                }
                let actualType = CGImageSourceCreateWithData(raw as CFData, nil)
                    .flatMap(CGImageSourceGetType)
                    .flatMap { UTType($0 as String) }
                let actualMime = actualType?.preferredMIMEType
                    .map(AttachmentPolicy.normalizedMIME)

                let data: Data
                let mime: String
                let fileExtension: String
                if let actualMime, AttachmentPolicy.imageMIMETypes.contains(actualMime) {
                    data = raw
                    mime = actualMime
                    fileExtension = actualType?.preferredFilenameExtension ?? "jpg"
                } else if let image = UIImage(data: raw),
                          let jpeg = image.jpegData(compressionQuality: 0.9) {
                    data = jpeg
                    mime = "image/jpeg"
                    fileExtension = "jpg"
                } else {
                    throw AttachmentImportError.unsupported("that photo")
                }

                let candidate = PendingMessageAttachment(
                    id: UUID(),
                    data: data,
                    name: items.count == 1 ? "Photo.\(fileExtension)" : "Photo \(index + 1).\(fileExtension)",
                    mime: mime,
                    kind: .image
                )
                try AttachmentPolicy.validate(existingAttachments + imported + [candidate])
                imported.append(candidate)
            }
            if threadId == importingThread { attachments.append(contentsOf: imported) }
            else { threadDrafts[importingThread, default: ComposerSnapshot()].attachments.append(contentsOf: imported) }
            Haptics.selection()
        } catch {
            if threadId == importingThread { attachmentError = error.localizedDescription }
            else { threadDrafts[importingThread]?.error = error.localizedDescription }
        }
    }

    private func importFiles(_ result: Result<[URL], Error>) {
        guard case let .success(urls) = result else {
            if case let .failure(error) = result { attachmentError = error.localizedDescription }
            return
        }
        guard !urls.isEmpty else { return }
        Task { await importFiles(urls) }
    }

    private func importFiles(_ urls: [URL]) async {
        guard !preparingAttachments, !sendingMessage else { return }
        let importingThread = threadId
        let existingAttachments = attachments
        let available = AttachmentPolicy.maximumItems - existingAttachments.count
        guard urls.count <= available else {
            attachmentError = "Send up to \(AttachmentPolicy.maximumItems) items at a time."
            return
        }

        preparingAttachments = true
        attachmentError = nil
        defer { preparingAttachments = false }

        do {
            var imported: [PendingMessageAttachment] = []
            for url in urls {
                let usedBytes = (existingAttachments + imported).reduce(0) { $0 + $1.data.count }
                let remainingBytes = max(0, AttachmentPolicy.maximumTotalBytes - usedBytes)
                let candidate = try await Task.detached(priority: .userInitiated) {
                    try Self.readImportedFile(url, remainingBytes: remainingBytes)
                }.value
                try AttachmentPolicy.validate(existingAttachments + imported + [candidate])
                imported.append(candidate)
            }
            if threadId == importingThread { attachments.append(contentsOf: imported) }
            else { threadDrafts[importingThread, default: ComposerSnapshot()].attachments.append(contentsOf: imported) }
            Haptics.selection()
        } catch {
            if threadId == importingThread { attachmentError = error.localizedDescription }
            else { threadDrafts[importingThread]?.error = error.localizedDescription }
        }
    }

    nonisolated private static func readImportedFile(
        _ url: URL,
        remainingBytes: Int
    ) throws -> PendingMessageAttachment {
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }

        let values = try url.resourceValues(
            forKeys: [.contentTypeKey, .isRegularFileKey, .fileSizeKey]
        )
        guard values.isRegularFile != false else {
            throw AttachmentImportError.unreadable(url.lastPathComponent)
        }
        let name = url.lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw AttachmentImportError.unreadable("that file") }
        let inferred = values.contentType ?? UTType(filenameExtension: url.pathExtension)
        let mime = AttachmentPolicy.importMIME(
            inferred?.preferredMIMEType ?? "application/octet-stream", filename: name
        )
        guard let kind = AttachmentPolicy.kind(forMIME: mime) else {
            throw AttachmentImportError.unsupported(name)
        }
        let itemLimit = kind == .image
            ? AttachmentPolicy.maximumImageBytes
            : AttachmentPolicy.maximumFileBytes
        let readLimit = min(itemLimit, remainingBytes)
        if let fileSize = values.fileSize, fileSize > readLimit {
            throw AttachmentImportError.tooLarge(name, readLimit)
        }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let data = try handle.read(upToCount: readLimit + 1) ?? Data()
        guard data.count <= readLimit else {
            throw AttachmentImportError.tooLarge(name, readLimit)
        }
        return PendingMessageAttachment(
            id: UUID(), data: data, name: name, mime: mime, kind: kind
        )
    }

    private func openThread(_ ref: ThreadRef) {
        cancelThreadOpen()
        let shownBotId: String? = current.isBot ? current.id : nil
        threadOpenTask = Task {
            let openedThreadId = await session.openThread(ref, shownBotId: shownBotId)
            guard !Task.isCancelled else { return }
            threadOpenTask = nil
            if let openedThreadId { selectedThreadId = openedThreadId }
        }
    }

    private func cancelThreadOpen() {
        threadOpenTask?.cancel()
        threadOpenTask = nil
    }

    private func openLink(_ url: URL, from message: Message) -> OpenURLAction.Result {
        guard let target = LocalMessageLink.resolve(url) else {
            fileOpenError = AppLanguage.message("This link can't be opened securely.")
            return .handled
        }
        switch target {
        case let .web(webURL):
            return .systemAction(webURL)
        case let .desktopFile(path):
            openFile(path: path, from: message, reviewLinkedFile: true)
            return .handled
        }
    }

    private func openFile(path: String, from message: Message, reviewLinkedFile: Bool = false) {
        fileDownloadTask?.cancel()
        let requestID = UUID()
        fileDownloadRequestID = requestID
        let requestedThreadID = threadId
        let reviewScope: NativeFileReviewScope?
        if reviewLinkedFile, case let .bot(bot) = current,
           let target = NativeFileReviewTarget(botId: bot.id, threadId: requestedThreadID, messageId: message.id, path: path) {
            reviewScope = session.nativeFileReviewScope(target: target)
        } else { reviewScope = nil }
        fileOpenError = nil
        let name = URL(fileURLWithPath: path).lastPathComponent
        openingFileName = name.isEmpty ? "file" : name
        let task = Task {
            let downloaded = await session.downloadFile(
                threadId: requestedThreadID,
                messageId: message.id,
                path: path
            )
            if let downloaded, let preview = FilePreviewItem(downloaded: downloaded,
                    reviewScope: reviewScope.flatMap { session.nativeFileReviewIsCurrent($0) ? $0 : nil }) {
                guard !Task.isCancelled, fileDownloadRequestID == requestID else {
                    preview.cleanUp()
                    return
                }
                openingFileName = nil
                filePreview?.cleanUp()
                filePreview = preview
                fileDownloadRequestID = nil
                fileDownloadTask = nil
                return
            }
            guard !Task.isCancelled, fileDownloadRequestID == requestID else { return }
            openingFileName = nil
            fileDownloadRequestID = nil
            fileDownloadTask = nil
            guard downloaded != nil else {
                fileOpenError = session.actionError ?? AppLanguage.message("Couldn't open that file. Try again.")
                session.actionError = nil
                return
            }
            fileOpenError = "The downloaded file couldn't be previewed."
        }
        fileDownloadTask = task
    }

    private func resetFilePreview() {
        fileDownloadTask?.cancel()
        fileDownloadTask = nil
        fileDownloadRequestID = nil
        openingFileName = nil
        fileOpenError = nil
        filePreview?.cleanUp()
        filePreview = nil
    }

    private var temporaryComposer: some View {
        let request = draftRequest
        let scope = request == verifiedDraft ? draftScope : nil
        return VStack(alignment: .leading, spacing: 6) {
            Text("Temporary text stays separate. It is lost when you leave this chat.", tableName: "StartupBotMobile")
                .font(CompanionType.detail)
            TextField(text: Binding(
                get: { request.key == draftRequest.key ? temporaryText.text(for: request.key) : "" },
                set: { value in
                    guard request.key == draftRequest.key else { return }
                    temporaryText.edit(value, key: request.key, original: draftScope)
                }
            ), axis: .vertical) {
                Text("Write temporary text", tableName: "StartupBotMobile")
            }
            .textFieldStyle(.roundedBorder)
            .lineLimit(1...4)
            .id(request.key)
            if !dictating && temporaryText.canUse(key: request.key, verified: scope, composer: draft) {
                Button {
                    guard !dictating, request == draftRequest, verifiedDraft == request, scope == draftScope,
                          let text = temporaryText.take(key: request.key, verified: scope, composer: draft) else { return }
                    replaceComposerText(text)
                } label: {
                    Text("Move to empty draft", tableName: "StartupBotMobile")
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
            } else if scope != nil {
                Text("This text cannot be moved automatically. Check the chat and copy only what you need.", tableName: "StartupBotMobile")
                    .font(CompanionType.detail)
            }
        }
        .padding(.horizontal)
    }

    private var draftWarning: some View {
        Text("Local draft unavailable. Reopen this chat to verify it, or turn off local drafts in Settings.", tableName: "StartupBotMobile")
            .font(CompanionType.detail)
    }

    private var showsSharingAction: Bool {
        !session.allowsAI && !deferredSharing && (canSend || permissionRequest != nil) && !isAgentBatchDraft
            && !dictation.isStarting && !dictation.isListening
    }

    private var sharingAction: some View {
        let context = sendContext
        let pending = permissionRequest
        return VStack(alignment: .leading, spacing: 4) {
            if let text = pending?.explicitText {
                Text(verbatim: text).lineLimit(2)
            }
            let disclosureLimit: CGFloat = verticalSizeClass == .compact ? 84 : 200
            ViewThatFits(in: .vertical) {
                sharingDisclosure
                ScrollView { sharingDisclosure }
                    .frame(height: disclosureLimit)
                    .scrollIndicators(.visible)
            }
            .frame(maxHeight: disclosureLimit, alignment: .bottom)
            .layoutPriority(1)
            HStack {
                Button {
                    deferredSharing = true
                    permissionRequest = nil
                } label: {
                    ProductPrivacyCopy.decline.foregroundStyle(Color.primary).frame(minHeight: 44)
                }
                .tint(Color.primary)
                Spacer()
                Button {
                    guard !selectedThreadWasRemoved, context.request.active, context == sendContext,
                          scenePhase == .active, !session.allowsAI else { return }
                    if let pending {
                        guard let accepted = SendApproval.take(&permissionRequest, id: pending.id, context: context) else { return }
                        submit(accepted.explicitText, commandQuery: accepted.commandQuery, approving: context.request.revision)
                    } else {
                        submit(approving: context.request.revision)
                    }
                } label: {
                    ProductPrivacyCopy.allowAndSend.foregroundStyle(.white).frame(minHeight: 32)
                }
                .buttonStyle(.borderedProminent)
                .tint(Color(red: 0.02, green: 0.34, blue: 0.73))
                .disabled(context.liveRevision == nil || sendingMessage || preparingAttachments || (session.isMobileAccount && current.busy))
            }
        }
        .padding(.horizontal, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("sharing-inline")
        .onChange(of: context) { _, _ in permissionRequest = nil }
        .onDisappear { permissionRequest = nil }
    }

    private var sharingDisclosure: some View {
        (session.isMobileAccount ? ProductPrivacyCopy.chatDisclosure(recipient: recipient)
                                 : ProductPrivacyCopy.sendDisclosure(recipient: recipient))
            .font(CompanionType.detail)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var composer: some View {
        VStack(spacing: 6) {
            if supportsCouncil, case let .room(room) = current {
                KenCouncilControls(room: room, selection: $council)
                    .id(threadId)
                    .disabled(preparingAttachments || sendingMessage || (council == .off && !attachments.isEmpty))
            }

            if preparingAttachments || sendingMessage {
                HStack(spacing: 8) {
                    ProgressView()
                        .controlSize(.small)
                    Text(preparingAttachments ? "Preparing attachments…" : "Sending…")
                        .font(CompanionType.detail.weight(.medium))
                    if sendingMessage, session.isMobileAccount, current.busy, case let .bot(bot) = current {
                        let observed = session.state.liveTurns[bot.threadId]
                        Button("Interrupt", role: .destructive) { Task { await session.interrupt(bot: bot, observedTurn: observed) } }
                            .accessibilityIdentifier("mobile-stop-turn")
                    }
                }
                .foregroundStyle(Color.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 4)
                .accessibilityElement(children: .contain)
            }

            if let openingFileName {
                HStack(spacing: 8) {
                    ProgressView()
                        .controlSize(.small)
                    Text("Opening \(openingFileName)…")
                        .font(CompanionType.detail.weight(.medium))
                        .lineLimit(1)
                }
                .foregroundStyle(Color.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 4)
                .accessibilityElement(children: .combine)
            }

            if draftUnavailable { draftWarning }
            if let count = createdAgentCount {
                HStack {
                    Label("Done", systemImage: "checkmark.circle")
                    Text(verbatim: count.formatted())
                    Text("AI Agents")
                }
                .font(CompanionType.detail)
                .accessibilityElement(children: .combine)
            }
            if let error = fileOpenError ?? attachmentError {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(Color.orange)
                    Text(error)
                        .font(CompanionType.detail)
                        .foregroundStyle(Color.primary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4)
                    Button("Dismiss") {
                        fileOpenError = nil
                        attachmentError = nil
                    }
                    .font(CompanionType.detail.weight(.semibold))
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                .accessibilityElement(children: .combine)
            }

            if let error = dictation.error {
                Text(error)
                    .font(CompanionType.detail)
                    .foregroundStyle(.orange)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 4)
            }

            if showCommandHUD && !commandOptions.isEmpty {
                CommandSkillHUDView(
                    text: Binding(get: { typedCommandQuery ?? "" }, set: { value in
                        guard typedCommandQuery == "/", draft == "/" else { return }
                        replaceComposerText(value)
                        typedCommandQuery = nil
                    }),
                    isVisible: $showCommandHUD,
                    commands: commandOptions,
                    accentColor: MausPalette.color(current.color)
                ) { command in
                    let query = Self.selectedCommandQuery(typedCommandQuery, draft: draft, command: command)
                    typedCommandQuery = nil
                    switch command.id {
                    case "computer", "tasks":
                        if query != nil {
                            replaceComposerText("")
                        }
                        if command.id == "computer" { showingComputer = true }
                        else { showingTasks = true }
                    default: submit(command.command, commandQuery: query)
                    }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            } else if draft.isEmpty && attachments.isEmpty && !current.busy
                        && (!session.isMobileAccount || session.allowsAI)
                        && !hasPendingApproval && !storedChips.isEmpty {
                PredictiveActionChipsView(chips: storedChips, accentColor: MausPalette.color(current.color)) { chip in
                    submit(chip.prompt)
                }
                .transition(.opacity)
            }

            if !attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(attachments) { attachment in
                            PendingAttachmentChip(attachment: attachment) {
                                guard !preparingAttachments, !sendingMessage else { return }
                                attachments.removeAll { $0.id == attachment.id }
                                attachmentError = nil
                            }
                        }
                    }
                    .padding(.horizontal, 2)
                }
                .scrollClipDisabled()
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            if let first = queuedSends.first, let action = steer(first) {
                SteerQueueButton(count: queuedSends.count, isSteering: steering, onSteer: action)
            }
            ForEach(queuedSends) { send in
                QueuedSendRow(
                    send: send,
                    onCancel: { Task { await session.cancelQueued(send, in: current) } }
                )
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            if showsSharingAction { sharingAction }
            GlassGroup(spacing: 10) {
                HStack(alignment: .bottom, spacing: 10) {
                    Button {
                        dictation.stop()
                        composerFocused = false
                        withAnimation(.snappy(duration: 0.28)) { showingPlus.toggle() }
                    } label: {
                        Image(systemName: showingPlus ? "xmark" : "paperclip")
                            .font(.system(size: 20, weight: .medium))
                            .foregroundStyle(showingPlus ? Color(uiColor: .systemBackground) : Color.primary)
                            .frame(width: 44, height: 44)
                            .background(Circle().fill(showingPlus ? Color.primary : Color.clear))
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .glassCapsule()
                    .disabled(preparingAttachments || sendingMessage)
                    .accessibilityLabel(showingPlus ? "Close" : "More")

                    HStack(alignment: .bottom, spacing: 6) {
                        if !commandOptions.isEmpty {
                            Button {
                                dictation.stop()
                                withAnimation(.spring(response: 0.3, dampingFraction: 0.75)) {
                                    typedCommandQuery = nil
                                    showCommandHUD.toggle()
                                }
                                Haptics.selection()
                            } label: {
                                Image(systemName: "command")
                                    .font(CompanionType.detail.weight(.bold))
                                    .foregroundStyle(showCommandHUD ? Color.primary : CompanionType.detailColor)
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(preparingAttachments || sendingMessage)
                            .accessibilityLabel("Slash commands")
                        }

                        TextField(
                            text: composerDraft,
                            prompt: Text(verbatim: composerPrompt)
                                .foregroundColor(colorScheme == .dark ? Color(white: 0.68) : Color(white: 0.38)),
                            axis: .vertical
                        ) {
                            Text(verbatim: composerPrompt)
                        }
                            .lineLimit(1...5)
                            .font(CompanionType.content)
                            .padding(.vertical, 11)
                            .focused($composerFocused)
                            .accessibilityIdentifier("message-input")
                            .submitLabel(.send)
                            .allowsHitTesting(
                                !dictation.isListening && !dictation.isStarting
                                    && !preparingAttachments && !sendingMessage
                            )
                            .onKeyPress(.return, phases: .down) { press in
                                if press.modifiers.contains(.shift) {
                                    acceptsNextHardwareLineBreak = true
                                    return .ignored
                                }
                                acceptsNextHardwareLineBreak = false
                                submit()
                                return .handled
                            }
                            .onSubmit { submit() }

                        Button(action: toggleDictation) {
                            Image(systemName: dictation.isListening ? "mic.fill" : "mic")
                                .opacity(dictation.isStarting ? 0 : 1)
                                .overlay { if dictation.isStarting { ProgressView().controlSize(.small) } }
                                .font(CompanionType.content.weight(.semibold))
                                .foregroundStyle(dictation.isListening ? Color.red : Color.primary)
                                .frame(width: 32, height: 32)
                                .background(
                                    Circle().fill(
                                        dictation.isListening
                                            ? Color.red.opacity(0.2)
                                            : Color.secondary.opacity(0.12)
                                    )
                                )
                                .symbolEffect(.pulse, isActive: dictation.isListening)
                                .frame(width: 44, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(preparingAttachments || sendingMessage)
                        .accessibilityLabel((dictation.isListening || dictation.isStarting) ? "Stop dictation" : "Start dictation")

                        if !showsSharingAction {
                            let needsSharing = session.isMobileAccount && !current.busy && !session.allowsAI && !isAgentBatchDraft
                            let sendLabel: LocalizedStringKey = session.isMobileAccount && current.busy
                                ? "Wait for this turn to finish"
                                : willQueue ? "Queue this message for when the turn finishes"
                                : current.busy ? "Send into the running turn" : "Send message"
                            Button { submit() } label: {
                                Image(systemName: "arrow.up")
                                    .font(CompanionType.content.weight(.bold))
                                    .foregroundStyle(canSend ? Color.white : Color.secondary)
                                    .frame(width: 32, height: 32)
                                    .background(
                                        Circle().fill(canSend ? BubbleColor.mine : Color.secondary.opacity(0.18))
                                    )
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(!canSend)
                            .animation(.easeOut(duration: 0.15), value: canSend)
                            .accessibilityIdentifier(needsSharing ? "composer-privacy" : "composer-send")
                            .accessibilityLabel(needsSharing ? ProductPrivacyCopy.sharing : Text(sendLabel))
                        }
                    }
                    .frame(minHeight: 44)
                    .glassCapsule(interactive: false)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 6)
        .padding(.bottom, 8)
        .frame(maxWidth: readingWidth.maximum)
        .frame(maxWidth: .infinity)
    }
}

struct MessageRow: View {
    let chat: Chat
    let message: Message
    let selectText: (String) -> Void
    var endsRun = true
    let openLink: (URL, Message) -> OpenURLAction.Result
    var openThread: ((ThreadRef) -> Void)? = nil
    var useDraftText: ((String) -> Void)? = nil
    @Environment(\.locale) private var locale
    @EnvironmentObject private var session: Session
    @State private var editingText = ""
    @State private var showingEdit = false

    private static let reactionChoices = ["👍", "❤️", "😂", "🎉", "👀"]

    private var versions: [Message] {
        session.state.versions(of: message, inThread: chat.threadId)
    }

    private var attachedContent: AttachedMessageContent {
        AttachedMessageContent.parse(message.text ?? "")
    }

    var body: some View {
        VStack(alignment: message.displayRole == .user ? .trailing : .leading, spacing: 6) {
            if let receipt = message.publishedPage {
                let revision = session.clientRevision
                let streamEpoch = session.pairedReadStreamEpoch
                let connectionID = session.connection?.id
                PublishedPageReceiptView(receipt: receipt, validSource: message.validPublicationSource) {
                    session.livePublishedPageURL(receipt, threadID: chat.threadId, messageID: message.id, connectionID: connectionID, revision: revision, streamEpoch: streamEpoch)
                }
            } else {
                content
                if case .bot = chat,let hint=message.app,hint.doc != nil,message.role == .bot,message.kind == .app,session.hasActivePairedReadSession,session.connection?.pairedWithServer==false {
                    PageReviewRequestView(hint:hint,thread:chat.threadId,message:message.id,connectionID:session.connection?.id,revision:session.clientRevision,stream:session.pairedReadStreamEpoch)
                    .id("\(message.id):\(hint.doc ?? ""):\(hint.rev):\(session.clientRevision):\(session.pairedReadStreamEpoch)")
                    PageReviewRequestView(hint:hint,thread:chat.threadId,message:message.id,connectionID:session.connection?.id,revision:session.clientRevision,stream:session.pairedReadStreamEpoch,publishing:true)
                    .id("private:\(message.id):\(hint.doc ?? ""):\(hint.rev):\(session.clientRevision):\(session.pairedReadStreamEpoch)")
                }
            }

            if session.isMobileAccount, message.needsComputerHelp {
                ComputerHelp().id(message.id)
            }

            if let comm = message.comm {
                Label(message.tool?.name ?? "Messaged \(comm.withName)", systemImage: "arrow.up.right.bubble")
                    .font(CompanionType.detail)
                    .foregroundStyle(Color.secondary)
            }

            if let reactions = message.reactions, !reactions.isEmpty {
                HStack(spacing: 6) {
                    ForEach(reactionGroups(reactions), id: \.emoji) { group in
                        Button("\(group.emoji) \(group.count)") {
                            Haptics.selection()
                            Task { await session.react(to: message, in: chat.threadId, emoji: group.emoji) }
                        }
                        .font(CompanionType.detail)
                        .buttonStyle(.bordered)
                        .buttonBorderShape(.capsule)
                        .tint(group.mine ? Color.accentColor : Color.secondary)
                    }
                }
            }

            if versions.count > 1, let index = versions.firstIndex(where: { $0.id == message.id }),
               case let .bot(bot) = chat {
                HStack(spacing: 8) {
                    Button {
                        Task { await session.switchVersion(to: versions[index - 1], for: bot) }
                    } label: { Image(systemName: "chevron.left") }
                    .disabled(index == 0 || bot.busy == true)
                    Text("\(index + 1) of \(versions.count)")
                    Button {
                        Task { await session.switchVersion(to: versions[index + 1], for: bot) }
                    } label: { Image(systemName: "chevron.right") }
                    .disabled(index + 1 >= versions.count || bot.busy == true)
                }
                .font(CompanionType.detail.weight(.medium))
                .foregroundStyle(Color.secondary)
            }
        }
        .contextMenu {
            if !session.isMobileAccount {
                ForEach(Self.reactionChoices, id: \.self) { emoji in
                    Button(emoji) {
                        Haptics.selection()
                        Task { await session.react(to: message, in: chat.threadId, emoji: emoji) }
                    }
                }
            }
            let visibleText = message.selectableText
            if !visibleText.isEmpty {
                Divider()
                Button("Copy", systemImage: "doc.on.doc") {
                    PlatformBridge.copyToPasteboard(visibleText)
                }
                Button("Select Text", systemImage: "selection.pin.in.out") {
                    selectText(visibleText)
                }
            }
            if session.allowsAI, !session.isMobileAccount,
               message.role == .user, message.publishedPage == nil,
               message.kind == .text,
               attachedContent.attachments.isEmpty,
               message.pointed?.contains(where: { $0.appId.isEmpty }) != true,
               case let .bot(bot) = chat {
                Divider()
                Button("Edit and retry", systemImage: "pencil") {
                    editingText = message.text ?? ""
                    showingEdit = true
                }
                .disabled(bot.busy == true)
            }
        }
        .alert("Edit and retry", isPresented: $showingEdit) {
            TextField("Message", text: $editingText)
            Button("Cancel", role: .cancel) {}
            if case let .bot(bot) = chat {
                Button("Send") {
                    let text = editingText.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !text.isEmpty else { return }
                    Task { await session.edit(message, for: bot, text: text) }
                }
            }
        } message: {
            Text("This creates a new version and continues from there.")
        }
    }

    @ViewBuilder
    private var content: some View {
        switch message.kind {
        case .text:
            if message.role == .bot, let block = message.draftBlock {
                let directBotId: String? = {
                    if case let .bot(bot) = chat { return bot.id }
                    return nil
                }()
                let canEdit = block.editable(by: directBotId, pairedAndLive: session.canSaveDraftBlock) &&
                    session.permitsDraftEdit(threadId: chat.threadId, messageId: message.id, botId: block.botId)
                let scope = DraftBlockRequestScope(connectionID: session.connection?.id, revision: session.clientRevision, streamEpoch: session.pairedReadStreamEpoch)
                let guardedInsert: ((String) -> Void)? = canEdit && useDraftText != nil ? { text in
                    guard let id = scope.connectionID, let stream = scope.streamEpoch,
                          session.isCurrentPairedReadScope(connectionID: id, revision: scope.revision, streamEpoch: stream),
                          session.permitsDraftEdit(threadId: chat.threadId, messageId: message.id, botId: block.botId) else { return }
                    useDraftText?(text)
                } : nil
                NativeDraftBlockCard(block: block, canEdit: canEdit, useText: guardedInsert) { text in
                    try await session.saveDraftBlock(threadId: chat.threadId, messageId: message.id, botId: block.botId, text: text, scope: scope, baseEditedAt: block.editedAt)
                }
                .id(session.draftBlockEditorIdentity)
            } else if message.role == .user, (message.text ?? "").isEmpty,
               let labels = message.pointed?.filter({ $0.appId.isEmpty && !$0.label.isEmpty }), !labels.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(labels.enumerated()), id: \.offset) { _, item in
                        Label { Text(verbatim: item.label) } icon: { Image(systemName: "text.bubble") }
                            .font(CompanionType.content)
                    }
                }
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 16).fill(Color.secondary.opacity(0.14)))
            } else {
                TextBubble(message: message, chat: chat, tailed: endsRun, openLink: openLink)
            }
        case .options:
            CardView(chat: chat, message: message)
        case .secret:
            if let secret = message.secret {
                CredentialRequestCardView(chat: chat, message: message, secret: secret)
            } else if let text = message.text, !text.isEmpty {
                TextBubble(message: message, chat: chat, tailed: endsRun, openLink: openLink)
            }
        case .digest:
            if let summary = message.digest {
                HStack(spacing: 6) {
                    Image(systemName: "list.clipboard").accessibilityHidden(true)
                    if let ms = summary.durationMs {
                        Text("Worked for \(Duration.milliseconds(ms).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .abbreviated).locale(locale)))")
                    }
                    if let calls = summary.toolCalls {
                        Text("Tool calls: \(calls)")
                    } else if summary.hasActivity {
                        Text("Turn activity")
                    }
                }
                .font(CompanionType.detail)
                .foregroundStyle(.secondary)
                .accessibilityElement(children: .combine)
            }
        case .activity:
            ActivityChip(tool: message.tool, threadRef: message.threadRef, openThread: openThread)
        case .screen:
            ScreenShot(threadId: chat.threadId, message: message)
        case .app, .unknown:
            if let text = message.text, !text.isEmpty {
                TextBubble(message: message, chat: chat, tailed: endsRun, openLink: openLink)
            }
        }
    }

    private func reactionGroups(_ reactions: [Reaction]) -> [(emoji: String, count: Int, mine: Bool)] {
        Dictionary(grouping: reactions, by: \.emoji)
            .map { (emoji: $0.key, count: $0.value.count, mine: $0.value.contains { $0.by == "user" }) }
            .sorted { $0.emoji < $1.emoji }
    }
}

private final class ShareFile: Identifiable, Sendable {
    let url: URL
    init(url: URL) { self.url = url }
    deinit { ChatExportFiles.remove(url) }
}

struct SelectableText: Identifiable {
    let id = UUID()
    let text: String
}

private struct ActivityShareSheet: UIViewControllerRepresentable {
    let file: ShareFile

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: [file.url], applicationActivities: nil)
        controller.completionWithItemsHandler = { [file] _, _, _, _ in ChatExportFiles.remove(file.url) }
        return controller
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

struct TextBubble: View {
    @AppStorage("reading.width") private var readingWidth = ReadingWidth.standard
    let message: Message
    let chat: Chat
    var tailed = true
    let openLink: (URL, Message) -> OpenURLAction.Result

    private var attachedContent: AttachedMessageContent {
        let text = message.text ?? ""
        if message.role == .user, case let .room(room) = chat, room.councilAvailable == true {
            return AttachedMessageContent.parse(RoomCouncilMode.question(text))
        }
        return AttachedMessageContent.parse(text)
    }

    private var parsedDiff: (filename: String, diff: String)? {
        guard message.role != .user, let source = message.text else { return nil }
        let text = source.trimmingCharacters(in: .whitespacesAndNewlines)
        let diff: String
        if text.hasPrefix("```diff"), text.hasSuffix("```") {
            diff = String(text.dropFirst("```diff".count).dropLast(3))
                .trimmingCharacters(in: .whitespacesAndNewlines)
        } else if text.hasPrefix("diff --git ") {
            diff = text
        } else {
            return nil
        }
        let firstLine = diff.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? ""
        let filename = firstLine.split(separator: " ").last.map(String.init)?
            .replacingOccurrences(of: "b/", with: "") ?? "Git patch"
        return (filename, diff)
    }

    private var parsedTable: (headers: [String], rows: [[String]])? {
        guard message.role != .user, let source = message.text else { return nil }
        let lines = source.components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        guard lines.count >= 3, lines.allSatisfy({ $0.hasPrefix("|") && $0.hasSuffix("|") }) else {
            return nil
        }
        let headers = Self.tableCells(lines[0])
        let separators = Self.tableCells(lines[1])
        guard !headers.isEmpty, separators.count == headers.count,
              separators.allSatisfy(Self.isTableSeparator) else { return nil }
        let rows = lines.dropFirst(2).map(Self.tableCells)
        guard rows.allSatisfy({ $0.count == headers.count }) else { return nil }
        return (headers, rows)
    }

    private static func tableCells(_ line: String) -> [String] {
        var body = line
        if body.first == "|" { body.removeFirst() }
        if body.last == "|" { body.removeLast() }

        var cells: [String] = []
        var cell = ""
        var escaped = false
        for character in body {
            if escaped {
                if character == "|" {
                    cell.append(character)
                } else {
                    cell.append("\\")
                    cell.append(character)
                }
                escaped = false
            } else if character == "\\" {
                escaped = true
            } else if character == "|" {
                cells.append(cell.trimmingCharacters(in: .whitespaces))
                cell = ""
            } else {
                cell.append(character)
            }
        }
        if escaped { cell.append("\\") }
        cells.append(cell.trimmingCharacters(in: .whitespaces))
        return cells
    }

    private static func isTableSeparator(_ cell: String) -> Bool {
        let compact = cell.replacingOccurrences(of: " ", with: "")
        let core = compact.trimmingCharacters(in: CharacterSet(charactersIn: ":"))
        return core.count >= 3 && core.allSatisfy { $0 == "-" }
    }

    var body: some View {
        let mine = message.role == .user
        let customCard = parsedDiff != nil || parsedTable != nil
        let speaker = message.from
        HStack(alignment: .bottom, spacing: 0) {
            if mine { Spacer(minLength: readingWidth.gap(56)) }

            VStack(alignment: .leading, spacing: 4) {
                if let speaker, !mine {
                    Text(speaker.name)
                        .font(CompanionType.detail.weight(.semibold))
                        .foregroundStyle(MausPalette.color(speaker.color))
                }
                if let diff = parsedDiff {
                    GitPRDiffCardView(filename: diff.filename, diffText: diff.diff)
                } else if let table = parsedTable {
                    SQLResultTableView(columns: table.headers, rows: table.rows)
                } else if mine {
                    let shared = attachedContent
                    ForEach(Array(shared.attachments.enumerated()), id: \.offset) { _, attachment in
                        TranscriptAttachmentView(
                            attachment: attachment,
                            threadId: chat.threadId,
                            messageId: message.id
                        )
                    }
                    if !shared.text.isEmpty {
                        Text(shared.text)
                            .font(CompanionType.content)
                            .foregroundStyle(BubbleColor.mineText)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                } else {
                    MarkdownText(source: message.text ?? "") { url in
                        openLink(url, message)
                    }
                        .foregroundStyle(Color.primary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if mine, message.steered == true {
                    Text("sent mid-turn")
                        .font(.system(size: 11))
                        .foregroundStyle(BubbleColor.mineText.opacity(0.72))
                }
            }
            .padding(customCard ? EdgeInsets() : CompanionLayout.bubbleInset)
            .background(
                Group {
                    if !customCard {
                        SpeechBubble(tail: tailed ? (mine ? .trailing : .leading) : .none)
                            .fill(mine ? BubbleColor.mine : BubbleColor.theirs)
                    }
                }
            )
            .padding(.bottom, !customCard && tailed ? SpeechBubble.tailDrop() : 0)

            if !mine { Spacer(minLength: readingWidth.gap(44)) }
        }
    }
}

struct ActivityChip: View {
    let tool: ToolActivity?
    var threadRef: ThreadRef? = nil
    var openThread: ((ThreadRef) -> Void)? = nil

    var body: some View {
        if let tool {
            let receipt = SkillExecutionReceiptView(
                skillName: tool.name,
                status: tool.ok.map { $0 ? "success" : "error" } ?? "running"
            )
            .padding(.leading, 2)

            if let threadRef, let openThread {
                Button {
                    Haptics.selection()
                    openThread(threadRef)
                } label: {
                    receipt.allowsHitTesting(false)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tool.name)
                .accessibilityHint("Opens the thread")
            } else {
                receipt
            }
        }
    }
}

/// A credential entered here is encrypted for the exact computer whose
/// public key was pinned by the pairing QR. Password AutoFill remains
/// provider-neutral: Apple Passwords works without another subscription,
/// while 1Password, Bitwarden and other enabled providers work as usual.
struct CredentialRequestCardView: View {
    let chat: Chat
    let message: Message
    let secret: SecretRequestCardData
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase
    @State private var value = ""
    @State private var fieldID = UUID()
    @State private var preparedSubmission: PreparedPhoneCredential?
    @State private var submissionTask: Task<Void, Never>?
    @State private var activeSubmissionID: UUID?
    @State private var submitting = false
    @State private var submitted = false
    @State private var submissionError: String?

    private struct RequestIdentity: Equatable {
        let connectionID: String?
        let botID: String?
        let threadID: String
        let messageID: String
        let target: String?
        let requestKey: String?
    }

    private var tint: Color { MausPalette.color(message.from?.color ?? chat.color) }
    private var requester: String { message.from?.name ?? chat.name }
    private var label: String { visible(secret.label) ?? "API credential" }
    private var accessibilityStatus: Text {
        if secret.provided == true {
            return secret.resumed == true
            ? Text("Saved securely. The task resumed.")
            : Text("Saved securely on your computer.")
        }
        if secret.dismissed == true { return Text("Not provided.") }
        if submitted { return Text("Encrypted and sent to your computer.") }
        if canEnterOnPhone { return Text("Enter it securely on this phone.") }
        if !hasSecurePairing { return Text("Pair again by QR code, or finish on your computer.") }
        return Text("Use secure phone access or Tailscale, or finish on your computer.")
    }

    private func visible(_ value: String?) -> String? {
        let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }

    private var helpURL: URL? {
        guard let raw = secret.helpUrl,
              let url = URL(string: raw),
              url.scheme?.lowercased() == "https",
              url.host != nil,
              url.user == nil,
              url.password == nil
        else { return nil }
        return url
    }

    private var hasSecurePairing: Bool {
        guard secret.isPending,
              visible(secret.target) != nil,
              visible(secret.requestKey) != nil,
              let connection = session.connection
        else { return false }
        return connection.secretPublicKey != nil && connection.companionDeviceId != nil
    }

    private var hasProtectedTransport: Bool {
        session.phoneCredentialTransportIsProtected
    }

    private var canEnterOnPhone: Bool { hasSecurePairing && hasProtectedTransport }

    private var placeholder: String { visible(secret.placeholder) ?? label }

    private var canSubmit: Bool {
        guard canEnterOnPhone, !submitting, !submitted else { return false }
        return preparedSubmission != nil
            || !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var requestIdentity: RequestIdentity {
        let botID: String?
        switch chat {
        case let .bot(bot): botID = bot.id
        case .room: botID = message.from?.botId
        }
        return RequestIdentity(
            connectionID: session.connection?.id,
            botID: botID,
            threadID: chat.threadId,
            messageID: message.id,
            target: secret.target,
            requestKey: secret.requestKey
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 11) {
                Image(systemName: "key.fill")
                    .font(CompanionType.title)
                    .foregroundStyle(tint)
                    .frame(width: 38, height: 38)
                    .background(tint.opacity(0.13), in: RoundedRectangle(cornerRadius: 11, style: .continuous))

                VStack(alignment: .leading, spacing: 3) {
                    Text(label)
                        .font(.system(size: 16, weight: .semibold))
                    Text("Requested by \(requester)")
                        .font(.system(size: 12.5))
                        .foregroundStyle(Color.secondary)
                }
                Spacer(minLength: 0)
            }

            if let description = visible(secret.description) {
                Text(description)
                    .font(.system(size: 14.5))
                    .foregroundStyle(Color.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if secret.provided == true {
                VStack(alignment: .leading, spacing: 8) {
                    Label(
                        secret.resumed == true ? "Saved securely. The task resumed." : "Saved securely on your computer.",
                        systemImage: "checkmark.shield.fill"
                    )
                    .foregroundStyle(.green)

                    if secret.resumed != true, let preparedSubmission {
                        Button(action: { send(preparedSubmission) }) {
                            HStack(spacing: 7) {
                                if submitting { ProgressView() }
                                Image(systemName: "arrow.clockwise")
                                Text(submitting ? "Resuming…" : "Try resuming the task")
                            }
                            .font(CompanionType.detail.weight(.semibold))
                        }
                        .disabled(submitting || !hasProtectedTransport)
                    }
                }
            } else if secret.dismissed == true {
                Label("Not provided", systemImage: "xmark.circle")
                    .foregroundStyle(Color.secondary)
            } else if submitted {
                Label("Encrypted and saved on your computer", systemImage: "checkmark.shield.fill")
                    .foregroundStyle(.green)
            } else if canEnterOnPhone {
                VStack(alignment: .leading, spacing: 5) {
                    Label("Enter securely on this phone", systemImage: "lock.shield.fill")
                        .font(CompanionType.content.weight(.semibold))
                        .foregroundStyle(tint)

                    if preparedSubmission == nil {
                        SecureField(placeholder, text: $value)
                            .id(fieldID)
                            .textContentType(.password)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .privacySensitive()
                            .disabled(submitting)
                            .submitLabel(.done)
                            .onSubmit { submit() }
                            .padding(.horizontal, 12)
                            .frame(minHeight: 44)
                            .background(
                                Color.secondary.opacity(0.1),
                                in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                            )
                            .accessibilityLabel(label)
                    } else {
                        Label(
                            submitting ? "Encrypted and saving…" : "Encrypted and ready to retry",
                            systemImage: "lock.fill"
                        )
                        .font(CompanionType.detail)
                        .foregroundStyle(Color.secondary)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .padding(.horizontal, 12)
                        .background(
                            Color.secondary.opacity(0.1),
                            in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                        )
                    }

                    Button(action: submit) {
                        HStack(spacing: 7) {
                            if submitting { ProgressView().tint(.white) }
                            Image(systemName: "lock.fill")
                            Text(
                                submitting
                                    ? "Saving securely…"
                                    : preparedSubmission == nil ? "Save securely" : "Try again securely"
                            )
                        }
                        .font(CompanionType.content.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 42)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(tint)
                    .disabled(!canSubmit)

                    if preparedSubmission != nil, !submitting, submissionError != nil {
                        Button("Enter a different value") {
                            discardPreparedSubmission()
                        }
                        .font(CompanionType.detail.weight(.medium))
                    }

                    Text("Use Apple Passwords, 1Password, Bitwarden, or paste. The value is encrypted for your computer and never added to chat.")
                        .font(CompanionType.detail)
                        .foregroundStyle(Color.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            } else if !hasSecurePairing {
                VStack(alignment: .leading, spacing: 5) {
                    Label("Pair again to enter here", systemImage: "qrcode")
                        .font(CompanionType.content.weight(.semibold))
                        .foregroundStyle(tint)
                    Text("This pairing predates secure phone entry. Scan a fresh QR from StartupBot, or finish this request on your computer.")
                        .font(CompanionType.detail)
                        .foregroundStyle(Color.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            } else {
                VStack(alignment: .leading, spacing: 5) {
                    Label("Secure connection required", systemImage: "lock.shield.fill")
                        .font(CompanionType.content.weight(.semibold))
                        .foregroundStyle(tint)
                    Text("Switch to Secure phone access (HTTPS) or Tailscale, then try again. You can still finish this request on your computer.")
                        .font(CompanionType.detail)
                        .foregroundStyle(Color.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            }

            if let submissionError = visible(submissionError) {
                Label(submissionError, systemImage: "exclamationmark.triangle.fill")
                    .font(.system(size: 12.5))
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let error = visible(secret.error) {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.system(size: 12.5))
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let helpURL {
                Link(destination: helpURL) {
                    Label("Where to get this key", systemImage: "arrow.up.right")
                        .font(CompanionType.detail.weight(.medium))
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(Color.secondary.opacity(0.09))
        )
        .overlay {
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(secret.isPending ? tint.opacity(0.65) : Color.clear, lineWidth: 1.25)
        }
        .accessibilityElement(children: canEnterOnPhone ? .contain : .combine)
        .accessibilityLabel("\(label). \(accessibilityStatus)")
        .onAppear {
            preparedSubmission = session.preparedCredential(
                chat: chat,
                message: message,
                secret: secret
            )
        }
        .onChange(of: requestIdentity) { _, _ in
            resetSensitiveState(clearPrepared: true)
            preparedSubmission = session.preparedCredential(
                chat: chat,
                message: message,
                secret: secret
            )
            submitted = false
        }
        .onChange(of: session.credentialEntryResetGeneration) { _, _ in
            suspendSensitiveEntry()
        }
        .onChange(of: session.status) { _, status in
            if status != .live { suspendSensitiveEntry() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { suspendSensitiveEntry() }
        }
        .onDisappear {
            clearPlaintext()
            submissionError = nil
        }
    }

    private func submit() {
        guard canSubmit else { return }
        submissionError = nil
        if let preparedSubmission {
            send(preparedSubmission)
            return
        }

        do {
            // Encryption happens synchronously. No task closure ever captures
            // the cleartext, and the native field is replaced immediately.
            let prepared = try session.prepareCredential(
                value,
                chat: chat,
                message: message,
                secret: secret
            )
            clearPlaintext()
            preparedSubmission = prepared
            send(prepared)
        } catch {
            clearPlaintext()
            submissionError = error.localizedDescription
            Haptics.notification(.error)
        }
    }

    private func send(_ prepared: PreparedPhoneCredential) {
        submissionTask?.cancel()
        let submissionID = UUID()
        activeSubmissionID = submissionID
        submissionError = nil
        submitting = true

        submissionTask = Task { @MainActor in
            do {
                try await session.provideCredential(prepared)
                guard !Task.isCancelled, activeSubmissionID == submissionID else { return }
                submitted = true
                Haptics.success()
            } catch {
                guard !Task.isCancelled, activeSubmissionID == submissionID else { return }
                // Retry retains ciphertext only; cleartext credential input must already be discarded.
                submissionError = error.localizedDescription
                Haptics.notification(.error)
            }

            guard activeSubmissionID == submissionID else { return }
            activeSubmissionID = nil
            submissionTask = nil
            submitting = false
        }
    }

    private func clearPlaintext() {
        value.removeAll(keepingCapacity: false)
        fieldID = UUID()
    }

    private func suspendSensitiveEntry() {
        clearPlaintext()
        activeSubmissionID = nil
        submissionTask?.cancel()
        submissionTask = nil
        submitting = false
        submissionError = nil
        // Keep an already-encrypted envelope. If the request reached the
        // computer before iOS suspended it, foreground Retry must send the
        // exact same operation instead of generating fresh HPKE randomness.
    }

    private func resetSensitiveState(clearPrepared: Bool) {
        suspendSensitiveEntry()
        if clearPrepared, let preparedSubmission {
            session.discardPreparedCredential(preparedSubmission)
            self.preparedSubmission = nil
        }
    }

    private func discardPreparedSubmission() {
        resetSensitiveState(clearPrepared: true)
        submitted = false
    }

}

struct TransferOptions: View {
    let options: [String]
    let tint: Color
    let choose: (String) -> Void

    var body: some View {
        VStack(spacing: 8) {
            ForEach(options, id: \.self) { option in
                Button { choose(option) } label: {
                    Text(verbatim: option)
                        .font(CompanionType.content.weight(.semibold))
                        .lineLimit(nil)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 10)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .foregroundStyle(OptionCard.isRefusal(option) ? Color.primary : .white)
                        .background(OptionCard.isRefusal(option) ? Color.secondary.opacity(0.18) : tint,
                                    in: RoundedRectangle(cornerRadius: 12))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }
}

struct CardView: View {
    let chat: Chat
    let message: Message
    @EnvironmentObject private var session: Session
    @State private var answering = false

    private var allowChoice: String? {
        guard let options = message.card?.options else { return nil }
        return options.first { $0.caseInsensitiveCompare("Allow") == .orderedSame }
            ?? options.first { !Self.isRefusal($0) }
    }

    private static func isRefusal(_ option: String) -> Bool { OptionCard.isRefusal(option) }

    private var tint: Color { MausPalette.color(chat.color) }

    private var disclosure: Text {
        let route: ModelSelection?
        if case let .bot(bot) = chat {
            route = bot.tasks?.first(where: { $0.threadId == chat.threadId })?.modelSelection
        } else {
            route = nil
        }
        if session.isMobileAccount { return ProductPrivacyCopy.chatDisclosure(recipient: route?.accountRecipient) }
        let recipient = route.flatMap { session.pairedRecipients[$0.instanceId]?[$0.model] }
        return ProductPrivacyCopy.sendDisclosure(recipient: recipient)
    }

    var body: some View {
        if let card = message.card {
            let key = QuestionSelections.Key(revision: session.clientRevision, thread: chat.threadId, message: message.id, at: message.at)
            VStack(alignment: .leading, spacing: 10) {
                if card.isPending {
                    Label("\(chat.name) is waiting on you", systemImage: "hand.raised.fill")
                        .font(CompanionType.detail.weight(.semibold))
                        .foregroundStyle(Color.primary)
                        .accessibilityIdentifier("pending-card-heading")
                }
                Text(card.title)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Color.primary)
                    .fixedSize(horizontal: false, vertical: true)
                if let source = card.transferSource {
                    Text(verbatim: source)
                        .lineLimit(nil)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(10)
                        .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
                }
                if !card.subtitle.isEmpty {
                    Text(card.subtitle)
                        .font(CompanionType.content)
                        .foregroundStyle(Color.secondary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }

                if let skill = card.skillRequest {
                    if let preview = skill.preview, let sha256 = skill.reviewedSha256 {
                        VStack(alignment: .leading, spacing: 7) {
                            HStack {
                                Text("Review the complete SKILL.md")
                                    .font(CompanionType.detail.weight(.semibold))
                                Spacer()
                                Text("sha256 \(String(sha256.prefix(8)))")
                                    .font(.system(size: 10, design: .monospaced))
                                    .foregroundStyle(Color.secondary)
                            }
                            Text(skill.source.map { LocalizedStringKey("Source: \($0)") } ?? "Source: unknown")
                                .font(.system(size: 11))
                                .foregroundStyle(Color.secondary)
                                .textSelection(.enabled)
                            ScrollView(.vertical) {
                                Text(preview)
                                    .font(.system(size: 12, design: .monospaced))
                                    .foregroundStyle(Color.primary)
                                    .textSelection(.enabled)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .frame(maxHeight: 220)
                            .padding(10)
                            .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
                            ForEach(skill.references ?? [], id: \.path) { file in
                                Text(file.path)
                                    .font(.system(size: 11, design: .monospaced))
                                    .textSelection(.enabled)
                                ScrollView(.vertical) {
                                    Text(file.content)
                                        .font(.system(size: 12, design: .monospaced))
                                        .textSelection(.enabled)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                }
                                .frame(maxHeight: 220)
                                .padding(10)
                                .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
                            }
                        }
                    } else {
                        Label(
                            "This proposal was created by an older build and cannot be safely applied. Deny it and ask the bot to create it again.",
                            systemImage: "exclamationmark.shield"
                        )
                        .font(CompanionType.detail)
                        .foregroundStyle(.orange)
                    }
                }

                if let held = card.held {
                    Label(held, systemImage: "exclamationmark.shield")
                        .font(CompanionType.detail)
                        .foregroundStyle(.orange)
                }

                if card.isPending {
                    if let request = card.questionRequest {
                        StructuredQuestionCardView(chat: chat, card: card, request: request, key: key, disclosure: disclosure)
                    } else if !card.isPermission && !session.allowsAI {
                        let revision = session.clientRevision
                        disclosure.font(CompanionType.detail).foregroundStyle(Color.primary)
                        Button {
                            session.allowAI(true, for: revision)
                        } label: {
                            ProductPrivacyCopy.sharing
                        }
                        .buttonStyle(.bordered)
                    } else if card.transferSource != nil {
                        TransferOptions(options: card.options, tint: tint) { option in
                            guard !answering else { return }
                            Haptics.selection()
                            answering = true
                            Task {
                                await session.answer(chat: chat, card: card, choice: option)
                                answering = false
                            }
                        }
                        .disabled(answering)
                    } else {
                    HStack(spacing: 8) {
                        ForEach(card.options, id: \.self) { option in
                            Button {
                                Haptics.selection()
                                answering = true
                                Task {
                                    await session.answer(chat: chat, card: card, choice: option)
                                    answering = false
                                }
                            } label: {
                                Text(option)
                                    .font(CompanionType.content.weight(.semibold))
                                    .foregroundStyle(Self.isRefusal(option) ? Color.primary : .white)
                                    .frame(maxWidth: .infinity)
                                    .frame(height: 40)
                                    .background(
                                        Capsule().fill(Self.isRefusal(option) ? Color.secondary.opacity(0.18) : tint)
                                    )
                            }
                            .buttonStyle(.plain)
                            .disabled(
                                answering ||
                                    (card.skillRequest != nil && !Self.isRefusal(option) &&
                                        card.skillRequest?.reviewedSha256 == nil)
                            )
                        }
                    }
                    .padding(.top, 2)

                    // The grant key comes from the card. The phone never
                    // derives its own, so it cannot permit something subtly
                    // wider than the computer would have. The same goes for
                    // the answer: it is one of the options the card offered,
                    // never a string invented here.
                    if card.isPermission, card.allowKey != nil, let allow = allowChoice, case .bot = chat {
                        Button("Always allow this tool") {
                            Haptics.selection()
                            answering = true
                            Task {
                                await session.answer(
                                    chat: chat,
                                    card: card,
                                    choice: allow,
                                    rememberingPermission: true
                                )
                                answering = false
                            }
                        }
                        .font(CompanionType.detail)
                        .foregroundStyle(Color.secondary)
                        .frame(maxWidth: .infinity)
                        .disabled(answering)
                    }
                    }
                } else if let answered = card.answered {
                    Label(QuestionAnswerForm.display(card.answeredText ?? answered), systemImage: "checkmark.circle")
                        .font(CompanionType.content)
                        .foregroundStyle(Color.secondary)
                }
            }
            .onChange(of: card.isPending && card.questionRequest != nil, initial: true) {
                if !card.isPending || card.questionRequest == nil { session.questionSelections.clear(key) }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(card.isPending ? tint.opacity(0.12) : Color.secondary.opacity(0.13))
            )
            .overlay {
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .strokeBorder(card.isPending ? tint : .clear, lineWidth: 1.5)
            }
        }
    }
}

struct ScreenShot: View {
    let threadId: String
    let message: Message
    @EnvironmentObject private var session: Session
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            } else {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(Color.secondary.opacity(0.13))
                    .frame(height: 160)
                    .overlay { ProgressView() }
            }
        }
        .task {
            guard image == nil else { return }
            let data: Data?
            if let inline = message.png, let decoded = Data(base64Encoded: inline) {
                data = decoded
            } else if message.hasImage == true {
                data = await session.image(threadId: threadId, messageId: message.id)
            } else {
                data = nil
            }
            image = data.flatMap(UIImage.init(data:))
        }
    }
}

struct StreamingBubble: View {
    @AppStorage("reading.width") private var readingWidth = ReadingWidth.standard
    let text: String?
    let reasoning: String?
    var color: String = "blue"

    var body: some View {
        HStack(alignment: .bottom, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                if let reasoning, !reasoning.isEmpty, text?.isEmpty != false {
                    AgentThoughtChamberView(
                        reasoning: String(reasoning.suffix(2_000)),
                        botName: "Bot",
                        mascotColor: MausPalette.color(color),
                        isStreaming: true
                    )
                }
                if let text, !text.isEmpty {
                    MarkdownText(source: text, caret: true)
                        .foregroundStyle(Color.primary)
                }
            }
            .padding(CompanionLayout.bubbleInset)
            .background(SpeechBubble(tail: .leading).fill(BubbleColor.theirs))
            .padding(.bottom, SpeechBubble.tailDrop())
            Spacer(minLength: readingWidth.gap(44))
        }
    }
}
