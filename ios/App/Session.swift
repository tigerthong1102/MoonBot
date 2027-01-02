// Modified for StartupBot; original copyright and license retained.
import Foundation
import OSLog
import SwiftUI
import CompanionCore
import UserNotifications
import UIKit

private let log = Logger(subsystem: "ai.startupbot.companion", category: "stream")

private final class CachedAttachmentDownload: NSObject {
    let value: DownloadedFile

    init(_ value: DownloadedFile) {
        self.value = value
    }
}

/// An immutable, ciphertext-only credential write prepared on the main
/// actor before any asynchronous work begins. HPKE uses fresh randomness for
/// every seal, so retries must reuse this exact value rather than encrypting
/// the same credential again after an ambiguous network failure.
struct PreparedPhoneCredential: Equatable, Sendable {
    fileprivate let requestIdentity: String
    fileprivate let connectionID: String
    fileprivate let botID: String
    fileprivate let messageID: String
    fileprivate let envelope: PhoneSecretEnvelope
}

struct NativeFileReviewScope: Hashable, Sendable {
    let target: NativeFileReviewTarget
    let connectionId: String
    let revision: UUID
    let streamEpoch: UInt64
}

struct InstalledSkillsScope: Hashable, Sendable {
    let botId: String
    let connectionId: String
    let revision: UUID
    let streamEpoch: UInt64
}

@MainActor
final class Session: ObservableObject {
    enum Status: Equatable {
        case unpaired
        case connecting
        case live
        /// The token stopped working — revoked on the computer, most likely.
        case unauthorized
        case offline(String)
    }

    @Published private(set) var state = CompanionState()
    @Published private(set) var loadingWork: [String] = []
    private var needsSnapshot = false
    @Published private(set) var connection: Connection?
    @Published private(set) var connections: [Connection] = []
    var isMobileAccount: Bool { connection?.serverEnvironmentId?.hasPrefix("startupbot-mobile:") == true }
    var hasSavedComputer: Bool {
        connections.contains { $0.serverEnvironmentId?.hasPrefix("startupbot-mobile:") != true }
    }
    var canAdminister: Bool { connection?.canAdminister ?? false }
    @Published private(set) var workspaceLiveRevision = UUID()
    // A chat snapshot may restore .live without proving that the event stream greeted us.
    @Published private var workspaceAccessSuspended = true

    private func suspendWorkspaceAccess() {
        guard status == .live, !workspaceAccessSuspended else { return }
        workspaceAccessSuspended = true
        workspaceLiveRevision = UUID()
        pendingConnectorAuthorization = nil
    }

    @Published private(set) var accountWorkspaceHistoryRevision = UUID() {
        didSet { clearPaidDrafts() }
    }
    @Published var mobilePlusDraft: MobilePlusDraft?

    @Published private var paidEditors: [UUID: AccountWorkspaceIdentity] = [:]

    func setPaidEditor(_ id: UUID, owner: AccountWorkspaceIdentity, dirty: Bool) {
        if dirty {
            guard owner == accountWorkspaceIdentity, paidEditors[id] != owner else { return }
            paidEditors[id] = owner
        } else if paidEditors[id] == owner {
            paidEditors.removeValue(forKey: id)
        }
    }

    // SwiftUI keeps the hidden editor alive on the Privacy screen. Retaining its contents here would duplicate private data.
    private struct PlanEditor {
        weak var verification: PlanVerification?
        let owner: AccountWorkspaceIdentity
    }
    private var planEditors: [PlanEditor] = []

    func trackPlanEditor(_ verification: PlanVerification, owner: AccountWorkspaceIdentity) {
        guard owner == accountWorkspaceIdentity else { return }
        planEditors.removeAll { $0.verification == nil || $0.verification === verification }
        planEditors.append(PlanEditor(verification: verification, owner: owner))
    }

    private func clearPaidDrafts() {
        planEditors.removeAll()
        if mobilePlusDraft != nil { mobilePlusDraft = nil }
        if !paidEditors.isEmpty { paidEditors.removeAll() }
    }

    var hasUnsavedPaidChanges: Bool {
        if mobilePlusDraft?.hasUnsentContent == true { return true }
        guard let owner = accountWorkspaceIdentity else { return false }
        return paidEditors.values.contains(owner) || planEditors.contains {
            $0.owner == owner && $0.verification?.editor.hasWork == true
        }
    }

    func hasUnsavedHomeChanges(text: String, provider: ProviderHome) -> Bool {
        !text.isEmpty || hasUnsavedPaidChanges || provider.hasUnsavedChanges(in: providerHomeScope)
    }

    private var rosterGeneration: (client: UUID, generation: Int)?

    func verifyRosterGeneration(_ generation: Int?, scope: AccountWorkspaceScope) throws {
        guard scope == accountWorkspaceScope else { throw CancellationError() }
        let prior = rosterGeneration.flatMap { $0.client == clientRevision ? $0.generation : nil }
        guard let generation else {
            if prior != nil { throw CancellationError() }
            return
        }
        guard generation >= (prior ?? 0) else { throw CancellationError() }
        rosterGeneration = (clientRevision, generation)
        if let prior, generation != prior {
            accountWorkspaceHistoryRevision = UUID()
        }
    }
    var accountWorkspaceIdentity: AccountWorkspaceIdentity? {
        guard isMobileAccount, status != .unauthorized, status != .unpaired,
              let connection, let client, client.connection.id == connection.id else { return nil }
        return .init(connectionID: connection.id, clientRevision: clientRevision, historyRevision: accountWorkspaceHistoryRevision)
    }
    var accountWorkspaceScope: AccountWorkspaceScope? {
        guard status == .live, !workspaceAccessSuspended, let identity = accountWorkspaceIdentity else { return nil }
        return .init(identity: identity, liveRevision: workspaceLiveRevision)
    }
    var workspaceResourceScope: WorkspaceResourceScope? {
        guard status == .live, !workspaceAccessSuspended, !isMobileAccount, canAdminister, let connection, connection.mayReadAppsDashboard,
              let client, client.connection.id == connection.id else { return nil }
        return .init(connectionID: connection.id, clientRevision: clientRevision, liveRevision: workspaceLiveRevision)
    }

    @Published private(set) var status: Status = .unpaired {
        didSet {
            if status == .unauthorized || status == .unpaired { clearPaidDrafts() }
            if status != .live { pairedRecipients.removeAll() }
            if status != oldValue { workspaceLiveRevision = UUID() }
            if status != .live && !workspaceAccessSuspended { workspaceAccessSuspended = true }
            cancelAccountOutageCheck()
            if status == .unauthorized {
                if let connection {
                    if isMobileAccount { PhoneBotLooks.shared.forget(connection) }
                    LinkedAIComputer.unlink(connection, from: registry.connections)
                }
                notificationChat = nil
                pendingNotification = nil
                pendingSwitches.removeAll()
                if !isMobileAccount { needsSnapshot = true }
                stopSteeringRead()
                steeringInstanceIds = []
                aiPermission = nil
                savedSharing?.setAllowed(false)
            }
        }
    }
    @Published var actionError: String?
    @Published private(set) var focusedMessageId: String?
    @Published private(set) var notificationAuthorization: UNAuthorizationStatus = .notDetermined
    @Published private(set) var notificationAuthorizationResolved = false
    @Published private(set) var steeringInstanceIds: Set<String> = []
    @Published private(set) var pairedRecipients: [String: [String: String]] = [:]
    @Published private(set) var pairingInvite: PairingInvite?
    /// Pairing can be opened while another computer remains connected. The
    /// working session is only replaced after the new credential commits.
    @Published private(set) var pairingRequested = false
    // Sensitive input must be cleared when the originating runtime disconnects.
    @Published private(set) var credentialEntryResetGeneration = 0

    @Published var notificationComputer: NotificationTarget?
    @Published private(set) var notificationChat: Chat?

    private struct NativeReviewAttempt {
        var id: String
        var count: Int
        var inFlight: Bool
    }
    // Only opaque payload digest/ID/count; no quote, note or file bytes survive the sheet.
    private var nativeReviewAttempts: [String: NativeReviewAttempt] = [:]

    @Published private(set) var clientRevision = UUID()
    @Published private(set) var routineRunStreamEpoch: UUID?

    struct RoutineRunScope: Hashable, Sendable {
        let connectionID: String
        let revision: UUID
        let stream: UUID
    }

    var routineRunScope: RoutineRunScope? {
        guard status == .live, !isMobileAccount, let connection, let stream = routineRunStreamEpoch,
              client?.connection.id == connection.id else { return nil }
        return RoutineRunScope(connectionID: connection.id, revision: clientRevision, stream: stream)
    }
    @Published private(set) var aiPermission: UUID?
    private var sharingRevision = UUID()
    var allowsAI: Bool { aiPermission == clientRevision && client != nil }

    func allowAI(_ allowed: Bool, for revision: UUID) {
        guard revision == clientRevision else { return }
        guard client != nil, !allowed || status != .unauthorized else { return }
        if !allowed { sharingRevision = UUID() }
        aiPermission = allowed ? revision : nil
        savedSharing?.setAllowed(allowed)
    }

    var liveChatRevision: UUID? { status == .live ? workspaceLiveRevision : nil }

    func approveChatSend(for revision: UUID, liveRevision: UUID) -> Bool {
        guard revision == clientRevision, liveRevision == liveChatRevision, !allowsAI else { return false }
        allowAI(true, for: revision)
        return allowsAI
    }

    private struct SharingRevokedBeforeDispatch: Error {}

    func chatAuthorization(for client: CompanionClient, approvedLiveRevision: UUID? = nil) -> @MainActor @Sendable () -> Bool {
        let revision = clientRevision, permission = sharingRevision, generation = runtimeGeneration
        return { [weak self] in
            guard let self else { return false }
            return self.allowsAI && self.sharingRevision == permission && self.clientRevision == revision
                && (approvedLiveRevision == nil || approvedLiveRevision == self.liveChatRevision)
                && self.isCurrent(client, generation: generation)
        }
    }

    private var savedSharing: AccountSharingPreference? {
        guard isMobileAccount, let connection, let origin = connection.baseURL, let token,
              !token.isEmpty, client?.connection.id == connection.id else { return nil }
        return AccountSharingPreference(connection: connection.id, origin: origin.absoluteString, session: token)
    }

    private func restoreAccountSharing() {
        if savedSharing?.allowed == true { aiPermission = clientRevision }
    }
    @Published var iconSync = AccountIconSync()
    var questionSelections = QuestionSelections()
    private var client: CompanionClient? {
        didSet {
            clearPaidDrafts()
            workspaceAccessSuspended = true
            pairedReadStreamLive = false
            pageReviewRequests = .init()
            stopSteeringRead()
            pairedRecipients.removeAll()
            if oldValue?.connection.id != client?.connection.id {
                attachmentSendIDs = .init()
                steeringInstanceIds = []
                notificationChat = nil
            }
            mobileSendIDs = .init()
            focusedMessageId = nil
            nativeReviewAttempts.removeAll()
            routineRunStreamEpoch = nil
            iconSync = AccountIconSync()
            clientRevision = UUID()
            questionSelections = QuestionSelections()
            aiPermission = nil
        }
    }
    private func rejectCurrentSession(_ revision: UUID) {
        guard revision == clientRevision else { return }
        if isMobileAccount, let id = connection?.id {
            stopSnapshotRecovery()
            routineRunStreamEpoch = nil
            streamTask?.cancel()
            LocalChatDrafts.forget(id)
        } else if let id = connection?.id {
            // A rejected companion session must not reconnect with its old token after relaunch.
            stopActiveRuntime()
            preparedPhoneCredentials = preparedPhoneCredentials.filter { $0.value.connectionID != id }
            Keychain.remove(id)
        }
        status = .unauthorized
    }

    func requestIcons(_ revision: UUID, updating snapshot: CompanionClient.AccountAppearance? = nil,
                      home: Bool = false, value: String = "") async throws -> CompanionClient.AccountAppearance {
        let client = try reviewClient(revision)
        guard status == .live else { throw CancellationError() }
        do {
            let result: CompanionClient.AccountAppearance
            if let snapshot {
                result = try await client.saveAppearance(snapshot, home: home, value: value)
                guard result.owner == snapshot.owner else { throw CancellationError() }
            } else {
                result = try await client.readAppearance()
            }
            guard status == .live, revision == clientRevision else { throw CancellationError() }
            return result
        } catch let error as APIError where error.isUnauthorized {
            rejectCurrentSession(revision)
            throw error
        }
    }

    func verifiedDraftScope(thread: String, revision: UUID) async throws -> CompanionClient.DraftScope {
        let client = try reviewClient(revision)
        do {
            let scope = try await client.draftScope(threadId: thread)
            guard revision == clientRevision else { throw CancellationError() }
            return scope
        } catch let error as APIError where error.isUnauthorized {
            rejectCurrentSession(revision)
            throw error
        }
    }

    func reviewClient(_ revision: UUID) throws -> CompanionClient {
        guard !Task.isCancelled, clientRevision == revision, isMobileAccount, let client,
              client.connection.id == connection?.id else { throw CancellationError() }
        return client
    }
    /// Ciphertext-only operations survive navigation and transient
    /// disconnects so a retry cannot accidentally reseal the same value with
    /// a different HPKE operation id. Nothing here is persisted to disk.
    private var preparedPhoneCredentials: [String: PreparedPhoneCredential] = [:]
    var localDrafts: LocalChatDrafts? {
        guard isMobileAccount, let connection, let origin = connection.baseURL, let token, !token.isEmpty else { return nil }
        return LocalChatDrafts(connection: connection.id, origin: origin.absoluteString, session: token)
    }

    /// Retain signed-in access when temporarily offline, while rejecting revoked, missing or replaced sessions.
    var phoneTwinScope: PhoneTwinScope? {
        switch status {
        case .live, .offline: break
        case .unpaired, .connecting, .unauthorized: return nil
        }
        guard isMobileAccount, let connection, let client, client.connection.id == connection.id,
              let token, token.hasPrefix("sb_mobile_"), let owner = PhoneTwinOwner(connection: connection) else { return nil }
        return PhoneTwinScope(owner: owner, clientRevision: clientRevision)
    }

    /// The device token, kept in memory so the client can be rebuilt when the
    /// dial moves to another stored host. The keychain remains the only place
    /// it is persisted.
    private var token: String?
    private var rotation = CandidateRotation(hosts: [])
    private var previewTask: Task<Void, Never>? {
        didSet { retainForFixtureTeardown(oldValue) }
    }
    private var streamingSession: URLSession?
    private var snapshotTask: Task<Void, Never>? {
        didSet { retainForFixtureTeardown(oldValue) }
    }
    private var steeringTask: Task<Void, Never>? {
        didSet { retainForFixtureTeardown(oldValue) }
    }
    private var accountOutageCheck: Task<Void, Never>? {
        didSet { retainForFixtureTeardown(oldValue) }
    }
    @Published private(set) var pageReviewRequests = PageReviewRequests()
    @Published private(set) var pairedReadStreamLive = false
    @Published private(set) var pairedReadStreamEpoch: UInt64 = 0
    private enum SwitchTarget: Equatable {
        case bot(String), room(String)
    }
    private var pendingSwitches: [UUID: SwitchTarget] = [:]
    private func invalidatePairedRead() {
        if !isMobileAccount { suspendWorkspaceAccess() }
        pendingSwitches.removeAll()
        pairedReadStreamLive = false
        pageReviewRequests = .init()
        routineRunStreamEpoch = nil
        nativeReviewAttempts.removeAll()
    }
    var hasActivePairedReadSession: Bool {
        guard status == .live, pairedReadStreamLive, streamTask?.isCancelled == false,
              let connection, !isMobileAccount else { return false }
        return client?.connection.id == connection.id
    }

    func isCurrentPairedReadScope(connectionID: String, revision: UUID, streamEpoch: UInt64) -> Bool {
        connection?.id == connectionID && clientRevision == revision &&
            pairedReadStreamEpoch == streamEpoch && hasActivePairedReadSession
    }

    // A buffered greeting cannot revive a revoked transport.
    private func revokeCurrentPairedReadScope(connectionID: String, revision: UUID, streamEpoch: UInt64) {
        guard isCurrentPairedReadScope(connectionID: connectionID, revision: revision, streamEpoch: streamEpoch) else { return }
        streamGeneration += 1
        streamTask?.cancel()
        streamTask = nil
        endpointRefreshTask?.cancel()
        endpointRefreshTask = nil
        status = .unauthorized
    }

    private func pageReviewIsCurrent(_ source: PageReviewSource) -> Bool {
        guard connection?.pairedWithServer == false,
              isCurrentPairedReadScope(connectionID: source.connectionID, revision: source.revision, streamEpoch: source.stream),
              let bot = state.bots.first(where: { $0.threadId == source.thread }), bot.id == source.botID,
              let row = state.visibleTranscript(forThread: source.thread).first(where: { $0.id == source.message }) else { return false }
        return (row.from?.botId == nil || row.from?.botId == bot.id) && row.role == .bot && row.kind == .app &&
            row.publishedPage == nil && row.app == source.hint && source.hint.doc != nil
    }

    private func withLocalPageReview<T: Sendable>(_ source: PageReviewSource,
                                                  _ operation: (CompanionClient) async throws -> T) async -> T? {
        guard !Task.isCancelled, pageReviewIsCurrent(source), let client else { return nil }
        do {
            let result = try await operation(client)
            return !Task.isCancelled && pageReviewIsCurrent(source) ? result : nil
        } catch let error as APIError where error.isUnauthorized {
            if !Task.isCancelled && isCurrentPairedReadScope(connectionID: source.connectionID,
                                                            revision: source.revision, streamEpoch: source.stream) {
                rejectCurrentSession(source.revision)
            }
            return nil
        } catch { return nil }
    }

    func pageReviewCandidate(_ source: PageReviewSource, replacingExpired id: UUID? = nil) async -> PageReviewCandidate? {
        if let id, !pageReviewRequests.canRenew(source, expired: id) { return nil }
        let page = await withLocalPageReview(source) {
            try await $0.pageReviewCandidate(thread: source.thread, message: source.message, publishing: source.publishing)
        }
        guard let page, page.doc == source.hint.doc, page.rev == source.hint.rev else { return nil }
        if let id, !pageReviewRequests.canRenew(source, expired: id) { return nil }
        return page
    }

    func performPageReview(_ action: PageReviewAction, for source: PageReviewSource) async {
        guard !Task.isCancelled, pageReviewIsCurrent(source),
              let attempt = pageReviewRequests.begin(action, for: source) else { return }
        let result: MobilePageReviewReceipt? = await withLocalPageReview(source) { client in
            switch action {
            case let .check(id):
                return try await client.pageReviewReceipt(id, publishing: source.publishing)
            case let .submit(page, visibility, _):
                return try await client.requestPageReview(thread: source.thread, message: source.message,
                    id: attempt.requestID, doc: page.doc, rev: page.rev, visibility: visibility,
                    manifest: page.manifest, publishing: source.publishing)
            }
        }
        pageReviewRequests.finish(attempt, for: source, receipt: result)
    }

    private var streamTask: Task<Void, Never>? {
        didSet {
            retainForFixtureTeardown(oldValue)
            invalidatePairedRead()
            stopSteeringRead()
            stopSnapshotRecovery()
            cancelAccountOutageCheck()
        }
    }

    private var endpointRefreshTask: Task<Void, Never>? {
        didSet { retainForFixtureTeardown(oldValue) }
    }
    var questionConsent: (revision: UUID, profile: CompanionClient.UpdateProfile)?
    private var streamGeneration = 0
    private var runtimeGeneration = 0
    private var reconnectDelay: UInt64 = 0
    private var screenWatchers = 0
    /// Authenticated avatar bytes shared by roster, header, group and task
    /// surfaces. Both entry count and byte cost are bounded because one valid
    /// uploaded image may be 10 MB.
    private let avatarCache: NSCache<NSString, NSData> = {
        let cache = NSCache<NSString, NSData>()
        cache.countLimit = 64
        cache.totalCostLimit = 32 * 1_024 * 1_024
        return cache
    }()
    private var avatarFetches: [String: (id: UUID, task: Task<Data?, Never>)] = [:]
    private var avatarCacheGeneration = 0
    private let attachmentCache: NSCache<NSString, CachedAttachmentDownload> = {
        let cache = NSCache<NSString, CachedAttachmentDownload>()
        cache.countLimit = 12
        cache.totalCostLimit = 32 * 1_024 * 1_024
        return cache
    }()
    private var attachmentCacheGeneration = 0
    private static var oversizedMessage: String { AppLanguage.message(LocalizedStringResource("Shorten this message to 8,192 UTF-8 bytes or less. Accented letters and emoji can use several bytes. The message was not sent.", table: "StartupBotMobile")) }
    private var mobileSendIDs = MobileSendIDs<AttachmentDraftKey>()
    var needsDraftModeConfirmation: Bool {
        mobileSendIDs.needsModeConfirmation
    }

    @MainActor private final class MessageDispatch {
        var started = false
    }
    private var attachmentSendIDs = PairedSendIDs<AttachmentDraftKey>()
    /// A saved connection exists, but its token could not be read yet. Keeps
    /// "the keychain is locked" from being mistaken for "not paired".
    private var restorePending = false
    /// A notification can cold-launch the app before protected Keychain data
    /// is available. Retain the last explicitly tapped destination until the
    /// paired client can be rebuilt after unlock.
    private var pendingNotification: NotificationTarget?

    /// The exact route the current client will use for a credential write.
    var phoneCredentialTransportIsProtected: Bool {
        client?.connection.activeEndpoint?.protectsCredentials == true
    }

    private struct AttachmentDraftKey: Hashable {
        let destination: MessageDestination
        let textBytes: Data
        let attachmentIDs: [UUID]
    }

    private var registry = CompanionConnectionRegistry()

#if DEBUG && targetEnvironment(simulator)
    private var isFixture = false

    init(fixtureClient: CompanionClient, fleet: Fleet? = nil, fixtureToken: String? = nil, streamingSession: URLSession? = nil, fixtureComputers: [Connection] = []) {
        isFixture = true
        if !fixtureComputers.isEmpty {
            registry = CompanionConnectionRegistry(connections: fixtureComputers + [fixtureClient.connection],
                                                   activeConnectionID: fixtureClient.connection.id)
        }
        self.streamingSession = streamingSession
        token = fixtureToken
        client = fixtureClient
        connection = fixtureClient.connection
        routineRunStreamEpoch = UUID()
        status = .live
        workspaceAccessSuspended = false
        restoreAccountSharing()
        if let fleet { state.hydrate(fleet) }
    }

    func replaceFixtureClient(_ replacement: CompanionClient, restartRuntime: Bool = true, fixtureToken: String? = nil) {
        if restartRuntime { stopActiveRuntime() }
        if let fixtureToken { token = fixtureToken }
        client = replacement
        connection = replacement.connection
        routineRunStreamEpoch = UUID()
        status = .live
        workspaceAccessSuspended = false
    }

    // Revocation can clear task handles before XCTest teardown. Cancellation
    // alone does not join a request already entering URLSession.bytes(for:).
    private var retiredFixtureTasks: [Task<Void, Never>] = []

    func disconnectFixtureAndWait() async {
        disconnect()
        while !retiredFixtureTasks.isEmpty {
            let tasks = retiredFixtureTasks
            retiredFixtureTasks.removeAll()
            for task in tasks { await task.value }
        }
    }
#endif

    private func retainForFixtureTeardown(_ task: Task<Void, Never>?) {
#if DEBUG && targetEnvironment(simulator)
        if let task, isFixture { retiredFixtureTasks.append(task) }
#endif
    }

    init() {
        ChatExportFiles.purgeExpired()
        Self.removeStaleFilePreviews()
        _ = NotificationCoordinator.shared
        NotificationCoordinator.shared.responseHandler = { [weak self] target in
            Task { @MainActor in await self?.openNotification(target) }
        }
#if DEBUG
        let arguments = ProcessInfo.processInfo.arguments
#if MOBILE_CHAT_FIXTURE
        if arguments.contains("--startupbot-test-fresh-welcome") || arguments.contains("--startupbot-test-unpaired") { return }
#endif
        let previewResource = arguments.contains("-structured-question-preview") ? "QuestionPreview"
            : arguments.contains("-computer-help-preview") ? "ComputerPreview"
            : arguments.contains("-threads-preview") ? "ThreadPreview" : "StorePreview"
        if (arguments.contains("-store-preview") || arguments.contains("-computer-switcher-preview")),
           let url = Bundle.main.url(
               forResource: previewResource,
               withExtension: "json"
           ),
           let data = try? Data(contentsOf: url),
           let fleet = try? JSONDecoder().decode(Fleet.self, from: data) {
            let standalone = arguments.contains("-standalone-threads-preview")
            var preview = Connection(
                id: "preview-current",
                name: standalone ? "Fixture account" : "MacBook Pro",
                host: standalone ? "mobile.example.invalid" : "preview.tailnet.ts.net",
                port: standalone ? 443 : 8810,
                activeEndpoint: standalone ? Connection.parse("https://mobile.example.invalid")?.activeEndpoint : nil,
                serverEnvironmentId: standalone ? "startupbot-mobile:https://mobile.example.invalid" : nil
            )
            if !standalone && arguments.contains("-apps-dashboard-preview") {
                preview.companionDeviceId = "fixture-device"
                preview = preview.forNewPairing()
            }
            connection = preview
#if MOBILE_CHAT_FIXTURE
            if standalone && (arguments.contains("-deletion-preview") || arguments.contains("-history-preview") ||
                              arguments.contains("-consent-preview") || arguments.contains("-company-preview")) {
                let config = URLSessionConfiguration.ephemeral
                config.protocolClasses = [DeletionPreviewProtocol.self]
                client = CompanionClient(connection: preview, token: "fixture", session: URLSession(configuration: config))
            }
#endif
            if arguments.contains("-computer-switcher-preview") {
                let other = Connection(
                    id: "preview-other",
                    name: "MacBook Air",
                    host: "air.tailnet.ts.net",
                    port: 8810
                )
                registry = CompanionConnectionRegistry(
                    connections: [preview, other],
                    activeConnectionID: preview.id
                )
                connections = registry.connections
            } else {
                connections = [preview]
            }
            var initialFleet = fleet
            if standalone, arguments.contains("-deepseek-thread-preview"),
               let index = initialFleet.bots.first?.tasks?.firstIndex(where: { $0.threadId == "preview-icloud" }) {
                initialFleet.bots[0].tasks?[index].modelSelection = ModelSelection(instanceId: "startupbot-text", model: "deepseek/deepseek-chat")
            }
            if arguments.contains("-quiet-home-preview"), previewResource == "ComputerPreview" {
                initialFleet.groups = []
                if arguments.contains("-empty-home-preview") {
                    initialFleet.bots = []
                } else if var bot = fleet.bots.first {
                    bot.tasks = bot.tasks.map { Array($0.prefix(1)) }
                    initialFleet.bots = [bot]
                }
            }
            if standalone && arguments.contains("-chief-empty-home-preview"), var chief = fleet.bots.first {
                chief.id = "fixture-chief"
                chief.threadId = chief.id
                chief.name = "Ken"
                chief.title = "CEO"
                chief.chiefOfStaff = true
                chief.hidden = false
                chief.section = nil
                chief.avatarUrl = nil
                chief.avatarCrop = .mascot
                chief.mascotBody = nil
                if arguments.contains("-chief-legacy-thread-preview"), var root = chief.tasks?.first {
                    root.threadId = chief.id
                    root.title = "StartupBot"
                    var custom = root
                    custom.threadId = "fixture-custom-thread"
                    custom.title = "Custom project"
                    chief.tasks = [root, custom]
                } else {
                    chief.tasks = nil
                }
                chief.messages = []
                chief.activeLeafId = nil
                initialFleet.bots = [chief]
                initialFleet.groups = []
            }
            state.hydrate(initialFleet)
            if arguments.contains("-five-replies-preview"), previewResource == "ThreadPreview",
               let index = state.bots.first?.tasks?.firstIndex(where: { $0.threadId == "preview-icloud" }) {
                let messages = (0...5).map { i in
                    ["id": "cloud-\(i)", "role": "bot", "kind": "text", "at": 1_789_088_500_000 + i * 60_000,
                     "text": i == 5 ? "Your iCloud inbox is ready for review." : "Earlier reply \(i)"] as [String: Any]
                }
                state.bots[0].tasks?[index].lastReadMessageId = "cloud-0"
                state.messages["preview-icloud"] = try? JSONDecoder().decode([Message].self, from: JSONSerialization.data(withJSONObject: messages))
                state.hasMore["preview-icloud"] = false
            }
#if targetEnvironment(simulator)
            if !standalone, arguments.contains("-queue-preview"), let bot = initialFleet.bots.first {
                steeringInstanceIds = [bot.modelSelection.instanceId]
                state.pendingQueued[bot.threadId] = [
                    QueuedSend(queueId: "a", text: "First queued message"),
                    QueuedSend(queueId: "b", text: "Second queued message")
                ]
            }
#endif
            status = arguments.contains("-offline-computer-preview") ? .offline("Offline") : .live
            workspaceAccessSuspended = status != .live
            return
        }
#endif
        restore()
        Task { await refreshNotificationAuthorization() }
    }

    /// A locked or unavailable Keychain is temporary and must not delete saved pairing metadata.
    private func restore() {
        restorePending = false
        registry = OpenMausSharedConnectionStore.loadRegistry()
        connections = registry.connections
        for saved in registry.connections where saved.id != registry.activeConnectionID {
            _ = try? Keychain.token(for: saved.id)
        }
        restoreSelectedConnection()
    }

    /// Find the first selected pairing whose Keychain token still exists.
    /// A missing token is a genuinely unusable saved record; a locked
    /// Keychain is temporary and must leave the record untouched.
    private func restoreSelectedConnection() {
        guard let saved = registry.activeConnection else {
            clearActiveConnection()
            return
        }

        let stored: String?
        do {
            stored = try Keychain.token(for: saved.id)
        } catch {
            connection = saved
            restorePending = true
            status = .offline(
                (error as? KeychainError)?.isLocked == true
                    ? AppLanguage.message("Unlock this device to reach your computer.")
                    : error.localizedDescription
            )
            return
        }
        guard let stored else {
            ThreadShortcuts(saved).forget()
            LinkedAIComputer.unlink(saved, from: registry.connections)
            PhoneBotLooks.shared.forget(saved)
            AccountSharingPreference.forget(saved.id)
            LocalChatDrafts.forget(saved.id)
            registry.remove(id: saved.id)
            persistRegistry()
            connections = registry.connections
            restoreSelectedConnection()
            return
        }

        configureActiveConnection(saved, token: stored)
    }

    /// Redeem a one-time pairing credential. On success the device token goes
    /// to the keychain and the connection to defaults — deliberately apart,
    /// so the thing that gets backed up is never the credential.
    func pair(
        with connection: Connection,
        credential: String,
        deviceName: String,
        pairRequestId: String
    ) async throws {
        let source = liveAIAccount
        let revision = clientRevision
        var invited = connection
        // QR invites already carry this policy. Manual entry reaches the
        // session as a parsed Connection, so establish the same consent
        // boundary here before any health probe or credential redemption.
        if invited.allowedRouteKinds == nil {
            invited.establishRoutePolicyFromInvite()
        }
        // A 12-character code pairs with a server directly (its own sessions,
        // a bearer with the code's scopes); anything else is the companion's.
        if let code = PairingInvite.normalizedServerCode(credential) {
            try await Self.confirmServer(at: invited)
            let paired = try await CompanionClient.pairWithServer(
                connection: invited,
                code: code,
                label: deviceName,
                attemptId: pairRequestId
            )
            var stored = invited
            if !paired.environment.label.isEmpty { stored.name = paired.environment.label }
            stored.serverEnvironmentId = paired.environment.environmentId
            stored.serverScopes = paired.session.scopes
            stored.companionDeviceId = nil
            if let existing = registry.matchingConnection(for: stored) {
                stored.id = existing.id
            }
            guard revision == clientRevision, !Task.isCancelled else { throw CancellationError() }
            try commitPairing(stored, token: paired.token, owner: source == liveAIAccount ? source?.owner : nil)
            return
        }
        let outcome = try await CompanionClient.pairFirstReachable(
            connection: invited,
            credential: credential,
            deviceName: deviceName,
            pairRequestId: pairRequestId
        )
        let paired = outcome.response
        var stored = outcome.connection
        if !paired.serverName.isEmpty { stored.name = paired.serverName }
        stored.serverEnvironmentId = nil
        stored.serverScopes = nil
        stored.companionDeviceId = paired.device.id
        // Redeeming a pairing invitation cannot widen its explicit route consent.
        stored.applyPairingAdvertisement(hosts: paired.hosts, endpoints: paired.endpoints)
        let winner = outcome.connection.activeEndpoint ?? CompanionEndpoint.direct(
            host: outcome.connection.host,
            port: outcome.connection.port,
            priority: 10_000
        )
        if let winner { stored.promote(winner) }
        if stored.endpoints?.isEmpty != false {
            stored.hosts = Array(stored.orderedHosts.prefix(8))
        }
        if let existing = registry.matchingConnection(for: stored) {
            stored.id = existing.id
        }
        guard revision == clientRevision, !Task.isCancelled else { throw CancellationError() }
        try commitPairing(stored, token: paired.token, winner: winner, owner: source == liveAIAccount ? source?.owner : nil)
    }

    func signInToMobile(_ connection: Connection, email: String, code: String, allowDrafts: Bool, aiSharing: Bool = false) async throws {
        let result = try await CompanionClient(connection: connection, token: nil).mobileLogin(email: email, code: code, allowDrafts: allowDrafts)
        try commitMobile(connection, result, aiSharing: aiSharing)
    }

    func finishMobileDevice(_ connection: Connection, email: String, device: CompanionClient.MobileDevice, allowDrafts: Bool, aiSharing: Bool = false) async throws -> Bool {
        guard let result = try await CompanionClient(connection: connection, token: nil)
            .pollMobileDevice(device, email: email, allowDrafts: allowDrafts) else { return false }
        try commitMobile(connection, result, aiSharing: aiSharing)
        return true
    }

    private func commitMobile(_ connection: Connection, _ result: CompanionClient.MobileLogin, aiSharing: Bool) throws {
        try Task.checkCancellation()
        guard let origin = connection.activeEndpoint?.url,
              result.environment.environmentId == "startupbot-mobile:" + origin,
              result.token.hasPrefix("sb_mobile_") else { throw APIError.badURL }
        var stored = connection
        stored.establishRoutePolicyFromInvite()
        stored.name = result.environment.label
        stored.serverEnvironmentId = result.environment.environmentId
        stored.serverScopes = ["chat"]
        stored.companionDeviceId = nil
        stored.id = result.connectionId
        try commitPairing(stored, token: result.token)
        // No suspension between committing the authenticated client and recording this choice.
        status = .connecting
        allowAI(aiSharing, for: clientRevision)
    }

    /// Device tokens must remain in Keychain, separate from backed-up connection metadata.
    private func commitPairing(_ paired: Connection, token: String, winner: CompanionEndpoint? = nil, owner: PhoneTwinOwner? = nil) throws {
        let stored = paired.forNewPairing()
        try Keychain.save(token, for: stored.id)
        if let previous = registry.connections.first(where: { $0.id == stored.id }) {
            ThreadShortcuts(previous).forget()
            LinkedAIComputer.forget(previous)
        }
        if let owner { LinkedAIComputer.remember(stored, for: owner) }
        AccountSharingPreference.forget(stored.id)
        LocalChatDrafts.forget(stored.id)
        let firstPairing = registry.connections.isEmpty
        var updatedRegistry = registry
        updatedRegistry.upsert(stored)
        CompanionPairingCommitSequence.persist {
            if firstPairing {
                UserDefaults.standard.set(
                    true,
                    forKey: CompanionOnboardingPreferences.pendingNotificationOnboardingKey
                )
            }
        } saveConnection: {
            OpenMausSharedConnectionStore.saveRegistry(updatedRegistry)
        }

        stopActiveRuntime()
        pairingInvite = CompanionPairingInvitePolicy.nextInvite(
            current: pairingInvite,
            after: .pairingSucceeded
        )
        pairingRequested = false
        registry = updatedRegistry
        connections = registry.connections
        self.connection = stored
        self.token = token
        let liveRoutes = winner.map { route in
            [route] + stored.orderedEndpoints.filter { $0.url != route.url }
        } ?? stored.orderedEndpoints
        self.rotation = CandidateRotation(endpoints: liveRoutes)
        self.client = CompanionClient(
            connection: winner.map(stored.dialing) ?? stored,
            token: token
        )
        self.state = CompanionState()
        // A fresh pairing settles any restore that was still waiting on the
        // keychain — the token is in hand, so there is nothing left to retry.
        restorePending = false
        connect()
    }

    private static func confirmServer(at connection: Connection) async throws {
        let probe = CompanionClient(connection: connection, token: nil, requestTimeout: 8)
        do {
            _ = try await probe.environment()
        } catch APIError.status(404, _) {
            throw APIError.transport(
                "\(connection.displayAddress) isn't an StartupBot server. Check the address and try again."
            )
        }
    }

    func receivePairingURL(_ url: URL, home: ProviderHome) {
        guard let invite = PairingInvite.parse(url) else {
            actionError = AppLanguage.message("That pairing invitation is not valid. Start pairing again on your computer.")
            return
        }
        guard !home.deferPairing(invite, in: providerHomeScope, paidChanges: hasUnsavedPaidChanges) else { return }
        acceptPairingInvite(invite)
    }

    func acceptPairingInvite(_ invite: PairingInvite) {
        pairingInvite = CompanionPairingInvitePolicy.nextInvite(
            current: pairingInvite,
            after: .received(invite)
        )
        pairingRequested = true
    }

    func beginPairing() {
        pairingRequested = true
    }

    func endPairing() {
        pairingRequested = false
        consumePairingInvite()
    }

    func consumePairingInvite() {
        pairingInvite = CompanionPairingInvitePolicy.nextInvite(
            current: pairingInvite,
            after: .consumed
        )
    }

    func switchComputer(to id: String, verified: LinkedAIComputer? = nil) {
        guard let saved = registry.connection(id: id) else { return }
        let verifiedRoutes: CandidateRotation?
        if let verified {
            guard isLinked(verified), let routes = verified.verifiedRotation(for: saved) else { return }
            verifiedRoutes = routes
        } else {
            verifiedRoutes = nil
        }
        if connection?.id == id {
            restartStream()
            connect()
            return
        }

        let stored: String?
        do {
            stored = try Keychain.token(for: id)
        } catch {
            actionError = (error as? KeychainError)?.isLocked == true
                ? AppLanguage.message("Unlock this device, then try switching computers again.")
                : error.localizedDescription
            return
        }
        guard let stored else {
            actionError = AppLanguage.message("This saved connection is no longer available on this device. Remove it and pair again.")
            return
        }

        stopActiveRuntime()
        registry.select(id: id)
        persistRegistry()
        connections = registry.connections
        configureActiveConnection(saved, token: stored, verifiedRoutes: verifiedRoutes)
        connect()
    }

    func forgetConnection(id: String) {
        guard let forgotten = registry.connection(id: id) else { return }
        let wasActive = registry.activeConnectionID == id
        // A server session is ended on the server too, best effort: the
        // bearer is discarded locally either way.
        if forgotten.pairedWithServer, let token = try? Keychain.token(for: id) {
            let client = CompanionClient(connection: forgotten, token: token)
            Task.detached { try? await client.logout() }
        }
        if wasActive { stopActiveRuntime() }
        preparedPhoneCredentials = preparedPhoneCredentials.filter { $0.value.connectionID != id }
        ThreadShortcuts(forgotten).forget()
        LinkedAIComputer.unlink(forgotten, from: registry.connections)
        ChiefAvatarPreferences.shared.forget(forgotten)
        PhoneBotLooks.shared.forget(forgotten)
        AccountSharingPreference.forget(id)
        LocalChatDrafts.forget(id)
        Keychain.remove(id)
        registry.remove(id: id)
        persistRegistry()
        connections = registry.connections
        guard wasActive else { return }

        connection = nil
        client = nil
        token = nil
        rotation = CandidateRotation(hosts: [])
        state = CompanionState()
        resetAvatarCache()
        NotificationCoordinator.shared.setBadge(0)
        restoreSelectedConnection()
        if connection != nil { connect() }
        if connections.isEmpty {
            UserDefaults.standard.removeObject(
                forKey: CompanionOnboardingPreferences.pendingNotificationOnboardingKey
            )
        }
    }

    /// Compatibility for the existing revoked-pairing and detail actions:
    /// sign out now means remove only the selected computer.
    func signOut() {
        guard let id = connection?.id ?? registry.activeConnectionID else {
            clearActiveConnection()
            return
        }
        forgetConnection(id: id)
    }

    private func clearActiveConnection() {
        resetCredentialEntry()
        previewTask?.cancel()
        previewTask = nil
        routineRunStreamEpoch = nil
        streamTask?.cancel()
        streamTask = nil
        endpointRefreshTask?.cancel()
        endpointRefreshTask = nil
        restorePending = false
        pendingNotification = nil
        pairingInvite = CompanionPairingInvitePolicy.nextInvite(
            current: pairingInvite,
            after: .signedOut
        )
        pairingRequested = false
        connection = nil
        client = nil
        token = nil
        rotation = CandidateRotation(hosts: [])
        state = CompanionState()
        resetAvatarCache()
        resetAttachmentCache()
        attachmentSendIDs = .init()
        NotificationCoordinator.shared.setBadge(0)
        status = .unpaired
    }

    private func configureActiveConnection(_ saved: Connection, token stored: String,
                                           verifiedRoutes: CandidateRotation? = nil) {
        connection = saved
        token = stored
        // New connections honor the desktop's transport policy. Automatic
        // walking is credential-safe: protected routes stay protected, while
        // a legacy/local route is only tried when it was the exact saved route.
        rotation = verifiedRoutes ?? CandidateRotation(endpoints: saved.orderedEndpoints)
        let first = rotation.currentEndpoint.map(saved.dialing) ?? saved
        client = CompanionClient(connection: first, token: stored)
        restoreAccountSharing()
        status = .connecting
    }

    private func stopActiveRuntime() {
        loadingWork = []
        needsSnapshot = false
        runtimeGeneration += 1
        resetCredentialEntry()
        streamGeneration += 1
        previewTask?.cancel()
        previewTask = nil
        routineRunStreamEpoch = nil
        streamTask?.cancel()
        streamTask = nil
        endpointRefreshTask?.cancel()
        endpointRefreshTask = nil
        restorePending = false
        endLinger()
        pendingNotification = nil
        screenWatchers = 0
        client = nil
        token = nil
        state = CompanionState()
        resetAvatarCache()
        resetAttachmentCache()
        attachmentSendIDs = .init()
        NotificationCoordinator.shared.setBadge(0)
    }

    private func persistRegistry() {
        OpenMausSharedConnectionStore.saveRegistry(registry)
    }

    private func persistActiveConnection(_ updated: Connection) {
        registry.upsert(updated, makeActive: false)
        connection = updated
        connections = registry.connections
        persistRegistry()
    }

#if DEBUG && MOBILE_CHAT_FIXTURE
    private var suspendedCompanyPreview: AccountWorkspaceIdentity?
#endif

    func connectOnActivation() {
#if DEBUG && MOBILE_CHAT_FIXTURE
        let preview = suspendedCompanyPreview
        suspendedCompanyPreview = nil
        if let preview, case .offline = status, accountWorkspaceIdentity == preview {
            status = .live
            workspaceAccessSuspended = false
            return
        }
#endif
        guard status != .unauthorized else { return }
#if DEBUG && AI_PLAN_FIXTURE && targetEnvironment(simulator)
        if AIPlanPreview.current?.scenario == "allowed", client == nil,
           connection?.id == "preview-current", connection?.host == "mobile.example.invalid",
           !ProcessInfo.processInfo.arguments.contains("-offline-computer-preview") {
            status = .live
            return
        }
#endif
        connect()
    }

    func connect() {
#if DEBUG && MOBILE_CHAT_FIXTURE
        if connection?.id == "preview-current", connection?.host == "mobile.example.invalid",
           ProcessInfo.processInfo.arguments.contains("-store-preview") { return }
#endif
        // A restore that found the keychain locked left `client` nil on
        // purpose. Coming to the front is the moment worth retrying on: the
        // app is on screen, so the phone is in someone's hand and unlocked.
        if client == nil, restorePending { restore() }
        if client != nil, let pendingNotification {
            self.pendingNotification = nil
            Task { [weak self] in await self?.openNotification(pendingNotification) }
        }
        endLinger()
        guard client != nil, streamTask == nil else { return }
        routineRunStreamEpoch = nil
        reconnectDelay = 0
        streamGeneration += 1
        let generation = streamGeneration
        streamTask = Task { [weak self] in
            guard let self else { return }
            await self.run()
            guard self.streamGeneration == generation else { return }
            self.routineRunStreamEpoch = nil
            self.streamTask = nil
        }
    }

    func accountWorkspaceRequest<T>(_ scope: AccountWorkspaceScope, requiresAI: Bool = false,
                                    operation: (CompanionClient) async throws -> T) async throws -> T {
        guard accountWorkspaceScope == scope, (!requiresAI || allowsAI), let client else { throw CancellationError() }
        try Task.checkCancellation()
        let generation = runtimeGeneration
        do {
            let result = try await operation(client)
            try requireCurrent(client, generation: generation)
            try Task.checkCancellation()
            guard accountWorkspaceScope == scope, (!requiresAI || allowsAI) else { throw CancellationError() }
            return result
        } catch let error as APIError where error.isUnauthorized {
            if accountWorkspaceScope == scope { rejectCurrentSession(scope.identity.clientRevision) }
            throw error
        }
    }

    func acceptAccountAgent(_ bot: Bot, scope: AccountWorkspaceScope) throws {
        guard accountWorkspaceScope == scope, bot.chiefOfStaff != true,
              AccountWorkspaceContract.validID(bot.id),
              state.bots.first(where: { $0.id == bot.id })?.chiefOfStaff != true else { throw CancellationError() }
        state.apply(.bot(bot))
    }

    func deviceTwinDraft(scope: PhoneTwinScope, id: UUID, question: String, sources: [DeviceSource],
                         stillApproved: @escaping @MainActor @Sendable () -> Bool) async throws -> String {
        guard let client, status == .live, allowsAI, phoneTwinScope == scope, stillApproved() else { throw CancellationError() }
        let generation = runtimeGeneration, revision = clientRevision
        let draft = try await client.deviceTwinDraft(id:id,question:question,sources:sources) { [weak self] in
            guard let self else { throw CancellationError() }
            try await MainActor.run {
                guard self.status == .live, self.runtimeGeneration == generation, self.clientRevision == revision,
                      self.allowsAI, self.phoneTwinScope == scope, stillApproved() else { throw CancellationError() }
            }
        }
        guard !Task.isCancelled, status == .live, runtimeGeneration == generation, clientRevision == revision,
              allowsAI, phoneTwinScope == scope, stillApproved() else { throw CancellationError() }
        return draft
    }

    func mobileAccountRequest<T>(connectionID: String, operation: (CompanionClient) async throws -> T) async throws -> T {
        guard isMobileAccount, connection?.id == connectionID, let client else { throw CancellationError() }
        let generation = runtimeGeneration
        let revision = clientRevision
        let result = try await operation(client)
        try requireCurrent(client, generation: generation)
        try Task.checkCancellation()
        guard revision == clientRevision else { throw CancellationError() }
        return result
    }

    func accountTranscript(connectionID: String, revision: UUID, thread: String? = nil, before: String? = nil, photo: String? = nil) async throws -> CompanionClient.Transcript {
        guard isMobileAccount, connection?.id == connectionID, revision == clientRevision, let client else {
            throw CancellationError()
        }
        let result = try await client.accountTranscript(thread: thread, before: before, photo: photo)
        try Task.checkCancellation()
        guard revision == clientRevision, connection?.id == connectionID else { throw CancellationError() }
        return result
    }

    func accountUsage(connectionID: String, revision: UUID) async throws -> ScopedAccountUsage {
        guard isMobileAccount, connection?.id == connectionID, revision == clientRevision, let client else {
            throw CancellationError()
        }
        let scope = try await client.mobileHistoryScope()
        try Task.checkCancellation()
        guard revision == clientRevision else { throw CancellationError() }
        let result = try await client.accountUsage(scope.account)
        try Task.checkCancellation()
        guard revision == clientRevision, scope.historyGeneration >= 0 else { throw CancellationError() }
        if result.commercial != nil {
            let current = try await client.mobileHistoryScope()
            try Task.checkCancellation()
            guard revision == clientRevision, connection?.id == connectionID,
                  current.account == scope.account, current.historyGeneration == scope.historyGeneration else {
                throw CancellationError()
            }
        }
        return ScopedAccountUsage(usage: result, historyGeneration: scope.historyGeneration)
    }

    func readQuota<T: Sendable>(connectionID: String, operation: (CompanionClient) async throws -> T) async throws -> T {
        guard connection?.id == connectionID, let client, isMobileAccount || canAdminister else { throw CancellationError() }
        let generation = runtimeGeneration
        let result = try await operation(client)
        try requireCurrent(client, generation: generation)
        try Task.checkCancellation()
        return result
    }

    func workspaceReview(connectionID: String, change: WorkspaceReview? = nil) async throws -> WorkspaceReview {
        guard connection?.id == connectionID, let client else { throw CancellationError() }
        let generation = runtimeGeneration
        let result = try await client.workspaceReview(change)
        try requireCurrent(client, generation: generation)
        try Task.checkCancellation()
        return result
    }

    func mobileToday(connectionID: String, since: Int64) async throws -> (CompanionClient.TodayActivity, CompanionClient.ReminderList) {
        guard isMobileAccount, connection?.id == connectionID, let client else { throw CancellationError() }
        let generation = runtimeGeneration
        async let today = client.mobileToday(since: since)
        async let schedules = client.mobileReminders()
        let result = try await (today, schedules)
        try requireCurrent(client, generation: generation)
        try Task.checkCancellation()
        return result
    }

    func editMobileReminder(connectionID: String, scope: CompanionClient.ReminderList, id: String,
                            title: String?, time: String, timeZone: String, updating: Bool = false) async throws -> CompanionClient.ReminderList {
        guard isMobileAccount, connection?.id == connectionID, let client else { throw CancellationError() }
        let generation = runtimeGeneration
        let result = try await client.editMobileReminder(scope: scope, id: id, title: title, time: time, timeZone: timeZone, updating: updating)
        try requireCurrent(client, generation: generation)
        try Task.checkCancellation()
        return result
    }

    func prepareMobileHistoryErasure(language: String) async -> (() async -> Void)? {
        guard let owner = accountWorkspaceIdentity, let client else { return nil }
        let generation = runtimeGeneration
        do {
            let scope = try await client.mobileHistoryScope()
            try requireCurrent(client, generation: generation)
            guard owner == accountWorkspaceIdentity, (0..<Int.max).contains(scope.historyGeneration) else { return nil }
            return { [weak self] in
                guard let self, owner == self.accountWorkspaceIdentity, self.isCurrent(client, generation: generation) else { return }
                if let roster = self.rosterGeneration, roster.client == owner.clientRevision {
                    guard roster.generation <= scope.historyGeneration else { return }
                } else {
                    self.rosterGeneration = (owner.clientRevision, scope.historyGeneration)
                }
                await self.perform { active in
                    try await active.eraseMobileHistory(scope, language: language)
                    try self.requireCurrent(client, generation: generation)
                    guard let current = self.accountWorkspaceIdentity,
                          current.connectionID == owner.connectionID, current.clientRevision == owner.clientRevision else { return }
                    self.localDrafts?.removeHistory(account: scope.account, generation: scope.historyGeneration)
                    if let roster = self.rosterGeneration, roster.client == current.clientRevision,
                       roster.generation > scope.historyGeneration { return }
                    // A successful erase advances the history generation by at least one.
                    self.rosterGeneration = (current.clientRevision, scope.historyGeneration + 1)
                    self.accountWorkspaceHistoryRevision = UUID()
                    await self.refresh()
                }
            }
        } catch {
            if isCurrent(client, generation: generation) { actionError = error.localizedDescription }
            return nil
        }
    }

    func refresh() async {
        needsSnapshot = true
        restartStream()
        connect()
        let deadline = Date().addingTimeInterval(10)
        while status == .connecting, !Task.isCancelled, Date() < deadline {
            try? await Task.sleep(nanoseconds: 120_000_000)
        }
    }

    func watchScreen(of botId: String) {
        screenWatchers += 1
        if screenWatchers == 1 { restartStream() }
    }

    func stopWatchingScreen(of botId: String) {
        screenWatchers = max(0, screenWatchers - 1)
        if screenWatchers == 0 {
            state.clearScreen(botId)
            restartStream()
        }
    }

    private func restartStream() {
        guard streamTask != nil else { return }
        suspendWorkspaceAccess()
        previewTask?.cancel()
        previewTask = nil
        routineRunStreamEpoch = nil
        streamTask?.cancel()
        streamTask = nil
        connect()
    }

    func disconnect() {
        // Consent and administrative authority expire on background disconnect.
        streamGeneration += 1
        if status == .live || status == .connecting {
            status = .offline(AppLanguage.message("Lost the connection."))
        }
        cancelAccountOutageCheck()
        stopSnapshotRecovery()
        stopSteeringRead()
        pendingConnectorAuthorization = nil
        resetCredentialEntry()
        previewTask?.cancel()
        previewTask = nil
        routineRunStreamEpoch = nil
        streamTask?.cancel()
        streamTask = nil
        endpointRefreshTask?.cancel()
        endpointRefreshTask = nil
        endLinger()
    }

    private func resetCredentialEntry() {
        credentialEntryResetGeneration &+= 1
    }

    private var lingerTask: UIBackgroundTaskIdentifier = .invalid
    private var lingerSleep: Task<Void, Never>?

    func linger() {
#if DEBUG && MOBILE_CHAT_FIXTURE
        if connection?.id == "preview-current", connection?.host == "mobile.example.invalid",
           ProcessInfo.processInfo.arguments.contains("-store-preview"),
           ProcessInfo.processInfo.arguments.contains("-company-preview") {
            suspendedCompanyPreview = accountWorkspaceScope?.identity
        }
#endif
        guard streamTask != nil, lingerTask == .invalid else { disconnect(); return }
        lingerSleep?.cancel()
        lingerSleep = nil
        let task = UIApplication.shared.beginBackgroundTask(withName: "companion.linger") { [weak self] in
            self?.disconnect()
        }
        guard task != .invalid else { disconnect(); return }
        lingerTask = task
        lingerSleep = Task { [weak self] in
            try? await Task.sleep(for: .seconds(25))
            guard !Task.isCancelled, let self, self.lingerTask != .invalid else { return }
            self.disconnect()
        }
    }

    private func endLinger() {
        lingerSleep?.cancel()
        lingerSleep = nil
        guard lingerTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(lingerTask)
        lingerTask = .invalid
    }

    private func cancelAccountOutageCheck() {
        accountOutageCheck?.cancel()
        accountOutageCheck = nil
    }

    private func confirmAccountOutage() {
        guard accountOutageCheck == nil else { return }
        let revision = clientRevision
        let generation = streamGeneration
        accountOutageCheck = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(4)) }
            catch { return }
            guard let self, !Task.isCancelled, self.streamGeneration == generation,
                  self.clientRevision == revision, self.isMobileAccount, self.status == .live else { return }
            self.status = .offline(AppLanguage.message("Lost the connection."))
        }
    }

    private func streamInterrupted(_ error: Error?, client: CompanionClient, revision: UUID) {
        guard revision == clientRevision, status != .unauthorized else { return }
        routineRunStreamEpoch = nil
        if isMobileAccount && status == .live {
            // Ordinary chat can stay live during snapshot recovery. Group authority
            // must expire immediately, before another account operation starts.
            suspendWorkspaceAccess()
            if snapshotTask == nil {
                confirmAccountOutage()
                recoverAccount(using: client, revision: revision, initialDelay: 1)
            }
            return
        }
        if isMobileAccount, case .offline = status { return }
        status = .offline(error.map { failureMessage(for: $0) } ?? AppLanguage.message("Lost the connection."))
    }

    private func stopSnapshotRecovery() {
        snapshotTask?.cancel()
        snapshotTask = nil
    }

    private func stopSteeringRead() {
        steeringTask?.cancel()
        steeringTask = nil
    }

    // Some HTTPS intermediaries acknowledge the event request but buffer its greeting.
    // Only account chat supports independent snapshots. Never replay a send to recover.
    private func recoverAccount(using client: CompanionClient, revision: UUID, initialDelay: UInt64 = 2) {
        guard isMobileAccount, snapshotTask == nil else { return }
        let generation = streamGeneration
        snapshotTask = Task { [weak self] in
            var delay = initialDelay
            while !Task.isCancelled {
                do { try await Task.sleep(nanoseconds: delay * 1_000_000_000) }
                catch { return }
                guard let self, !Task.isCancelled, self.streamGeneration == generation,
                      self.clientRevision == revision, self.isMobileAccount else { return }
                do {
                    try await self.hydrate(using: client, recovery: true)
                    guard !Task.isCancelled, self.clientRevision == revision else { return }
                    self.status = .live
                } catch let error as APIError where error.isUnauthorized {
                    if !Task.isCancelled { self.rejectCurrentSession(revision) }
                    return
                } catch {
                    guard !Task.isCancelled, self.clientRevision == revision else { return }
                    if self.status == .live {
                        self.confirmAccountOutage()
                        delay = 1
                        continue
                    }
                    self.status = .offline(AppLanguage.message("Lost the connection."))
                }
                delay = min(max(4, delay * 2), 20)
            }
        }
    }

    private func refreshBufferedAccount(using client: CompanionClient, revision: UUID, delay: UInt64) {
        guard snapshotTask != nil, clientRevision == revision else { return }
        stopSnapshotRecovery()
        recoverAccount(using: client, revision: revision, initialDelay: delay)
    }

    private func run() async {
        while !Task.isCancelled {
            guard let client else { return }
            let revision = clientRevision
            let generation = streamGeneration
            invalidatePairedRead()
            if snapshotTask == nil && status != .unauthorized { status = .connecting }
            var liveSince: ContinuousClock.Instant?
            // A replacement server must not receive a saved bearer credential.
            if let expected = client.connection.serverEnvironmentId {
                let live = try? await client.environment()
                guard !Task.isCancelled, generation == streamGeneration, revision == clientRevision else { return }
                if let live, live.environmentId != expected {
                    log.error("server identity changed: \(expected, privacy: .public) is now \(live.environmentId, privacy: .public)")
                    stopSnapshotRecovery()
                    status = .unauthorized
                    return
                }
            }
            log.info("opening stream, cursor=\(self.state.cursor ?? "none", privacy: .public)")
            do {
                let since = needsSnapshot ? nil : state.cursor
                let feed = try client.events(since: since, screens: screenWatchers > 0, streamingSession: streamingSession)
                recoverAccount(using: client, revision: revision)
                var replies = LiveReplyNotices()
                var lastSequence: Int?
                for try await frame in feed {
                    guard !Task.isCancelled, generation == streamGeneration, revision == clientRevision else { return }
                    if !isMobileAccount { reconnectDelay = 0 }

                    if case let .hello(cursor, resumed) = frame.frame {
                        stopSnapshotRecovery()
                        log.info("stream live, resumed=\(resumed, privacy: .public)")
                        if !resumed || needsSnapshot {
                            // A fresh snapshot starts a new authority boundary, even for a
                            // second Hello on the same transport.
                            if isMobileAccount { suspendWorkspaceAccess() }
                            else { invalidatePairedRead() }
                            guard !Task.isCancelled, generation == streamGeneration, revision == clientRevision else { return }
                            try await hydrate(using: client)
                            guard !Task.isCancelled, generation == streamGeneration, revision == clientRevision else { return }
                            state.resetCursor(cursor, replayMobileText: isMobileAccount)
                        }
                        lastSequence = cursor.split(separator: ":").last.flatMap { Int($0) }
                        if isMobileAccount, replies.refresh(state, now: Date.now.timeIntervalSince1970 * 1_000) {
                            NotificationCoordinator.shared.playReplySound()
                        }
                        needsSnapshot = false
                        if liveSince == nil { liveSince = .now }
                        if !isMobileAccount {
                            invalidatePairedRead()
                            guard !Task.isCancelled, generation == streamGeneration, revision == clientRevision else { return }
                            pairedReadStreamEpoch &+= 1
                            guard !Task.isCancelled, generation == streamGeneration, revision == clientRevision else { return }
                            routineRunStreamEpoch = UUID()
                            guard !Task.isCancelled, generation == streamGeneration, revision == clientRevision else { return }
                            pairedReadStreamLive = true
                        }
                        guard !Task.isCancelled, generation == streamGeneration, revision == clientRevision else { return }
                        status = .live
                        guard !Task.isCancelled, generation == streamGeneration, revision == clientRevision else { return }
                        workspaceAccessSuspended = false
                        // Remember what actually carried the stream for
                        // display and legacy ordering. Typed routes retain
                        // their explicit security priority next launch.
                        rememberWorkingRoute()
                        refreshConnectionMetadata(using: client)
                        continue
                    }
                    switch frame.frame {
                    case let .botDeleted(id):
                        pendingSwitches = pendingSwitches.filter { $0.value != .bot(id) }
                    case let .roomDeleted(id):
                        pendingSwitches = pendingSwitches.filter { $0.value != .room(id) }
                    default: break
                    }
                    state.apply(frame)
                    if let chat = notificationChat {
                        switch chat {
                        case .bot(let bot) where state.bot(forThread: bot.threadId)?.id != bot.id:
                            notificationChat = nil
                        case .room(let room) where state.room(forThread: room.threadId)?.id != room.id:
                            notificationChat = nil
                        default: break
                        }
                    }
                    if case let .notify(notification) = frame.frame {
                        NotificationCoordinator.shared.deliver(notification, sequence: frame.seq, connectionID: client.connection.id,
                                                               computerName: client.connection.name,
                                                               live: LiveReplyNotices.isLive(sequence: frame.seq, after: lastSequence))
                    }
                    if let seq = frame.seq, let prior = lastSequence, seq > prior { lastSequence = seq }
                    NotificationCoordinator.shared.setBadge(state.messageNotices().badgeCount(unreadConversations: state.unreadCount))
                    state.advance(to: frame.seq)
                }
                guard !Task.isCancelled, generation == streamGeneration, revision == clientRevision else { return }
                invalidatePairedRead()
                log.notice("stream ended without an error")
                streamInterrupted(nil, client: client, revision: revision)
            } catch let error as APIError where error.isUnauthorized {
                guard !Task.isCancelled, generation == streamGeneration, revision == clientRevision else { return }
                invalidatePairedRead()
                log.error("stream refused: unauthorized")
                rejectCurrentSession(revision)
                return
            } catch {
                if Task.isCancelled || error is CancellationError || generation != streamGeneration || revision != clientRevision {
                    log.info("stream closed by us")
                    return
                }
                invalidatePairedRead()
                log.error("stream failed")
                streamInterrupted(error, client: client, revision: revision)
            }

            if Task.isCancelled { return }
            if isMobileAccount, let liveSince, liveSince.duration(to: .now) >= .seconds(15) {
                reconnectDelay = 0
                continue
            }
            reconnectDelay = reconnectDelay == 0 ? 1 : min(reconnectDelay * 2, 15)
            try? await Task.sleep(nanoseconds: reconnectDelay * 1_000_000_000)
        }
    }

    private func hydrate(using client: CompanionClient, recovery: Bool = false, navigationBot: String? = nil) async throws {
        let generation = streamGeneration
        defer { if streamGeneration == generation { loadingWork = [] } }
        for _ in 0..<2 {
            let expectedCursor = state.cursor
            let epoch = pairedReadStreamEpoch
            let live = hasActivePairedReadSession
            let revision = clientRevision
            func isSameSnapshotScope() -> Bool {
                guard streamGeneration == generation, clientRevision == revision,
                      self.client?.connection.id == client.connection.id,
                      pairedReadStreamEpoch == epoch, hasActivePairedReadSession == live else { return false }
                return !live || isCurrentPairedReadScope(connectionID: client.connection.id, revision: revision, streamEpoch: epoch)
            }
            // Only an explicit navigation request can follow an offline-to-live
            // transition. Never repeat a write or continue on a different client.
            func canResumeNavigation() -> Bool {
                navigationBot != nil && !live && hasActivePairedReadSession &&
                    streamGeneration == generation && clientRevision == revision &&
                    self.client?.connection.id == client.connection.id
            }
            let fleet: Fleet
            let waiting: [String: ThreadPage]
            do {
                let reader = navigationBot != nil && !live ? client.navigationReader : client
                fleet = try await reader.fleet(messages: 50)
                try Task.checkCancellation()
                guard isSameSnapshotScope() else {
                    guard canResumeNavigation() else { throw CancellationError() }
                    if let navigationBot, state.bot(navigationBot) != nil { return }
                    continue
                }
                if expectedCursor == nil && !isMobileAccount { loadingWork = fleet.loadingWork }
                waiting = try await reader.waitingPages(for: fleet, limit: 50)
                try Task.checkCancellation()
            } catch {
                try Task.checkCancellation()
                guard let failure = error as? URLError,
                      [.networkConnectionLost, .notConnectedToInternet, .timedOut, .cannotConnectToHost,
                       .cannotFindHost, .dnsLookupFailed].contains(failure.code),
                      canResumeNavigation() else { throw error }
                if let navigationBot, state.bot(navigationBot) != nil { return }
                continue
            }
            guard isSameSnapshotScope() else {
                guard canResumeNavigation() else { throw CancellationError() }
                if let navigationBot, state.bot(navigationBot) != nil { return }
                continue
            }
            if recovery && status == .live && state.streaming.isEmpty &&
                state.bots == fleet.bots && state.rooms == fleet.groups && state.planOnly == fleet.planOnly &&
                state.hasSameSectionOrder(as: fleet) { return }
            guard state.hydrate(fleet, waitingThreads: waiting,
                                ifCursorMatches: expectedCursor, retainingAccountHistory: isMobileAccount,
                                preservingLiveDraftEdits: live) else { continue }
            warmWorkspace(using: client, generation: generation)
            log.info("hydrated \(fleet.bots.count, privacy: .public) bots, \(fleet.groups.count, privacy: .public) rooms")
            NotificationCoordinator.shared.setBadge(state.messageNotices().badgeCount(unreadConversations: state.unreadCount))
            if recovery {
                state.streaming.removeAll()
                if status == .live { return }
            }
            let runtime = runtimeGeneration
            stopSteeringRead()
            steeringTask = Task { [weak self] in
                guard !Task.isCancelled else { return }
                let engines = (try? await client.instances()) ?? []
                guard let self, self.streamGeneration == generation,
                      self.isCurrent(client, generation: runtime) else { return }
                self.pairedRecipients = Dictionary(grouping: engines, by: \.instanceId).compactMapValues {
                    $0.count == 1 ? $0.first?.pairedModelRecipients : nil
                }
                self.steeringInstanceIds = Set(
                    engines.filter { $0.capabilities?.queueing == true }.map(\.instanceId)
                )
            }
            return
        }
        throw APIError.status(code: 409, message: AppLanguage.message("Conversations changed while loading. Please try opening this notification again."))
    }

    private func warmWorkspace(using client: CompanionClient, generation: Int) {
        previewTask?.cancel()
        guard !isMobileAccount else { return }
        let revision = clientRevision
        let threads = state.workspacePreviews()
        previewTask = Task(priority: .utility) { [weak self] in
            for thread in threads {
                guard !Task.isCancelled, self?.clientRevision == revision,
                      self?.streamGeneration == generation else { return }
                do {
                    let page = try await client.messages(threadId: thread, limit: 50)
                    guard !Task.isCancelled, self?.clientRevision == revision,
                          self?.streamGeneration == generation else { return }
                    self?.state.installWorkspacePreview(page, threadId: thread)
                } catch let error as APIError where error.isUnauthorized { return }
                catch { if Task.isCancelled { return } }
            }
        }
    }

    // Unauthorized credentials must not trigger an address failover.
    private func failureMessage(for error: Error) -> String {
        guard let connection else { return error.localizedDescription }
        let failed = rotation.currentEndpoint ?? connection.activeEndpoint ??
            CompanionEndpoint.direct(host: connection.host, port: connection.port, priority: 10_000)
        var next: String?
        if let candidate = rotation.advanceEndpoint(after: error), let token {
            client = CompanionClient(connection: connection.dialing(candidate), token: token)
            next = candidate.displayAddress
            log.info("advancing to companion route \(candidate.url, privacy: .public)")
        }
        if let urlError = error as? URLError {
            return ConnectionAdvice.message(
                for: urlError.code,
                host: failed?.displayAddress ?? connection.host,
                port: failed?.port ?? connection.port,
                tryingNext: next
            )
        }
        if let apiError = error as? APIError,
           case let .status(code, _) = apiError,
           ConnectionAdvice.shouldTryAnotherRoute(after: error) {
            return ConnectionAdvice.message(
                forGatewayStatus: code,
                host: failed?.displayAddress ?? connection.host,
                tryingNext: next
            )
        }
        return error.localizedDescription
    }

    private func rememberWorkingRoute() {
        guard let winner = rotation.currentEndpoint, var updated = connection,
              updated.activeEndpoint?.url != winner.url else { return }
        updated.promote(winner)
        persistActiveConnection(updated)
    }

    /// Learn routes enabled after this phone originally paired. The endpoint
    /// response is authenticated with the existing device token and is a
    /// replacement snapshot, but failure is deliberately non-fatal: older
    /// sidecars return 404 and a transient refresh error must not tear down a
    /// perfectly healthy event stream.
    private func refreshConnectionMetadata(using sourceClient: CompanionClient) {
        guard connection?.pairedWithServer != true, let connectionID = connection?.id else { return }
        let workingEndpoint = rotation.currentEndpoint ?? sourceClient.connection.activeEndpoint
        endpointRefreshTask?.cancel()
        endpointRefreshTask = Task { [weak self] in
            do {
                let metadata = try await sourceClient.connectionMetadata()
                try Task.checkCancellation()
                guard let self,
                      self.connection?.id == connectionID,
                      self.client?.connection.baseURL == sourceClient.connection.baseURL,
                      var updated = self.connection
                else { return }

                updated.reconcile(metadata)
                self.persistActiveConnection(updated)

                // An authenticated live connection must not be downgraded to cleartext.
                let liveRoutes = workingEndpoint.map { route in
                    [route] + updated.orderedEndpoints.filter { $0.url != route.url }
                } ?? updated.orderedEndpoints
                self.rotation = CandidateRotation(endpoints: liveRoutes)
                log.info("refreshed \(metadata.endpoints.count, privacy: .public) companion routes")
            } catch is CancellationError {
                return
            } catch {
                log.debug("endpoint refresh unavailable: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    @discardableResult
    func updateAddress(_ text: String) -> Bool {
        guard var updated = connection, let parsed = Connection.parse(text) else { return false }
        guard let endpoint = parsed.activeEndpoint ?? CompanionEndpoint.direct(
            host: parsed.host,
            port: parsed.port,
            priority: 0
        ) else { return false }
        updated.resetRoutePolicy(selecting: endpoint)
        persistActiveConnection(updated)
        rotation = CandidateRotation(endpoints: updated.orderedEndpoints)
        if let token {
            client = CompanionClient(connection: updated.dialing(endpoint), token: token)
        }
        restartStream()
        connect()
        return true
    }


    func send(_ text: String, to chat: Chat) async {
        guard allowsAI else { return }
        if isMobileAccount, case let .bot(bot) = chat, bot.chiefOfStaff == true, AccountAgentBatch.attempted(text) { return }
        let generation = runtimeGeneration
        await perform { client in
            let authorized = self.chatAuthorization(for: client)
            let beforeDispatch: @Sendable () async throws -> Void = {
                guard await authorized() else { throw CancellationError() }
            }
            let queueRevision = chat.isBot ? self.state.botQueueRevision : nil
            let receipt: SendReceipt
            switch chat {
            case let .bot(bot):
                receipt = try await client.send(text: text, toBot: bot.id, threadId: bot.threadId, beforeDispatch: beforeDispatch)
            case let .room(room):
                receipt = try await client.send(text: text, toRoom: room.id, threadId: room.threadId, beforeDispatch: beforeDispatch)
            }
            try self.requireCurrent(client, generation: generation)
            self.record(receipt, text: text, fallbackThreadId: chat.threadId, botQueueRevision: queueRevision)
        }
    }

    private func record(_ receipt: SendReceipt, text: String, fallbackThreadId: String, botQueueRevision: Int?) {
        guard case let .queued(queueId, threadId) = receipt else { return }
        state.rememberQueued(
            QueuedSend(queueId: queueId, text: text),
            inThread: threadId.isEmpty ? fallbackThreadId : threadId,
            ifBotQueueRevisionMatches: botQueueRevision
        )
    }

    func send(
        text: String,
        attachments: [PendingMessageAttachment],
        to chat: Chat,
        draftScope: CompanionClient.DraftScope? = nil,
        expectedRevision: UUID? = nil,
        approvedLiveRevision: UUID? = nil,
        prepareScopedSend: (() -> Bool)? = nil,
        scopeRefused: (() -> Void)? = nil,
        scopeUnavailable: (() -> Void)? = nil,
        personalApproved: Bool = false,
        sendUnadmitted: (() -> Void)? = nil
    ) async -> Bool {
        let revision = clientRevision
        guard allowsAI, !chat.shopReadOnly else { return false }
        if isMobileAccount, case let .bot(bot) = chat, bot.chiefOfStaff == true, AccountAgentBatch.attempted(text) { return false }
        let hintRevision = questionConsent?.profile.revision
        let mobileSend = isMobileAccount || draftScope != nil
        guard expectedRevision == nil || expectedRevision == clientRevision else { return false }
        guard let client else {
            actionError = AppLanguage.message("This computer is offline.")
            return false
        }
        let generation = runtimeGeneration
        let attempt = UUID()
        let authorized = chatAuthorization(for: client, approvedLiveRevision: approvedLiveRevision)
        guard authorized() else { return false }
        let beforeDispatch: @Sendable () async throws -> Void = {
            guard await authorized() else { throw SharingRevokedBeforeDispatch() }
        }
        var pendingDraft: AttachmentDraftKey?
        let dispatch = MessageDispatch()
        defer {
            if let pendingDraft, !dispatch.started {
                if mobileSend {
                    _ = mobileSendIDs.confirmUnadmitted(pendingDraft, scope: draftScope, revision: revision, attempt: attempt)
                } else {
                    attachmentSendIDs.confirmUnadmitted(pendingDraft, attempt: attempt)
                }
            }
        }
        actionError = nil
        do {
            try AttachmentPolicy.validate(attachments)
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty || !attachments.isEmpty else {
                actionError = AppLanguage.message("Write a message or attach a file first.")
                return false
            }

            if mobileSend, trimmed.utf8.count > 8192 {
                actionError = Self.oversizedMessage
                return false
            }
            if attachments.contains(where: { $0.kind == .image }) {
                let capable: Set<String>
                do {
                    capable = try await client.imageCapableInstanceIDs()
                } catch APIError.status(code: 404, message: _) {
                    try requireCurrent(client, generation: generation)
                    actionError = AppLanguage.message("Update StartupBot on this computer before sending images.")
                    return false
                }
                try requireCurrent(client, generation: generation)
                guard imageSupported(by: chat, capableInstances: capable) else {
                    actionError = imageCompatibilityMessage(for: chat)
                    return false
                }
            }

            let destination: MessageDestination
            switch chat {
            case let .bot(bot):
                destination = .bot(id: bot.id, threadId: bot.threadId)
            case let .room(room):
                destination = .room(id: room.id, threadId: room.threadId)
            }
            let draftKey = AttachmentDraftKey(
                destination: destination,
                textBytes: Data(text.utf8),
                attachmentIDs: attachments.map(\.id)
            )
            let fullMessage = AppLanguage.message(LocalizedStringResource("New messages are paused because 20 sends are unconfirmed. Check chat history and usage. If you still need to send one, retry it unchanged in the same chat and saving mode. A server acknowledgement frees a slot. If unsure, contact support before resending. Restarting loses retry IDs and can lead to duplicate charges.", table: "StartupBotMobile"))
            var pairedID: String?
            if !mobileSend {
                guard let reserved = attachmentSendIDs.reserve(draftKey, attempt: attempt) else {
                    actionError = fullMessage
                    return false
                }
                pendingDraft = draftKey
                pairedID = reserved
            } else if !mobileSendIDs.canReserve(draftKey, scope: draftScope, revision: revision) {
                actionError = fullMessage
                return false
            }
            var uploaded: [SharedAttachmentReference] = []
            uploaded.reserveCapacity(attachments.count)
            for attachment in attachments {
                try Task.checkCancellation()
                guard authorized() else { return false }
                let mime = AttachmentPolicy.normalizedMIME(attachment.mime)
                switch attachment.kind {
                case .image:
                    let path = try await client.uploadImage(
                        data: attachment.data,
                        mime: mime,
                        uploadId: attachment.id.uuidString,
                        beforeDispatch: beforeDispatch
                    )
                    try requireCurrent(client, generation: generation)
                    uploaded.append(SharedAttachmentReference(
                        path: path,
                        kind: .image,
                        displayName: attachment.name
                    ))
                case .file:
                    let file = try await client.uploadFile(
                        data: attachment.data,
                        name: attachment.name,
                        mime: mime,
                        uploadId: attachment.id.uuidString,
                        beforeDispatch: beforeDispatch
                    )
                    try requireCurrent(client, generation: generation)
                    uploaded.append(SharedAttachmentReference(
                        path: file.path,
                        kind: .file,
                        displayName: file.name
                    ))
                }
            }

            let message = SharedMessageComposer.compose(
                instruction: text,
                text: [],
                urls: [],
                attachments: uploaded
            )
            guard authorized() else { return false }
            if prepareScopedSend != nil {
                guard revision == clientRevision, (localDrafts?.enabled == true) == (draftScope != nil) else { return false }
            }
            let sendID: String
            var approvedModel: String?
            let reconcilePersonal = personalApproved && mobileSendIDs.isRetry(draftKey, scope: draftScope, revision: revision)
            if mobileSend {
                guard revision == clientRevision else { return false }
                switch mobileSendIDs.admission(text: message, message: draftKey, scope: draftScope, revision: revision) {
                case .oversized:
                    actionError = Self.oversizedMessage
                    return false
                case .full:
                    actionError = fullMessage
                    return false
                case .ready: break
                }
                if isMobileAccount, case let .bot(bot) = chat {
                    approvedModel = bot.tasks?.first(where: { $0.threadId == bot.threadId })?.modelSelection?.approvedMobileModel
                }
                guard mobileSendIDs.permitsModel(approvedModel, message: draftKey, scope: draftScope, revision: revision) else {
                    actionError = AppLanguage.message(LocalizedStringResource("The previous send is unconfirmed. Check chat history and select the original model to retry.", table: "AccountWorkspace"))
                    return false
                }
                guard draftScope == nil || prepareScopedSend?() != false, revision == clientRevision,
                      let reserved = mobileSendIDs.reserve(draftKey, scope: draftScope, revision: revision,
                                                           attempt: attempt, approvedModel: approvedModel) else { return false }
                pendingDraft = draftKey
                sendID = reserved.id
                approvedModel = reserved.approvedModel
            } else {
                guard let pairedID else { return false }
                sendID = pairedID
            }
            let queueRevision = chat.isBot ? state.botQueueRevision : nil
            guard authorized() else { return false }
            if mobileSend { refreshBufferedAccount(using: client, revision: revision, delay: 1) }
            let receipt: SendReceipt
            if personalApproved {
                guard isMobileAccount, case let .bot(bot) = chat, chat.personalOpenAI, attachments.isEmpty else { return false }
                dispatch.started = true
                receipt = try await client.sendPersonalText(message, bot: bot.id, thread: bot.threadId, id: sendID,
                    scope: draftScope, retry: reconcilePersonal, authorize: authorized)
            } else {
                guard !chat.personalOpenAI else { return false }
                if mobileSend, case let .bot(bot) = chat, let scope = phoneTwinScope, attachments.isEmpty,
                   DeviceSource.allowsChatMemory(message) {
                    let chief = bot.chiefOfStaff == true
                    let references = await Task.detached {
                        (try? scope.owner.chatReferences(message, chief: chief)) ?? []
                    }.value
                    guard phoneTwinScope == scope, authorized() else { throw SharingRevokedBeforeDispatch() }
                    receipt = try await client.send(text: message, to: destination, sendId: sendID, draftScope: draftScope,
                        requireAcknowledgement: true, approvedModel: approvedModel, localMemory: references) { [weak self] in
                        if !references.isEmpty {
                            guard (try? scope.owner.chatReferences(message, chief: chief)) == references else { throw SharingRevokedBeforeDispatch() }
                        }
                        try Task.checkCancellation()
                        guard let self else { throw CancellationError() }
                        try await MainActor.run {
                            guard self.phoneTwinScope == scope, authorized() else { throw SharingRevokedBeforeDispatch() }
                            dispatch.started = true
                        }
                    }
                } else {
                    receipt = try await client.send(text: message, to: destination, sendId: sendID, draftScope: draftScope,
                                                    requireAcknowledgement: mobileSend, approvedModel: approvedModel) {
                        try await MainActor.run {
                            guard authorized() else { throw SharingRevokedBeforeDispatch() }
                            dispatch.started = true
                        }
                    }
                }
            }
            try requireCurrent(client, generation: generation)
            if mobileSend, chat.isBot, attachments.isEmpty, let consent = questionConsent,
               consent.revision == clientRevision, consent.profile.revision == hintRevision, consent.profile.settings.questions == true,
               let code = QuestionHints.current?.match(trimmed), let id = connection?.id {
                Task { [weak self] in
                    guard let self, self.questionConsent?.profile.revision == consent.profile.revision,
                          self.clientRevision == consent.revision else { return }
                    try? await self.mobileAccountRequest(connectionID: id) { api in
                        try await api.recordQuestion(code, profile: consent.profile)
                    }
                }
            }
            record(
                receipt,
                text: trimmed.isEmpty ? message : trimmed,
                fallbackThreadId: chat.threadId,
                botQueueRevision: queueRevision
            )
            if mobileSend {
                mobileSendIDs.acknowledge(sendID, message: draftKey, scope: draftScope, revision: revision)
                refreshBufferedAccount(using: client, revision: revision, delay: 0)
            } else {
                attachmentSendIDs.acknowledge(sendID, message: draftKey)
            }
            actionError = nil
            return true
        } catch is CancellationError {
            return false
        } catch let error as APIError where error.isUnauthorized {
            guard isCurrent(client, generation: generation) else { return false }
            rejectCurrentSession(revision)
            actionError = error.localizedDescription
            return false
        } catch {
            guard isCurrent(client, generation: generation) else { return false }
            let personalFailure = error as? CompanionClient.PersonalSendNotDispatched
            let notDispatched = error is SharingRevokedBeforeDispatch || personalFailure != nil
            if !mobileSend, error is CompanionClient.PairedSendRefusal, let pendingDraft {
                attachmentSendIDs.confirmUnadmitted(pendingDraft, attempt: attempt)
            }
            let unadmitted = !dispatch.started || notDispatched || error is CompanionClient.ScopedSendRefusal
            if unadmitted, let pendingDraft, draftScope == nil || sendUnadmitted == nil {
                _ = mobileSendIDs.confirmUnadmitted(pendingDraft, scope: draftScope, revision: revision, attempt: attempt)
            }
            let needsScopeCheck: Bool
            if case APIError.status(let code, _) = error { needsScopeCheck = code == 404 || code == 409 }
            else { needsScopeCheck = unadmitted }
            if let draftScope, needsScopeCheck, scopeRefused != nil || scopeUnavailable != nil || sendUnadmitted != nil {
                do {
                    let current = try await verifiedDraftScope(thread: chat.threadId, revision: revision)
                    guard isCurrent(client, generation: generation), revision == clientRevision else { return false }
                    if current != draftScope {
                        scopeRefused?()
                    } else if unadmitted, let pendingDraft, sendUnadmitted != nil,
                              mobileSendIDs.confirmUnadmitted(pendingDraft, scope: draftScope, revision: revision, attempt: attempt) {
                        sendUnadmitted?()
                    }
                } catch {
                    guard isCurrent(client, generation: generation), revision == clientRevision else { return false }
                    scopeUnavailable?()
                }
            }
            if notDispatched && personalFailure?.cause == nil { return false }
            let failure: Error = personalFailure?.cause ?? error
            if isMobileAccount, case APIError.status(402, _) = failure {
                actionError = AppLanguage.message(LocalizedStringResource("Not enough StartupBot credit for this chat. Your personal API balance is separate.", table: "StartupBotMobile"))
            } else {
                actionError = failure.localizedDescription
            }
            return false
        }
    }

    private func imageSupported(by chat: Chat, capableInstances: Set<String>) -> Bool {
        switch chat {
        case let .bot(bot):
            return capableInstances.contains(bot.currentTaskModelSelection.instanceId)
        case let .room(room):
            return !room.memberIds.isEmpty && room.memberIds.allSatisfy { id in
                guard let bot = state.bot(id) else { return false }
                return capableInstances.contains(bot.modelSelection.instanceId)
            }
        }
    }

    private func imageCompatibilityMessage(for chat: Chat) -> String {
        switch chat {
        case let .bot(bot):
            return "\(bot.name)'s current model doesn't support images. Choose another model or remove the image."
        case .room:
            return AppLanguage.message("Every bot that may answer in this channel must use a model that supports images.")
        }
    }

    func fetchAttachment(
        threadId: String,
        messageId: String,
        path: String,
        cacheResult: Bool = false
    ) async throws -> DownloadedFile {
        guard let client else {
            throw APIError.transport(AppLanguage.message("This computer is offline."))
        }
        let cacheKey = "\(threadId)\u{1F}\(messageId)\u{1F}\(path)"
        if cacheResult,
           let cached = attachmentCache.object(forKey: cacheKey as NSString) {
            return cached.value
        }
        let generation = attachmentCacheGeneration
        do {
            let download = try await client.downloadFile(
                threadId: threadId,
                messageId: messageId,
                path: path
            )
            try Task.checkCancellation()
            guard generation == attachmentCacheGeneration else { throw CancellationError() }
            if cacheResult {
                attachmentCache.setObject(
                    CachedAttachmentDownload(download),
                    forKey: cacheKey as NSString,
                    cost: download.data.count
                )
            }
            return download
        } catch let error as APIError where error.isUnauthorized {
            // An old computer's unauthorized response cannot invalidate the selected computer's session.
            guard generation == attachmentCacheGeneration, !Task.isCancelled else {
                throw CancellationError()
            }
            status = .unauthorized
            throw error
        } catch {
            if Task.isCancelled || generation != attachmentCacheGeneration {
                throw CancellationError()
            }
            throw error
        }
    }

    func prepareAttachmentPreview(
        threadId: String,
        messageId: String,
        path: String,
        cacheResult: Bool = false
    ) async throws -> DownloadedFile {
        let generation = attachmentCacheGeneration
        let download = try await fetchAttachment(
            threadId: threadId,
            messageId: messageId,
            path: path,
            cacheResult: cacheResult
        )
        try Task.checkCancellation()
        let preparation = Task.detached(priority: .userInitiated) {
            try Self.materializePreview(download: download, filename: download.filename)
        }
        let prepared = try await withTaskCancellationHandler {
            try await preparation.value
        } onCancel: {
            preparation.cancel()
        }
        do {
            try Task.checkCancellation()
            guard generation == attachmentCacheGeneration else { throw CancellationError() }
            return prepared
        } catch {
            Self.removePreview(at: prepared.localURL)
            throw error
        }
    }

    func nativeFileReviewScope(target: NativeFileReviewTarget) -> NativeFileReviewScope? {
        guard hasActivePairedReadSession, let connection, !connection.pairedWithServer,
              let token, !token.isEmpty, state.bot(forThread: target.threadId)?.id == target.botId,
              state.visibleTranscript(forThread: target.threadId).contains(where: {
                  $0.id == target.messageId && $0.kind == .text && $0.role == .bot
              }) else { return nil }
        return NativeFileReviewScope(target: target, connectionId: connection.id, revision: clientRevision, streamEpoch: pairedReadStreamEpoch)
    }

    func nativeFileReviewIsCurrent(_ scope: NativeFileReviewScope) -> Bool {
        nativeFileReviewScope(target: scope.target) == scope
    }

    private func fileReviewSessionIsCurrent(_ scope: NativeFileReviewScope) -> Bool {
        isCurrentPairedReadScope(connectionID: scope.connectionId, revision: scope.revision, streamEpoch: scope.streamEpoch)
    }

    func loadNativeFileReview(_ scope: NativeFileReviewScope) async -> NativeFileReviewSnapshot? {
        guard nativeFileReviewIsCurrent(scope), let client else { return nil }
        do {
            let snapshot = try await client.downloadFileForReview(scope.target)
            guard !Task.isCancelled, nativeFileReviewIsCurrent(scope) else { return nil }
            return snapshot
        } catch {
            if !Task.isCancelled, fileReviewSessionIsCurrent(scope), (error as? APIError)?.isUnauthorized == true {
                rejectCurrentSession(scope.revision)
            }
            return nil
        }
    }

    func nativeFileReviewAttempts(_ review: NativeFileReviewSend, scope: NativeFileReviewScope) -> Int {
        guard scope.target == review.target, nativeFileReviewIsCurrent(scope) else { return 2 }
        return nativeReviewAttempts[review.payloadDigest]?.count ?? (nativeReviewAttempts.count >= 16 ? 2 : 0)
    }

    func sendNativeFileReview(_ review: NativeFileReviewSend, scope: NativeFileReviewScope) async -> Bool {
        guard scope.target == review.target, nativeFileReviewIsCurrent(scope), allowsAI, let client else { return false }
        let digest = review.payloadDigest
        let previous = nativeReviewAttempts[digest]
        guard (previous?.count ?? 0) < 2, previous?.inFlight != true,
              previous != nil || nativeReviewAttempts.count < 16,
              let exact = review.reusingSendID(previous?.id ?? review.sendId) else { return false }
        nativeReviewAttempts[digest] = NativeReviewAttempt(id: exact.sendId, count: (previous?.count ?? 0) + 1, inFlight: true)
        defer {
            if fileReviewSessionIsCurrent(scope), nativeReviewAttempts[digest]?.id == exact.sendId {
                nativeReviewAttempts[digest]?.inFlight = false
            }
        }
        let queueRevision = state.botQueueRevision
        do {
            let receipt = try await client.sendFileReview(exact)
            guard !Task.isCancelled, nativeFileReviewIsCurrent(scope), allowsAI else { return false }
            nativeReviewAttempts.removeValue(forKey: digest)
            record(receipt, text: "", fallbackThreadId: scope.target.threadId, botQueueRevision: queueRevision)
            return true
        } catch {
            if !Task.isCancelled, fileReviewSessionIsCurrent(scope), (error as? APIError)?.isUnauthorized == true {
                rejectCurrentSession(scope.revision)
            }
            return false
        }
    }

    func downloadFile(
        threadId: String,
        messageId: String,
        path: String
    ) async -> DownloadedFile? {
        let generation = attachmentCacheGeneration
        actionError = nil
        do {
            let download = try await prepareAttachmentPreview(
                threadId: threadId,
                messageId: messageId,
                path: path
            )
            actionError = nil
            return download
        } catch is CancellationError {
            return nil
        } catch {
            if !Task.isCancelled, generation == attachmentCacheGeneration { actionError = error.localizedDescription }
            return nil
        }
    }

    private func resetAttachmentCache() {
        attachmentCacheGeneration += 1
        attachmentCache.removeAllObjects()
    }

    nonisolated private static func materializePreview(
        download: DownloadedFile,
        filename: String
    ) throws -> DownloadedFile {
        let manager = FileManager.default
        let root = manager.temporaryDirectory
            .appendingPathComponent("OpenMausBotFilePreviews", isDirectory: true)
        let directory = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try Task.checkCancellation()
        try manager.createDirectory(
            at: directory,
            withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        )
        let fileURL = directory.appendingPathComponent(filename, isDirectory: false)
        do {
            try download.data.write(
                to: fileURL,
                options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
            )
            try Task.checkCancellation()
            return DownloadedFile(
                data: download.data,
                filename: filename,
                contentType: download.contentType,
                localURL: fileURL
            )
        } catch {
            try? manager.removeItem(at: directory)
            throw error
        }
    }

    nonisolated private static func removePreview(at fileURL: URL?) {
        guard let fileURL else { return }
        try? FileManager.default.removeItem(at: fileURL.deletingLastPathComponent())
    }

    private static func removeStaleFilePreviews() {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("OpenMausBotFilePreviews", isDirectory: true)
        try? FileManager.default.removeItem(at: root)
    }

    // An answer carries user content. Tool decisions carry only allow/deny,
    // and must remain available even after sharing has been revoked.
    private func canRespond(_ behavior: String) -> Bool {
        if behavior == "allow" || behavior == "deny" { return true }
        if behavior == "answer" && allowsAI { return true }
        actionError = AppLanguage.message("Open chat to answer")
        return false
    }

    func answer(chat: Chat, card: OptionCard, choice: String, rememberingPermission: Bool = false) async {
        let generation = runtimeGeneration
        guard let requestId = card.requestId else { return }
        let behavior = OptionCard.responseBehavior(for: choice, isPermission: card.isPermission)
        await perform { client in
            if rememberingPermission || card.shouldRememberPermission(for: choice) {
                guard card.isPermission, behavior == "allow", let key = card.allowKey, case let .bot(bot) = chat else {
                    throw APIError.status(code: 409, message: AppLanguage.message("This request cannot create a standing permission."))
                }
                try await client.alwaysAllow(botId: bot.id, key: key, threadId: chat.threadId)
                try self.requireCurrent(client, generation: generation)
            }
            guard self.canRespond(behavior) else { return }
            try await client.respond(
                threadId: chat.threadId,
                requestId: requestId,
                behavior: behavior,
                message: behavior == "answer" ? choice : nil,
                reviewedSha256: behavior == "allow" ? card.skillRequest?.reviewedSha256 : nil
            )
        }
    }

    /// Synchronously seal a credential before the caller starts an async
    /// request. The caller can then erase its input immediately and retain
    /// only this ciphertext value for an exact, idempotent retry.
    func prepareCredential(
        _ value: String,
        chat: Chat,
        message: Message,
        secret: SecretRequestCardData
    ) throws -> PreparedPhoneCredential {
        guard let client, let connection else {
            throw APIError.transport(AppLanguage.message("This computer is offline."))
        }
        guard let publicKey = connection.secretPublicKey,
              let deviceId = connection.companionDeviceId,
              let target = secret.target,
              let requestKey = secret.requestKey
        else { throw PhoneSecretError.unavailable }
        guard client.connection.activeEndpoint?.protectsCredentials == true else {
            throw PhoneSecretError.insecureTransport
        }

        let botId = try credentialBotID(chat: chat, message: message)
        let context = PhoneSecretRequestContext(
            deviceId: deviceId,
            botId: botId,
            threadId: chat.threadId,
            messageId: message.id,
            target: target,
            requestKey: requestKey
        )
        let keyId = try PhoneSecretCrypto.publicKeyId(publicKey)
        let requestIdentity = phoneCredentialRequestIdentity(
            connectionID: connection.id,
            botID: botId,
            context: context,
            keyID: keyId
        )
        if let prepared = preparedPhoneCredentials[requestIdentity] {
            return prepared
        }
        let envelope = try PhoneSecretCrypto.encrypt(
            value,
            publicKey: publicKey,
            context: context
        )

        let prepared = PreparedPhoneCredential(
            requestIdentity: requestIdentity,
            connectionID: connection.id,
            botID: botId,
            messageID: message.id,
            envelope: envelope
        )
        preparedPhoneCredentials[requestIdentity] = prepared
        return prepared
    }

    func preparedCredential(
        chat: Chat,
        message: Message,
        secret: SecretRequestCardData
    ) -> PreparedPhoneCredential? {
        guard let connection,
              let publicKey = connection.secretPublicKey,
              let deviceId = connection.companionDeviceId,
              let target = secret.target,
              let requestKey = secret.requestKey,
              let botId = try? credentialBotID(chat: chat, message: message),
              let keyId = try? PhoneSecretCrypto.publicKeyId(publicKey)
        else { return nil }
        let context = PhoneSecretRequestContext(
            deviceId: deviceId,
            botId: botId,
            threadId: chat.threadId,
            messageId: message.id,
            target: target,
            requestKey: requestKey
        )
        return preparedPhoneCredentials[phoneCredentialRequestIdentity(
            connectionID: connection.id,
            botID: botId,
            context: context,
            keyID: keyId
        )]
    }

    func discardPreparedCredential(_ prepared: PreparedPhoneCredential) {
        if preparedPhoneCredentials[prepared.requestIdentity] == prepared {
            preparedPhoneCredentials.removeValue(forKey: prepared.requestIdentity)
        }
    }

    private func credentialBotID(chat: Chat, message: Message) throws -> String {
        switch chat {
        case let .bot(bot): return bot.id
        case .room:
            guard let sender = message.from?.botId else {
                throw PhoneSecretError.invalidRequest
            }
            return sender
        }
    }

    private func phoneCredentialRequestIdentity(
        connectionID: String,
        botID: String,
        context: PhoneSecretRequestContext,
        keyID: String
    ) -> String {
        [
            connectionID,
            keyID,
            botID,
            context.threadId,
            context.messageId,
            context.target,
            context.requestKey,
        ].joined(separator: "\u{0}")
    }

    func provideCredential(_ prepared: PreparedPhoneCredential) async throws {
        let requestGeneration = runtimeGeneration
        guard let client, let connection else {
            throw APIError.transport(AppLanguage.message("This computer is offline."))
        }
        guard connection.id == prepared.connectionID,
              connection.companionDeviceId == prepared.envelope.deviceId,
              let publicKey = connection.secretPublicKey,
              (try? PhoneSecretCrypto.publicKeyId(publicKey)) == prepared.envelope.keyId
        else { throw PhoneSecretError.unavailable }
        guard client.connection.activeEndpoint?.protectsCredentials == true else {
            throw PhoneSecretError.insecureTransport
        }

        do {
            try currentResult(try await client.provideCredential(
                botId: prepared.botID,
                messageId: prepared.messageID,
                envelope: prepared.envelope
            ), using: client, generation: requestGeneration)
        } catch {
            try requireCurrent(client, generation: requestGeneration)
            if (error as? APIError)?.isUnauthorized == true { status = .unauthorized }
            throw error
        }
    }

    func answer(
        threadId: String,
        requestId: String,
        choice: String,
        isPermission: Bool,
        reviewedSha256: String? = nil,
        originConnectionID: String? = nil
    ) async {
        await perform {
            if let originConnectionID, $0.connection.id != originConnectionID {
                throw APIError.status(code: 409, message: AppLanguage.message("Select the computer that sent this request before answering it."))
            }
            // Permission cards answer allow/deny; a question answers with
            // the chosen text. The harness tells them apart by `behavior`.
            let behavior = OptionCard.responseBehavior(for: choice, isPermission: isPermission)
            guard self.canRespond(behavior) else { return }
            if behavior != "answer" {
                try await $0.respond(
                    threadId: threadId,
                    requestId: requestId,
                    behavior: behavior,
                    reviewedSha256: behavior == "allow" ? reviewedSha256 : nil
                )
            } else {
                try await $0.respond(threadId: threadId, requestId: requestId, behavior: "answer", message: choice)
            }
        }
    }

    func answerQuestions(chat: Chat, card: OptionCard, form: QuestionAnswerForm, expectedRevision: UUID? = nil) async -> Bool {
        guard expectedRevision == nil || expectedRevision == clientRevision, allowsAI,
              let client, card.isPending, !card.isPermission, let request = card.questionRequest,
              let requestID = card.requestId, let answer = form.answer(in: request) else { return false }
        let generation = runtimeGeneration
        do {
            try currentResult(try await client.respond(threadId: chat.threadId, requestId: requestID, behavior: "answer", message: answer), using: client, generation: generation)
            return true
        } catch {
            guard isCurrent(client, generation: generation) else { return false }
            if (error as? APIError)?.isUnauthorized == true { status = .unauthorized }
            actionError = error.localizedDescription
            return false
        }
    }

    @discardableResult
    func createBot(councilAdvisor: Bool = false) async -> Bot? {
        let greeting = pairedReadStreamEpoch
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do {
            let bot = try currentResult(try await client.createBot(language: AppLanguage.currentLocale.identifier.replacingOccurrences(of: "_", with: "-"), councilAdvisor: councilAdvisor), using: client, generation: requestGeneration)
            guard !councilAdvisor || greeting == pairedReadStreamEpoch else { return nil }
            state.apply(.bot(bot))
            return bot
        } catch {
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
            return nil
        }
    }

    @discardableResult
    func createRoom(name: String?, memberIds: [String]) async -> Room? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do {
            let room = try currentResult(try await client.createRoom(name: name, memberIds: memberIds), using: client, generation: requestGeneration)
            state.apply(.room(room))
            return room
        } catch {
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
            return nil
        }
    }

    func addAdvisors(to current: Room, advisors: [Bot], tasks: [String: String]) async -> Room? {
        let greeting = pairedReadStreamEpoch
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do {
            let room = try currentResult(try await client.addAdvisors(to: current, advisors: advisors, tasks: tasks), using: client, generation: requestGeneration)
            guard greeting == pairedReadStreamEpoch else { return nil }
            state.apply(.room(room))
            return room
        } catch {
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
            return nil
        }
    }

    @discardableResult
    func assignSection(name: String, botIds: [String]) async -> [Bot]? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do {
            let bots = try currentResult(try await client.assignSection(name: name, botIds: botIds), using: client, generation: requestGeneration)
            for bot in bots { state.apply(.bot(bot)) }
            return bots
        } catch {
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
            return nil
        }
    }

    private var lastInterrupt: (thread: String, revision: UUID, turn: String?, instant: ContinuousClock.Instant)?

    func interrupt(bot: Bot, observedTurn: String? = nil) async {
        let turn = bot.tasks?.first { $0.threadId == bot.threadId }?.mobileTurnId ?? observedTurn
        guard turn != nil || (state.liveTurns[bot.threadId] == nil && state.pendingQueued[bot.threadId]?.isEmpty != false) else { return }
        if let lastInterrupt, lastInterrupt.thread == bot.threadId, lastInterrupt.revision == clientRevision,
           lastInterrupt.turn == turn, lastInterrupt.instant.duration(to: .now) < .seconds(1) { return }
        lastInterrupt = (bot.threadId, clientRevision, turn, .now)
        let preference = UserDefaults.standard.string(forKey: PrefKey.language) ?? AppLanguage.system.rawValue
        let language = AppLanguage.resolved(preference).displayLocale().identifier
        await perform { try await $0.interrupt(botId: bot.id, threadId: bot.threadId, turnId: turn, language: language.replacingOccurrences(of: "_", with: "-")) }
    }

    func steerQueued(_ send: QueuedSend, bot: Bot, revision: UUID) async {
        guard !isMobileAccount, revision == clientRevision,
              state.pendingQueued[bot.threadId]?.contains(where: { $0.queueId == send.queueId }) == true else { return }
        await perform { client in
            let steered = try await client.steerQueued(send.queueId, botId: bot.id, threadId: bot.threadId)
            if !steered, revision == self.clientRevision {
                self.actionError = AppLanguage.message("Steer") + " · " + AppLanguage.message("Queued")
            }
        }
    }

    func cancelQueued(_ send: QueuedSend, in chat: Chat) async {
        let requestGeneration = runtimeGeneration
        guard let client else { return }
        let threadId = chat.threadId
        let destination: MessageDestination
        switch chat {
        case let .bot(bot): destination = .bot(id: bot.id, threadId: threadId)
        case let .room(room): destination = .room(id: room.id, threadId: threadId)
        }
        do {
            try currentResult(try await client.cancelQueued(send.queueId, to: destination), using: client, generation: requestGeneration)
            state.forgetQueued(send.queueId, inThread: threadId)
        } catch let error as APIError where error.isUnauthorized {
            if isCurrent(client, generation: requestGeneration) { status = .unauthorized }
        } catch {
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
        }
    }

    func cloudDesktop(for bot: Bot) async throws -> URL {
        let requestGeneration = runtimeGeneration
        guard let client else { throw APIError.transport(AppLanguage.message("This computer is offline.")) }
        do {
            return try currentResult(try await client.cloudDesktop(botId: bot.id), using: client, generation: requestGeneration).url
        } catch {
            try requireCurrent(client, generation: requestGeneration)
            if (error as? APIError)?.isUnauthorized == true { status = .unauthorized }
            throw error
        }
    }

    func markRead(_ chat: Chat, throughId: String) async {
        if !isMobileAccount {
            guard let connectionID = connection?.id else { return }
            _ = await pairedInventoryRead(connectionID: connectionID, revision: clientRevision,
                                          streamEpoch: pairedReadStreamEpoch, allows: { _ in
                self.state.unreadPairedTail(for: chat) == throughId
            }) { origin, confirm in
                switch chat {
                case let .bot(bot):
                    try await origin.markRead(botId: bot.id, threadId: bot.threadId, throughId: throughId, beforeDispatch: confirm)
                case let .room(room):
                    try await origin.markRead(roomId: room.id, threadId: room.threadId, throughId: throughId, beforeDispatch: confirm)
                }
            }
            return
        }
        guard case let .bot(bot) = chat,
              state.bot(bot.id)?.tasks?.contains(where: {
                  $0.threadId == bot.threadId && $0.unreadThroughId == throughId && $0.unread == true
              }) == true,
              state.visibleTranscript(forThread: bot.threadId).contains(where: { $0.id == throughId && $0.role == .bot })
        else { return }
        await perform(quietly: true) {
            try await $0.markRead(botId: bot.id, threadId: bot.threadId, throughId: throughId)
        }
    }

    func loadOlder(threadId: String) async {
        let requestGeneration = runtimeGeneration
        guard let client, let oldest = state.transcript(forThread: threadId).first else { return }
        let revision = state.clearRevisions[threadId]
        do {
            let page = try currentResult(try await client.messages(threadId: threadId, before: oldest.id, limit: 50), using: client, generation: requestGeneration)
            guard state.clearRevisions[threadId] == revision else { return }
            state.prepend(page, toThread: threadId)
        } catch {
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
        }
    }

    func loadThreadIfNeeded(_ threadId: String) async {
        let requestGeneration = runtimeGeneration
        guard let client, !state.hasLoadedPage(forThread: threadId) else { return }
        let revision = state.clearRevisions[threadId]
        do {
            let page = try currentResult(try await client.messages(threadId: threadId), using: client, generation: requestGeneration)
            guard state.clearRevisions[threadId] == revision else { return }
            state.merge(page, intoThread: threadId)
        } catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription } }
    }

    func image(threadId: String, messageId: String) async -> Data? {
        guard let client else { return nil }
        let generation = runtimeGeneration
        return try? currentResult(try await client.image(threadId: threadId, messageId: messageId), using: client, generation: generation)
    }

    func search(_ query: String) async -> [SearchHit] {
        let requestGeneration = runtimeGeneration
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 2, let client else { return [] }
        do { return try currentResult(try await client.search(trimmed), using: client, generation: requestGeneration) }
        catch {
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
            return []
        }
    }

    func open(_ hit: SearchHit, stillVisible: @MainActor () -> Bool = { true }) async -> Chat? {
        let requestGeneration = runtimeGeneration
        guard let client, stillVisible(), !Task.isCancelled else { return nil }
        do {
            if let botId = hit.botId, var bot = state.bot(botId) {
                if bot.threadId != hit.threadId {
                    bot = try currentResult(try await switchBotTask(using: client, botId: bot.id, threadId: hit.threadId), using: client, generation: requestGeneration)
                    guard stillVisible() else { return nil }
                }
                if !hit.onActivePath {
                    let leaf = try currentResult(try await client.setActiveBranch(botId: bot.id, messageId: hit.messageId, threadId: hit.threadId), using: client, generation: requestGeneration)
                    guard stillVisible() else { return nil }
                    state.apply(.thread(threadId: hit.threadId, activeLeafId: leaf))
                }
                try await connectSearchHistory(hit, using: client, generation: requestGeneration)
                guard stillVisible(), isCurrent(client, generation: requestGeneration), state.allowsSearchTarget(hit),
                      let target = state.bot(forThread: hit.threadId), target.id == botId else { return nil }
                focusedMessageId = hit.messageId
                return .bot(target)
            }
            if let groupId = hit.groupId {
                let revision = state.clearRevisions[hit.threadId]
                let epoch = clientRevision
                func targetRoom() -> Room? {
                    guard stillVisible(), clientRevision == epoch, isCurrent(client, generation: requestGeneration),
                          state.clearRevisions[hit.threadId] == revision else { return nil }
                    return state.rooms.first { $0.id == groupId }?.projected(forThread: hit.threadId)
                }
                guard targetRoom() != nil else { return nil }
                let leaf = state.activeLeafIds[hit.threadId]
                let latest = try await client.messages(threadId: hit.threadId)
                guard targetRoom() != nil, !latest.messages.isEmpty else { return nil }
                let landing = SearchLanding(threadID: hit.threadId, messageID: hit.messageId)
                state = landing.mergeSnapshot(latest, into: state, leafAtRequest: leaf)
                try await connectSearchHistory(hit, using: client, generation: requestGeneration)
                guard let room = targetRoom(), state.allowsSearchTarget(hit) else { return nil }
                focusedMessageId = hit.messageId
                return .room(room)
            }
        } catch { if stillVisible(), isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription } }
        return nil
    }

    private func connectSearchHistory(_ hit: SearchHit, using client: CompanionClient, generation: Int) async throws {
        var landing = SearchLanding(threadID: hit.threadId, messageID: hit.messageId)
        guard isCurrent(client, generation: generation) else { throw CancellationError() }
        if landing.isRendered(in: state) { return }
        let revision = state.clearRevisions[hit.threadId]
        if !isMobileAccount || landing.leaf(in: state) == nil {
            let leafAtRequest = landing.leaf(in: state)
            let page = try currentResult(try await client.messages(threadId: hit.threadId, around: hit.messageId), using: client, generation: generation)
            guard state.clearRevisions[hit.threadId] == revision else { throw CancellationError() }
            state = try landing.merge(page, into: state, leafAtRequest: leafAtRequest)
        }
        while let cursor = try landing.next(in: state) {
            let leafAtRequest = landing.leaf(in: state)
            let page: ThreadPage
            switch cursor {
            case .latest:
                page = try currentResult(try await client.messages(threadId: hit.threadId, limit: 200), using: client, generation: generation)
            case let .around(parent):
                page = try currentResult(try await client.messages(threadId: hit.threadId, around: parent, limit: 200), using: client, generation: generation)
            }
            guard state.clearRevisions[hit.threadId] == revision else { throw CancellationError() }
            state = try landing.merge(page, into: state, leafAtRequest: leafAtRequest)
        }
    }

    func consumeFocus(_ messageId: String) {
        if focusedMessageId == messageId { focusedMessageId = nil }
    }

    @discardableResult
    func createTask(for bot: Bot, title: String?) async -> Bot? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do {
            let updated = try currentResult(try await client.createTask(botId: bot.id, title: title), using: client, generation: requestGeneration)
            state.apply(.bot(updated))
            return updated
        } catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return nil }
    }

    private func taskSwitchCheck(using client: CompanionClient, request: UUID, threadId: String,
                                 stillVisible: @escaping @MainActor @Sendable (CompanionState) -> Bool)
        -> @MainActor @Sendable () throws -> Void {
        let generation = runtimeGeneration
        let revision = clientRevision
        let clear = state.clearRevisions[threadId]
        return { [weak self] in
            guard let self, self.isCurrent(client, generation: generation),
                  self.status != .unauthorized, self.clientRevision == revision, self.pendingSwitches[request] != nil,
                  self.state.clearRevisions[threadId] == clear, stillVisible(self.state) else { throw CancellationError() }
        }
    }

    private func switchBotTask(using client: CompanionClient, botId: String, threadId: String) async throws -> Bot {
        guard let original = state.bot(botId) else { throw CancellationError() }
        let request = UUID()
        pendingSwitches[request] = .bot(botId)
        defer { pendingSwitches[request] = nil }
        let check = taskSwitchCheck(using: client, request: request, threadId: threadId) { state in
            guard let current = state.bot(botId), current.yourAccess == original.yourAccess,
                  current.threadId == original.threadId || current.threadId == threadId else { return false }
            return original.tasks?.contains { $0.threadId == threadId } != true ||
                state.bot(forThread: threadId)?.id == botId
        }
        try check()
        let bot = try await client.switchTask(botId: botId, threadId: threadId) { try await check() }
        try check()
        guard bot.id == botId, bot.threadId == threadId, bot.yourAccess == original.yourAccess else {
            throw APIError.status(code: 409, message: AppLanguage.message("That task could not be opened. Try again."))
        }
        state.apply(.bot(bot))
        return bot
    }

    @discardableResult
    private func switchRoomTask(using client: CompanionClient, room: Room, threadId: String) async throws -> Room {
        guard let original = state.rooms.first(where: { $0.id == room.id }),
              original.memberIds == room.memberIds else { throw CancellationError() }
        let request = UUID()
        pendingSwitches[request] = .room(room.id)
        defer { pendingSwitches[request] = nil }
        let check = taskSwitchCheck(using: client, request: request, threadId: threadId) { state in
            guard let current = state.rooms.first(where: { $0.id == room.id }),
                  current.threadId == original.threadId || current.threadId == threadId else { return false }
            return current.memberIds == original.memberIds && state.room(forThread: threadId)?.id == room.id
        }
        try check()
        let updated = try await client.switchTask(groupId: room.id, threadId: threadId) { try await check() }
        try check()
        guard updated.id == room.id, updated.threadId == threadId, updated.memberIds == room.memberIds else {
            throw APIError.status(code: 409, message: AppLanguage.message("That task could not be opened. Try again."))
        }
        state.apply(.room(updated))
        return updated
    }

    @discardableResult
    func switchTask(_ task: BotTask, for bot: Bot) async -> Bot? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do {
            let updated = try currentResult(try await switchBotTask(using: client, botId: bot.id, threadId: task.threadId), using: client, generation: requestGeneration)
            return updated
        } catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return nil }
    }

    var canMoveThreadFolder: Bool { hasActivePairedReadSession }

    func moveThreadFolder(_ task: BotTask, botId: String, projectId: String?,
                          scope: ThreadFolderMoveScope) async -> Bool {
        let generation = runtimeGeneration
        guard !Task.isCancelled, let id = scope.connectionId,
              isCurrentPairedReadScope(connectionID: id, revision: scope.revision, streamEpoch: scope.streamEpoch),
              let client, let bot = state.bot(botId),
              ThreadFolderMovePolicy.accepts(bot: bot, task: task, projectId: projectId) else { return false }
        do {
            let committed = try await client.moveTaskFolder(botId: botId, threadId: task.threadId, projectId: projectId) { [weak self] in
                guard let self else { throw CancellationError() }
                try await self.requireFolderMoveScope(scope, client: client, generation: generation, task: task, botID: botId, projectID: projectId)
            }
            try requireCurrent(client, generation: generation)
            guard committed, isCurrentPairedReadScope(connectionID: id, revision: scope.revision, streamEpoch: scope.streamEpoch) else { return false }
            guard !Task.isCancelled, let latest = state.bot(botId) else { return false }
            return ThreadFolderMovePolicy.confirms(bot: latest, threadId: task.threadId, projectId: projectId)
                || ThreadFolderMovePolicy.accepts(bot: latest, task: task, projectId: projectId)
        } catch let error as APIError where error.isUnauthorized {
            if isCurrent(client, generation: generation), canMoveThreadFolder,
               scope.authorizes(ThreadFolderMoveScope(connectionId: connection?.id,
                   revision: clientRevision, streamEpoch: pairedReadStreamEpoch)), let id = scope.connectionId {
                revokeCurrentPairedReadScope(connectionID: id, revision: scope.revision, streamEpoch: scope.streamEpoch)
            }
            return false
        } catch {
            if isCurrent(client, generation: generation), canMoveThreadFolder,
               scope.authorizes(ThreadFolderMoveScope(connectionId: connection?.id,
                   revision: clientRevision, streamEpoch: pairedReadStreamEpoch)) { actionError = error.localizedDescription }
            return false
        }
    }

    private func requireFolderMoveScope(_ scope: ThreadFolderMoveScope, client: CompanionClient, generation: Int,
                                        task: BotTask, botID: String, projectID: String?) throws {
        try requireCurrent(client, generation: generation)
        guard !Task.isCancelled, let id = scope.connectionId,
              isCurrentPairedReadScope(connectionID: id, revision: scope.revision, streamEpoch: scope.streamEpoch),
              let latest = state.bot(botID), ThreadFolderMovePolicy.accepts(bot: latest, task: task, projectId: projectID) else { throw CancellationError() }
    }

    @discardableResult
    func renameTask(_ task: BotTask, for bot: Bot, title: String) async -> Bool {
        let requestGeneration = runtimeGeneration
        guard let client else { return false }
        do {
            try currentResult(try await client.renameTask(botId: bot.id, threadId: task.threadId, title: title), using: client, generation: requestGeneration)
            await refresh()
            try requireCurrent(client, generation: requestGeneration)
            return true
        } catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return false }
    }

    func setThreadPreference(_ preference: ThreadPreference, for task: BotTask, bot: Bot) async -> Bool {
        let generation = runtimeGeneration
        guard isMobileAccount, let client,
              state.bot(bot.id)?.visibleTasks.contains(where: { $0.threadId == task.threadId }) == true else { return false }
        do {
            let result = try await client.setThreadPreference(botId: bot.id, threadId: task.threadId, preference: preference)
            try requireCurrent(client, generation: generation)
            guard result.id == bot.id else { return false }
            state.apply(.bot(result))
            return true
        } catch {
            if isCurrent(client, generation: generation) { actionError = error.localizedDescription }
            return false
        }
    }

    @discardableResult
    func deleteTask(_ task: BotTask, for bot: Bot) async -> Bot? {
        let requestGeneration = runtimeGeneration
        let revision = clientRevision
        guard let client else { return nil }
        let removeDrafts = localDrafts?.pendingThreadRemoval(task.threadId)
        do {
            let updated = try currentResult(try await client.deleteTask(botId: bot.id, threadId: task.threadId), using: client, generation: requestGeneration)
            guard revision == clientRevision else { return nil }
            removeDrafts?()
            state.apply(.bot(updated))
            return updated
        } catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return nil }
    }

    @discardableResult
    func createTask(for room: Room, title: String?) async -> Bool {
        let requestGeneration = runtimeGeneration
        guard let client else { return false }
        do { state.apply(.room(try currentResult(try await client.createTask(groupId: room.id, title: title), using: client, generation: requestGeneration))); return true }
        catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return false }
    }

    @discardableResult
    func switchTask(_ task: BotTask, for room: Room) async -> Bool {
        let requestGeneration = runtimeGeneration
        guard task.threadId != room.threadId else { return true }
        guard let client else { return false }
        do { try await switchRoomTask(using: client, room: room, threadId: task.threadId); return true }
        catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return false }
    }

    @discardableResult
    func renameTask(_ task: BotTask, for room: Room, title: String) async -> Bool {
        let requestGeneration = runtimeGeneration
        guard let client else { return false }
        do {
            try currentResult(try await client.renameTask(groupId: room.id, threadId: task.threadId, title: title), using: client, generation: requestGeneration)
            await refresh()
            try requireCurrent(client, generation: requestGeneration)
            return true
        } catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return false }
    }

    @discardableResult
    func deleteTask(_ task: BotTask, for room: Room) async -> Bool {
        let requestGeneration = runtimeGeneration
        guard let client else { return false }
        do { state.apply(.room(try currentResult(try await client.deleteTask(groupId: room.id, threadId: task.threadId), using: client, generation: requestGeneration))); return true }
        catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return false }
    }

    func modelInstances() async -> [Instance] {
        let requestGeneration = runtimeGeneration
        guard let client else { return [] }
        do {
            return try currentResult(try await client.instances(), using: client, generation: requestGeneration)
        } catch {
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
            return []
        }
    }

    func updateModel(_ selection: ModelSelection, for bot: Bot, botDefault: Bool = false) async -> Bot? {
        let greeting = pairedReadStreamEpoch
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do {
            let updated = try currentResult(try await client.updateModel(botId: bot.id, selection: selection, threadId: bot.threadId, botDefault: botDefault), using: client, generation: requestGeneration)
            guard !Task.isCancelled, greeting == pairedReadStreamEpoch else { return nil }
            state.apply(.bot(updated))
            return updated
        } catch {
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
            return nil
        }
    }

    func updateProfile(_ patch: BotProfilePatch, for bot: Bot) async -> Bot? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do {
            let updated = try currentResult(try await client.updateProfile(botId: bot.id, patch: patch), using: client, generation: requestGeneration)
            guard !Task.isCancelled else { return nil }
            state.apply(.bot(updated))
            return updated
        } catch {
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
            return nil
        }
    }

    func uploadAvatar(_ data: Data, mime: String, for bot: Bot, crop: AvatarCrop) async -> Bot? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do {
            let avatarUrl = try currentResult(try await client.uploadAvatar(data: data, mime: mime), using: client, generation: requestGeneration)
            guard !Task.isCancelled else { return nil }
            let current = state.bot(bot.id) ?? bot
            return await updateProfile(
                BotProfilePatch(avatarUrl: .set(avatarUrl), avatarCrop: crop),
                for: current
            )
        } catch {
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
            return nil
        }
    }

    func generateAvatar(prompt: String, for bot: Bot) async -> Bot? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do {
            let updated = try currentResult(try await client.generateAvatar(botId: bot.id, prompt: prompt), using: client, generation: requestGeneration)
            guard !Task.isCancelled else { return nil }
            state.apply(.bot(updated))
            return updated
        } catch {
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
            return nil
        }
    }

    func avatarData(for bot: Bot) async -> Data? {
        guard let path = bot.avatarUrl, let client else { return nil }
        let key = path as NSString
        if let cached = avatarCache.object(forKey: key) { return cached as Data }
        let generation = avatarCacheGeneration
        let fetch: (id: UUID, task: Task<Data?, Never>)
        if let pending = avatarFetches[path] {
            fetch = pending
        } else {
            let pending = (
                id: UUID(),
                task: Task<Data?, Never> { try? await client.avatar(path: path) }
            )
            avatarFetches[path] = pending
            fetch = pending
        }
        let data = await fetch.task.value
        if avatarFetches[path]?.id == fetch.id { avatarFetches.removeValue(forKey: path) }
        guard !Task.isCancelled, generation == avatarCacheGeneration, let data else { return nil }
        avatarCache.setObject(data as NSData, forKey: key, cost: data.count)
        return data
    }

    private func resetAvatarCache() {
        avatarCacheGeneration += 1
        for fetch in avatarFetches.values { fetch.task.cancel() }
        avatarFetches.removeAll()
        avatarCache.removeAllObjects()
    }

    func voiceOptions() async -> [Voice] {
        let generation = runtimeGeneration
        guard let client else { return [] }
        do { return try currentResult(try await client.voices(), using: client, generation: generation) }
        catch { if isCurrent(client, generation: generation) { actionError = error.localizedDescription }; return [] }
    }

    func previewVoice(_ voiceId: String, for bot: Bot) async -> Data? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do { return try currentResult(try await client.previewVoice(text: "Hello, I'm \(bot.name).", voiceId: voiceId), using: client, generation: requestGeneration) }
        catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return nil }
    }

    func aiTwin() async -> AiTwinStatus? {
        let generation = runtimeGeneration
        guard let client else { return nil }
        return try? currentResult(try await client.aiTwin(), using: client, generation: generation)
    }

    func askAiTwin(_ profile: AiTwinProfile, question: String, action: AiTwinAction, provider: AiTwinProvider?) async -> AiTwinAnswer? {
        let generation = runtimeGeneration
        guard let client else { return nil }
        return try? currentResult(try await client.askAiTwin(profile, question: question, action: action, provider: provider),
                                  using: client, generation: generation)
    }

    func configStatus() async -> ConfigStatus? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        return try? currentResult(try await client.config(), using: client, generation: requestGeneration)
    }

    func canReadBotMemoryUsage(botID: String) -> Bool {
        connection?.mayReadBotMemoryUsage == true && state.bots.contains { $0.id == botID && $0.hidden != true }
    }
    func botMemoryUsage(botID: String) async -> BotMemoryUsage? {
        guard let connectionID = connection?.id else { return nil }
        return await botMemoryUsage(botID: botID, connectionID: connectionID, revision: clientRevision, streamEpoch: pairedReadStreamEpoch)
    }
    func botMemoryUsage(botID: String, connectionID: String, revision: UUID, streamEpoch: UInt64) async -> BotMemoryUsage? {
        await pairedInventoryRead(connectionID: connectionID, revision: revision, streamEpoch: streamEpoch, allows: { value in
            value.mayReadBotMemoryUsage && self.state.bots.contains { $0.id == botID && $0.hidden != true }
        }) { origin, confirm in try await origin.botMemoryUsage(botID: botID, beforeDispatch: confirm) }
    }

    func installedSkillsScope(botId: String) -> InstalledSkillsScope? {
        guard hasActivePairedReadSession, let connection, !connection.pairedWithServer, connection.canAdminister,
              let token, !token.isEmpty, !token.hasPrefix("sb_mobile_"),
              let selected = state.bot(botId), selected.hidden != true else { return nil }
        return InstalledSkillsScope(botId: botId, connectionId: connection.id, revision: clientRevision, streamEpoch: pairedReadStreamEpoch)
    }

    func installedSkillsIsCurrent(_ scope: InstalledSkillsScope) -> Bool {
        installedSkillsScope(botId: scope.botId) == scope
    }

    func loadInstalledSkills(_ scope: InstalledSkillsScope) async -> InstalledSkillsSummary? {
        guard installedSkillsIsCurrent(scope), let client else { return nil }
        do {
            let summary = try await client.installedSkills(botId: scope.botId)
            guard !Task.isCancelled, installedSkillsIsCurrent(scope) else { return nil }
            return summary
        } catch {
            if !Task.isCancelled, (error as? APIError)?.isUnauthorized == true,
               isCurrentPairedReadScope(connectionID: scope.connectionId, revision: scope.revision, streamEpoch: scope.streamEpoch) {
                rejectCurrentSession(scope.revision)
            }
            return nil
        }
    }

    func allowsWorkspaceResources(_ scope: WorkspaceResourceScope, botID: String? = nil) -> Bool {
        scope.permits(current: workspaceResourceScope, botID: botID, visibleBotIDs: Set(state.bots.filter { $0.hidden != true }.map(\.id)))
    }

    private func confirmWorkspaceAccess(_ scope: WorkspaceResourceScope, botID: String?,
                                        client: CompanionClient, generation: Int) throws {
        try Task.checkCancellation()
        try requireCurrent(client, generation: generation)
        guard allowsWorkspaceResources(scope, botID: botID) else { throw CancellationError() }
    }

    private func workspaceResourceRequest<T>(_ scope: WorkspaceResourceScope, botID: String? = nil,
                                             operation: (CompanionClient, @Sendable () async throws -> Void) async throws -> T) async -> T? {
        guard !Task.isCancelled, allowsWorkspaceResources(scope, botID: botID), let client else { return nil }
        let generation = runtimeGeneration
        do {
            let value = try await operation(client) { [weak self] in
                guard let self else { throw CancellationError() }
                try await self.confirmWorkspaceAccess(scope, botID: botID, client: client, generation: generation)
            }
            let result = try currentResult(value, using: client, generation: generation)
            guard allowsWorkspaceResources(scope, botID: botID) else { return nil }
            return result
        } catch let error as APIError where error.isUnauthorized {
            if allowsWorkspaceResources(scope) { rejectCurrentSession(scope.clientRevision) }
            return nil
        } catch { return nil }
    }

    func workspaceSkills(botID: String, scope: WorkspaceResourceScope) async -> WorkspaceSkills? {
        await workspaceResourceRequest(scope, botID: botID) { try await $0.workspaceSkills(botID: botID, beforeDispatch: $1) }
    }

    func workspaceMemoryCapacity(botID: String, scope: WorkspaceResourceScope) async -> WorkspaceMemoryCapacity? {
        await workspaceResourceRequest(scope, botID: botID) { try await $0.workspaceMemoryCapacity(botID: botID, beforeDispatch: $1) }
    }

    func workspaceVaultIndex(scope: WorkspaceResourceScope) async -> WorkspaceVaultIndex? {
        await workspaceResourceRequest(scope) { try await $0.workspaceVaultIndex(beforeDispatch: $1) }
    }

    func botOverview(for bot: Bot) async -> BotOverview? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        let connectionID = connection?.id
        do {
            let overview = try currentResult(try await client.overview(botId: bot.id), using: client, generation: requestGeneration)
            guard !Task.isCancelled, connection?.id == connectionID else { return nil }
            return overview
        } catch {
            guard !Task.isCancelled, connection?.id == connectionID else { return nil }
            guard !(error is CancellationError), (error as? URLError)?.code != .cancelled else { return nil }
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
            return nil
        }
    }


    private func checkClientRevision(_ revision: UUID) throws {
        try Task.checkCancellation()
        guard client != nil, clientRevision == revision else { throw CancellationError() }
    }

    func reportOffers(bot: String, revision: UUID) async -> [BusinessReportOffer] {
        guard !isMobileAccount, revision == clientRevision, let client else { return [] }
        let offers = try? await client.reportOffers(bot: bot) {
            try await self.checkClientRevision(revision)
        }
        return clientRevision == revision && !Task.isCancelled ? offers ?? [] : []
    }

    func saveReport(_ draft: BusinessReportDraft, revision: UUID) async -> Bool {
        guard !isMobileAccount, revision == clientRevision, let client, !Task.isCancelled else { return false }
        let result = try? await client.saveReport(draft) {
            try await self.checkClientRevision(revision)
        }
        return !Task.isCancelled && revision == clientRevision && result?.enabled == false && result?.botId == draft.botID
    }

    func loadRoutines() async -> (routines: [Routine], runs: [RoutineRun]) {
        let requestGeneration = runtimeGeneration
        guard let client else { return ([], []) }
        do { return try currentResult(try await client.routines(), using: client, generation: requestGeneration) }
        catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return ([], []) }
    }

    func loadRoutineRunAvailability() async -> RoutineRunAvailability? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do {
            async let config = client.config()
            async let instances = client.instances()
            let availability = try await RoutineRunAvailability(config: config, instances: instances)
            try requireCurrent(client, generation: requestGeneration)
            return availability
        } catch {
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
            return nil
        }
    }

    func saveRoutine(_ input: RoutineInput, id: String?) async -> Routine? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do {
            if let id { return try currentResult(try await client.updateRoutine(id: id, input: input), using: client, generation: requestGeneration) }
            return try currentResult(try await client.createRoutine(input), using: client, generation: requestGeneration)
        } catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return nil }
    }

    func setRoutineEnabled(_ routine: Routine, enabled: Bool) async -> Routine? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do { return try currentResult(try await client.setRoutineEnabled(id: routine.id, enabled: enabled), using: client, generation: requestGeneration) }
        catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return nil }
    }

    func runRoutine(_ routine: Routine) async -> RoutineRun? {
        let requestGeneration = runtimeGeneration
        guard let client else { return nil }
        do { return try currentResult(try await client.runRoutine(id: routine.id), using: client, generation: requestGeneration) }
        catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return nil }
    }

    var providerDiagnosticScope: RoutineRunScope? { canAdminister ? routineRunScope : nil }

    func loadProviderDiagnostics(scope: RoutineRunScope) async -> ProviderDiagnostics? {
        guard !Task.isCancelled, providerDiagnosticScope == scope, let client,
              client.connection.id == scope.connectionID else { return nil }
        let generation = runtimeGeneration
        do {
            let snapshot = try await client.providerDiagnostics { [weak self] in
                guard let self else { throw CancellationError() }
                try await self.requireProviderDiagnosticScope(scope, client: client, generation: generation)
            }
            try requireProviderDiagnosticScope(scope, client: client, generation: generation)
            return snapshot
        } catch let error as APIError where error.isUnauthorized {
            if !Task.isCancelled, providerDiagnosticScope == scope, isCurrent(client, generation: generation) {
                revokeCurrentPairedReadScope(connectionID: scope.connectionID, revision: scope.revision, streamEpoch: pairedReadStreamEpoch)
            }
            return nil
        } catch { return nil }
    }

    private func requireProviderDiagnosticScope(_ scope: RoutineRunScope, client: CompanionClient, generation: Int) throws {
        try requireRoutineRunScope(scope, client: client, generation: generation)
        guard providerDiagnosticScope == scope else { throw CancellationError() }
    }

    func loadRoutineCalendar(range: RoutineCalendarRange, scope: RoutineRunScope) async -> RoutineCalendarSnapshot? {
        guard !Task.isCancelled, routineRunScope == scope, let client, client.connection.id == scope.connectionID else { return nil }
        let generation = runtimeGeneration
        do {
            let snapshot = try await client.routineCalendar(range: range) { [weak self] in
                guard let self else { throw CancellationError() }
                try await self.requireRoutineRunScope(scope, client: client, generation: generation)
            }
            try requireRoutineRunScope(scope, client: client, generation: generation)
            return snapshot
        } catch let error as APIError where error.isUnauthorized {
            if !Task.isCancelled, routineRunScope == scope, isCurrent(client, generation: generation) {
                revokeCurrentPairedReadScope(connectionID: scope.connectionID, revision: scope.revision, streamEpoch: pairedReadStreamEpoch)
            }
            return nil
        } catch { return nil }
    }

    func changeRoutineRun(_ run: RoutineRun, action: RoutineRunAction, scope: RoutineRunScope) async -> RoutineRun? {
        guard !Task.isCancelled, routineRunScope == scope, action.permits(run), let client,
              client.connection.id == scope.connectionID else { return nil }
        let generation = runtimeGeneration
        let uncertain = AppLanguage.message("Could not confirm this action. Refresh and check the source before trying again.")
        do {
            let visible = try await client.routines { [weak self] in
                guard let self else { throw CancellationError() }
                try await self.requireRoutineRunScope(scope, client: client, generation: generation)
            }.runs
            try requireCurrent(client, generation: generation)
            guard routineRunScope == scope else { return nil }
            guard let current = visible.first(where: { $0.sameReceipt(as: run) }), action.permits(current) else {
                actionError = uncertain
                return nil
            }
            let changed = try await client.changeRoutineRun(id: current.id, action: action) { [weak self] in
                guard let self else { throw CancellationError() }
                try await self.requireRoutineRunScope(scope, client: client, generation: generation)
            }
            try requireCurrent(client, generation: generation)
            guard routineRunScope == scope else { return nil }
            guard current.sameReceipt(as: changed), action.acknowledged(changed) else {
                actionError = uncertain
                return nil
            }
            return changed
        } catch {
            if !Task.isCancelled, isCurrent(client, generation: generation), routineRunScope == scope {
                if (error as? APIError)?.isUnauthorized == true {
                    revokeCurrentPairedReadScope(connectionID: scope.connectionID, revision: scope.revision, streamEpoch: pairedReadStreamEpoch)
                    return nil
                }
                actionError = error.localizedDescription == "Could not confirm this action. Refresh and check the source before trying again."
                    ? uncertain : error.localizedDescription
            }
            return nil
        }
    }

    private func requireRoutineRunScope(_ scope: RoutineRunScope, client: CompanionClient, generation: Int) throws {
        try requireCurrent(client, generation: generation)
        guard routineRunScope == scope else { throw CancellationError() }
    }

    func deleteRoutine(_ routine: Routine) async -> Bool {
        let requestGeneration = runtimeGeneration
        guard let client else { return false }
        do { try currentResult(try await client.deleteRoutine(id: routine.id), using: client, generation: requestGeneration); return true }
        catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }; return false }
    }


    func confirmNotificationComputer(_ target: NotificationTarget) async {
        guard let id = target.connectionID, registry.connection(id: id) != nil else { return }
        switchComputer(to: id)
        guard connection?.id == id else { return }
        await openNotification(target)
    }

    func openNotification(_ target: NotificationTarget) async {
        guard !Task.isCancelled, status != .unauthorized else { return }
        guard let origin = target.connectionID else {
            actionError = AppLanguage.message("This notification has no saved computer. Open the conversation from your computer list.")
            return
        }
        notificationComputer = nil
        guard origin == connection?.id else {
            if registry.connection(id: origin) != nil {
                notificationComputer = target
                return
            }
            actionError = AppLanguage.message("This notification is from another computer. Select that computer and open it again.")
            return
        }
        let requestGeneration = runtimeGeneration
        guard let client else {
            // Do not carry a stale destination into a future, unrelated
            // pairing. Only a saved connection waiting for Keychain access is
            // eligible for replay.
            if restorePending {
                pendingNotification = target
                connect()
            } else {
                actionError = AppLanguage.message("Pair this device with your computer to open that task.")
            }
            return
        }
        pendingNotification = nil
        do {
            var bot = state.bot(target.botId)
            if bot == nil {
                try await hydrate(using: client, navigationBot: target.botId)
                try requireCurrent(client, generation: requestGeneration)
                bot = state.bot(target.botId)
            }
            if var room = state.rooms.first(where: {
                $0.threadId == target.threadId || ($0.tasks ?? []).contains(where: { $0.threadId == target.threadId })
            }) {
                if room.threadId != target.threadId {
                    room = try await switchRoomTask(using: client, room: room, threadId: target.threadId)
                }
                notificationChat = .room(room)
                return
            }
            guard var selected = bot else { throw APIError.status(code: 404, message: AppLanguage.message("That agent no longer exists.")) }
            if target.requiresTaskSwitch(activeThreadId: selected.threadId) {
                selected = try currentResult(try await switchBotTask(using: client, botId: selected.id, threadId: target.threadId), using: client, generation: requestGeneration)
                guard selected.threadId == target.threadId else { throw APIError.status(code: 409, message: AppLanguage.message("That task could not be opened. Try again.")) }
            }
            notificationChat = .bot(selected)
        } catch is CancellationError {
        } catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription } }
    }

    func consumeNotificationChat() { notificationChat = nil }

    func openThread(_ ref: ThreadRef, shownBotId: String?) async -> String? {
        guard !Task.isCancelled, status != .unauthorized else { return nil }
        guard let client else {
            actionError = AppLanguage.message("Pair this device with your computer to open that thread.")
            return nil
        }
        let generation = streamGeneration
        let connectionID = client.connection.id
        let requestIsCurrent = {
            !Task.isCancelled && self.streamGeneration == generation && self.client?.connection.id == connectionID
        }
        actionError = nil
        do {
            var bot = state.bot(ref.botId)
            if bot == nil {
                try await hydrate(using: client, navigationBot: ref.botId)
                guard requestIsCurrent() else { return nil }
                bot = state.bot(ref.botId)
            }
            guard var selected = bot else { throw APIError.status(code: 404, message: AppLanguage.message("That agent no longer exists.")) }
            if selected.threadId != ref.threadId {
                do {
                    selected = try await switchBotTask(using: client, botId: selected.id, threadId: ref.threadId)
                    guard requestIsCurrent() else { return nil }
                } catch APIError.status(code: 404, message: _) {
                    guard requestIsCurrent() else { return nil }
                    actionError = AppLanguage.message("That thread is no longer on your computer.")
                    return nil
                }
            }
            guard requestIsCurrent() else { return nil }
            if selected.id == shownBotId { return selected.threadId }
            notificationChat = .bot(selected)
        } catch is CancellationError {
        } catch {
            guard requestIsCurrent() else { return nil }
            actionError = error.localizedDescription
        }
        return nil
    }

    func react(to message: Message, in threadId: String, emoji: String) async {
        let requestGeneration = runtimeGeneration
        guard let client else { return }
        do {
            let patched = try currentResult(try await client.toggleReaction(threadId: threadId, messageId: message.id, emoji: emoji), using: client, generation: requestGeneration)
            state.apply(.messagePatch(threadId: threadId, message: patched))
        } catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription } }
    }

    var canSaveDraftBlock: Bool { hasActivePairedReadSession }

    func permitsDraftEdit(threadId: String, messageId: String, botId: String, startingWrite: Bool = true) -> Bool {
        guard state.room(forThread: threadId) == nil, let bot = state.bot(forThread: threadId),
              bot.id == botId, bot.permitsDraftEdit(directOwner: connection?.pairedWithServer == false),
              let row = state.messages[threadId]?.first(where: { $0.id == messageId }),
              row.role == .bot, row.kind == .text, let card = row.draftBlock else { return false }
        return card.botId == botId && (!startingWrite || card.canAdvanceRevision)
    }

    var draftBlockEditorIdentity: DraftBlockEditorIdentity {
        DraftBlockEditorIdentity(connectionID: connection?.id, generation: runtimeGeneration)
    }

    func saveDraftBlock(threadId: String, messageId: String, botId: String, text: String, scope: DraftBlockRequestScope, baseEditedAt: Double? = nil) async throws -> DraftBlockSaveReceipt {
        guard !Task.isCancelled, let id = scope.connectionID, let stream = scope.streamEpoch,
              isCurrentPairedReadScope(connectionID: id, revision: scope.revision, streamEpoch: stream),
              permitsDraftEdit(threadId: threadId, messageId: messageId, botId: botId),
              let client, DraftBlockCardData.accepts(text) else { throw CancellationError() }
        let generation = runtimeGeneration
        do {
            let receipt = try await client.saveDraftBlock(threadId: threadId, messageId: messageId, text: text, baseEditedAt: baseEditedAt) { [weak self] in
                guard let self else { throw CancellationError() }
                try await self.requirePairedInventoryScope(connectionID: id, revision: scope.revision, streamEpoch: stream,
                    client: client, generation: generation, allows: { [weak self] _ in
                        self?.permitsDraftEdit(threadId: threadId, messageId: messageId, botId: botId) == true
                    })
            }
            guard !Task.isCancelled, isCurrentPairedReadScope(connectionID: id, revision: scope.revision, streamEpoch: stream),
                  permitsDraftEdit(threadId: threadId, messageId: messageId, botId: botId, startingWrite: false) else { throw CancellationError() }
            try requireCurrent(client, generation: generation)
            state.acceptDraftReceipt(receipt, threadId: threadId, messageId: messageId)
            return receipt
        } catch let error as APIError where error.isUnauthorized {
            guard !Task.isCancelled, isCurrent(client, generation: generation), isCurrentPairedReadScope(connectionID: id, revision: scope.revision, streamEpoch: stream) else { throw CancellationError() }
            revokeCurrentPairedReadScope(connectionID: id, revision: scope.revision, streamEpoch: stream)
            throw error
        }
    }

    func edit(_ message: Message, for bot: Bot, text: String) async {
        guard allowsAI else { return }
        await perform { try await $0.edit(botId: bot.id, messageId: message.id, text: text, threadId: bot.threadId) }
    }

    func switchVersion(to message: Message, for bot: Bot) async {
        let requestGeneration = runtimeGeneration
        guard let client else { return }
        do {
            let leaf = try currentResult(try await client.setActiveBranch(botId: bot.id, messageId: message.id, threadId: bot.threadId), using: client, generation: requestGeneration)
            state.apply(.thread(threadId: bot.threadId, activeLeafId: leaf))
        } catch { if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription } }
    }

    func export(threadId: String, format: String) async -> URL? {
        let requestGeneration = runtimeGeneration
        guard let client, let id = connection?.id else { return nil }
        let revision = clientRevision
        let stream = pairedReadStreamEpoch
        let standalone = client.hasAccountExportSession
        guard standalone == isMobileAccount else { return nil }
        let allowed: @MainActor @Sendable () -> Bool = {
            guard self.isCurrent(client, generation: requestGeneration), self.connection?.id == id else { return false }
            if standalone { return self.isMobileAccount }
            return self.isCurrentPairedReadScope(connectionID: id, revision: revision, streamEpoch: stream)
                && (self.state.bot(forThread: threadId) != nil || self.state.room(forThread: threadId) != nil)
        }
        guard allowed() else { return nil }
        do {
            let exported = try await client.export(threadId: threadId, format: format) {
                guard await allowed() else { throw CancellationError() }
            }
            guard !Task.isCancelled, allowed() else { return nil }
            let name = URL(fileURLWithPath: exported.filename).lastPathComponent
            guard !["", ".", "..", "/"].contains(name) else { throw URLError(.badURL) }
            return try ChatExportFiles.write(exported.data, name: name)
        } catch is CancellationError {
            return nil
        } catch let error as APIError where error.isUnauthorized && !standalone {
            if isCurrent(client, generation: requestGeneration) {
                revokeCurrentPairedReadScope(connectionID: id, revision: revision, streamEpoch: stream)
            }
            return nil
        } catch {
            guard allowed() else { return nil }
            if isCurrent(client, generation: requestGeneration) { actionError = error.localizedDescription }
            return nil
        }
    }


    var canReadAppsDashboard: Bool { connection?.mayReadAppsDashboard == true }
    var canReadWorkspaceInventory: Bool { connection?.mayReadWorkspaceInventory == true }
    var canReadTeamFileInventory: Bool { connection?.mayReadTeamFileInventory == true }

    func dashboardSavedApps() async -> DashboardSavedApps? {
        guard let connectionID = connection?.id else { return nil }
        return await dashboardSavedApps(connectionID: connectionID, revision: clientRevision, streamEpoch: pairedReadStreamEpoch)
    }

    func dashboardSavedApps(connectionID: String, revision: UUID, streamEpoch: UInt64) async -> DashboardSavedApps? {
        await pairedInventoryRead(connectionID: connectionID, revision: revision, streamEpoch: streamEpoch, allows: { $0.mayReadAppsDashboard }) { origin, confirm in try await origin.dashboardSavedApps(beforeDispatch: confirm) }
    }
    func dashboardPublishedSites() async -> DashboardPublishedSites? {
        guard let connectionID = connection?.id else { return nil }
        return await dashboardPublishedSites(connectionID: connectionID, revision: clientRevision, streamEpoch: pairedReadStreamEpoch)
    }

    func dashboardPublishedSites(connectionID: String, revision: UUID, streamEpoch: UInt64) async -> DashboardPublishedSites? {
        await pairedInventoryRead(connectionID: connectionID, revision: revision, streamEpoch: streamEpoch, allows: { $0.mayReadAppsDashboard }) { origin, confirm in try await origin.dashboardPublishedSites(beforeDispatch: confirm) }
    }

    func nativeDataScope(botID: String) -> NativeDataScope? {
        guard let connection, connection.mayReadNativeData, hasActivePairedReadSession,
              let bot = state.bot(botID), bot.hidden != true, NativeDataPolicy.botID(botID) else { return nil }
        return NativeDataScope(connectionID: connection.id, revision: clientRevision, streamEpoch: pairedReadStreamEpoch, botID: botID)
    }

    func nativeDataIsCurrent(_ scope: NativeDataScope) -> Bool { nativeDataScope(botID: scope.botID) == scope }

    func nativeDataSummary(_ scope: NativeDataScope) async -> NativeDataSummary? {
        await pairedInventoryRead(connectionID: scope.connectionID, revision: scope.revision, streamEpoch: scope.streamEpoch,
                               allows: { $0.mayReadNativeData && self.nativeDataIsCurrent(scope) }) { client, check in try await client.nativeDataSummary(botID: scope.botID, beforeDispatch: check) }
    }

    func nativeDataPreview(_ scope: NativeDataScope, selected: NativeDataTable) async -> NativeDataPreview? {
        await pairedInventoryRead(connectionID: scope.connectionID, revision: scope.revision, streamEpoch: scope.streamEpoch,
                               allows: { $0.mayReadNativeData && self.nativeDataIsCurrent(scope) }) { client, check in try await client.nativeDataPreview(botID: scope.botID, selected: selected, beforeDispatch: check) }
    }

    func workspaceSharedFiles(botID: String) async -> WorkspaceSharedFiles? {
        guard let connectionID = connection?.id else { return nil }
        return await workspaceSharedFiles(botID: botID, connectionID: connectionID, revision: clientRevision, streamEpoch: pairedReadStreamEpoch)
    }
    func workspaceSharedFiles(botID: String, connectionID: String, revision: UUID, streamEpoch: UInt64) async -> WorkspaceSharedFiles? {
        await pairedInventoryRead(connectionID: connectionID, revision: revision, streamEpoch: streamEpoch, allows: { value in
            value.mayReadWorkspaceInventory && self.state.bots.contains { $0.id == botID && $0.hidden != true }
        }) { origin, confirm in try await origin.workspaceSharedFiles(botID: botID, beforeDispatch: confirm) }
    }
    func workspaceTeamFiles(folder: String) async -> WorkspaceTeamFiles? {
        guard let connectionID = connection?.id else { return nil }
        return await workspaceTeamFiles(folder: folder, connectionID: connectionID, revision: clientRevision, streamEpoch: pairedReadStreamEpoch)
    }
    func workspaceTeamFiles(folder: String, connectionID: String, revision: UUID, streamEpoch: UInt64) async -> WorkspaceTeamFiles? {
        await pairedInventoryRead(connectionID: connectionID, revision: revision, streamEpoch: streamEpoch, allows: { $0.mayReadTeamFileInventory }) { origin, confirm in try await origin.workspaceTeamFiles(folder: folder, beforeDispatch: confirm) }
    }

    private func pairedInventoryRead<Value>(connectionID: String, revision: UUID, streamEpoch: UInt64,
                                            allows: @escaping @MainActor @Sendable (Connection) -> Bool,
                                            _ request: (CompanionClient, @Sendable () async throws -> Void) async throws -> Value) async -> Value? {
        let requestGeneration = runtimeGeneration
        guard !Task.isCancelled, let active = connection, allows(active),
              isCurrentPairedReadScope(connectionID: connectionID, revision: revision, streamEpoch: streamEpoch),
              let client, allows(client.connection) else { return nil }
        func sameSession() -> Bool {
            !Task.isCancelled &&
              isCurrentPairedReadScope(connectionID: connectionID, revision: revision, streamEpoch: streamEpoch) && isCurrent(client, generation: requestGeneration)
        }
        do {
            let result = try await request(client) { [weak self] in
                guard let self else { throw CancellationError() }
                try await self.requirePairedInventoryScope(connectionID: connectionID, revision: revision, streamEpoch: streamEpoch,
                    client: client, generation: requestGeneration, allows: allows)
            }
            return sameSession() && self.connection.map(allows) == true ? result : nil
        } catch let error as APIError where error.isUnauthorized {
            if sameSession() { revokeCurrentPairedReadScope(connectionID: connectionID, revision: revision, streamEpoch: streamEpoch) }
            return nil
        } catch { return nil }
    }

    private func requirePairedInventoryScope(connectionID: String, revision: UUID, streamEpoch: UInt64,
                                             client: CompanionClient, generation: Int, allows: @MainActor @Sendable (Connection) -> Bool) throws {
        try requireCurrent(client, generation: generation)
        guard !Task.isCancelled, connection.map(allows) == true,
              isCurrentPairedReadScope(connectionID: connectionID, revision: revision, streamEpoch: streamEpoch) else { throw CancellationError() }
    }

    struct ConnectorScope: Hashable {
        let connectionID: String
        let clientRevision: UUID
        let liveRevision: UUID
    }

    // Reusing a device ID cannot transfer inventory or OAuth authority across live sessions.
    var apiEntryScope: ConnectorScope? {
        // Entering credentials for a direct provider does not use a desktop bearer.
        guard status == .live, !workspaceAccessSuspended, let id = connection?.id,
              client == nil || client?.connection.id == id else { return nil }
        return ConnectorScope(connectionID: id, clientRevision: clientRevision, liveRevision: workspaceLiveRevision)
    }

    var connectorScope: ConnectorScope? {
        guard !isMobileAccount, canAdminister, let client, client.connection.id == connection?.id else { return nil }
        return apiEntryScope
    }

    private var pendingConnectorAuthorization: (scope: ConnectorScope, nonce: UUID)?

    private func connectorResult<Value>(in scope: ConnectorScope,
                                         _ operation: (CompanionClient) async throws -> Value) async -> Value? {
        guard !Task.isCancelled, connectorScope == scope, let client,
              client.connection.id == scope.connectionID else { return nil }
        do {
            let value = try await operation(client)
            guard !Task.isCancelled, connectorScope == scope else { return nil }
            return value
        } catch is CancellationError {
            return nil
        } catch let error as APIError where error.isUnauthorized {
            // A delayed rejection must never sign out a replacement pairing or a new live epoch.
            if connectorScope == scope { rejectCurrentSession(scope.clientRevision) }
            return nil
        } catch {
            if !Task.isCancelled, connectorScope == scope { actionError = error.localizedDescription }
            return nil
        }
    }

    private func checkConnectorDispatch(_ scope: ConnectorScope) throws {
        guard !Task.isCancelled, connectorScope == scope else { throw CancellationError() }
    }

    func loadConnectorCatalog(in scope: ConnectorScope) async -> ConnectorCatalog? {
        await connectorResult(in: scope) { try await $0.connectorCatalog { try await self.checkConnectorDispatch(scope) } }
    }

    func loadAllConnectorStatuses(in scope: ConnectorScope) async -> ConnectorStatuses? {
        await connectorResult(in: scope) { try await $0.allConnectorStatuses { try await self.checkConnectorDispatch(scope) } }
    }

    // Issuer and inventory reads can outlive the account authorized to send credentials.
    func disconnectConnectorAccount(_ card: ConnectorCard, account: ConnectorAccount, in scope: ConnectorScope,
                                    whilePresented: @escaping @MainActor @Sendable () -> Bool) async -> Bool? {
        guard !Task.isCancelled, connectorScope == scope, whilePresented(),
              pendingConnectorAuthorization?.scope != scope else { return nil }
        let nonce = UUID()
        pendingConnectorAuthorization = (scope, nonce)
        defer { if pendingConnectorAuthorization?.nonce == nonce { pendingConnectorAuthorization = nil } }
        let current: @MainActor @Sendable () -> Bool = {
            self.connectorScope == scope && self.pendingConnectorAuthorization?.nonce == nonce && whilePresented()
        }
        let result = await connectorResult(in: scope) { client in
            try await client.disconnectConnectorAccount(card: card, account: account) {
                guard !Task.isCancelled, await current() else { throw CancellationError() }
            }
        }
        guard !Task.isCancelled, connectorScope == scope, whilePresented(),
              pendingConnectorAuthorization?.nonce == nonce else { return nil }
        return result
    }

    // The user may dismiss the authorization prompt while the computer prepares the URL.
    func openConnectorAuthorization(_ slug: String, alias: String?, in scope: ConnectorScope,
                                    whilePresented: @MainActor @Sendable () -> Bool,
                                    open: @MainActor (URL) -> Void) async {
        guard !Task.isCancelled, connectorScope == scope, whilePresented(),
              pendingConnectorAuthorization?.scope != scope else { return }
        let nonce = UUID()
        pendingConnectorAuthorization = (scope, nonce)
        defer { if pendingConnectorAuthorization?.nonce == nonce { pendingConnectorAuthorization = nil } }
        guard let url = await connectorResult(in: scope, { client in
            try await client.authorizeConnector(slug: slug, alias: alias) {
                try await self.checkConnectorDispatch(scope)
                guard await whilePresented() else { throw CancellationError() }
            }
        }),
              !Task.isCancelled, connectorScope == scope, whilePresented(),
              pendingConnectorAuthorization?.nonce == nonce else { return }
        open(url)
    }

    func refreshNotificationAuthorization() async {
        notificationAuthorization = await NotificationCoordinator.shared.authorizationStatus()
        notificationAuthorizationResolved = true
    }

    func enableNotifications() async {
        if notificationAuthorization == .denied {
            if let url = URL(string: UIApplication.openSettingsURLString) {
                await UIApplication.shared.open(url)
            }
            return
        }
        _ = await NotificationCoordinator.shared.requestAuthorization()
        await refreshNotificationAuthorization()
        NotificationCoordinator.shared.setBadge(state.messageNotices().badgeCount(unreadConversations: state.unreadCount))
    }

    var notificationStatusText: String {
        switch notificationAuthorization {
        case .authorized: return "On"
        case .provisional: return "Quietly on"
        case .ephemeral: return "Temporarily on"
        case .denied: return "Off in Settings"
        case .notDetermined: return "Not enabled"
        @unknown default: return "Unknown"
        }
    }

    private func perform(quietly: Bool = false, _ body: (CompanionClient) async throws -> Void) async {
        guard let client else { return }
        let generation = runtimeGeneration
        do {
            try await body(client)
        } catch is CancellationError {
            return
        } catch let error as APIError where error.isUnauthorized {
            guard isCurrent(client, generation: generation) else { return }
            status = .unauthorized
        } catch {
            guard isCurrent(client, generation: generation) else { return }
            if !quietly { actionError = error.localizedDescription }
        }
    }

    private func currentResult<Value>(_ value: Value, using client: CompanionClient, generation: Int) throws -> Value {
        try requireCurrent(client, generation: generation)
        return value
    }

    private func isCurrent(_ client: CompanionClient, generation: Int) -> Bool {
        !Task.isCancelled && runtimeGeneration == generation && self.client?.connection.id == client.connection.id
    }

    private func requireCurrent(_ client: CompanionClient, generation: Int) throws {
        guard isCurrent(client, generation: generation) else { throw CancellationError() }
    }
}

enum Chat: Identifiable, Hashable {
    case bot(Bot)
    case room(Room)

    var shopReadOnly: Bool {
        guard case let .bot(bot) = self else { return false }
        return bot.tasks?.contains { $0.threadId == bot.threadId && $0.shopReadOnly == true } == true
    }

    var id: String {
        switch self {
        case let .bot(bot): return bot.id
        case let .room(room): return room.id
        }
    }

    var conversationID: String {
        switch self {
        case let .bot(bot): return "bot:\(bot.id):\(bot.threadId)"
        case let .room(room): return "room:\(room.id):\(room.threadId)"
        }
    }

    static func == (left: Chat, right: Chat) -> Bool {
        switch (left, right) {
        case let (.bot(a), .bot(b)): return a.id == b.id && a.threadId == b.threadId
        case let (.room(a), .room(b)): return a.id == b.id && a.threadId == b.threadId
        default: return false
        }
    }

    func hash(into hasher: inout Hasher) {
        switch self {
        case let .bot(bot):
            hasher.combine(0)
            hasher.combine(bot.id)
            hasher.combine(bot.threadId)
        case let .room(room):
            hasher.combine(1)
            hasher.combine(room.id)
            hasher.combine(room.threadId)
        }
    }

    func projected(in state: CompanionState, forThread threadId: String) -> Chat? {
        switch self {
        case let .bot(bot):
            guard let view = state.bot(bot.id)?.projected(forThread: threadId) else { return nil }
            return .bot(view)
        case let .room(room):
            guard let view = state.rooms.first(where: { $0.id == room.id })?.projected(forThread: threadId) else { return nil }
            return .room(view)
        }
    }

    var threadId: String {
        switch self {
        case let .bot(bot): return bot.threadId
        case let .room(room): return room.threadId
        }
    }

    var name: String {
        switch self {
        case let .bot(bot): return bot.name
        case let .room(room): return room.name
        }
    }

    var threadTitle: String {
        switch self {
        case let .bot(bot): return bot.tasks?.first { $0.threadId == bot.threadId }?.localizedDisplayTitle ?? AppLanguage.message("Untitled thread")
        case let .room(room): return room.tasks?.first { $0.threadId == room.threadId }?.localizedDisplayTitle ?? AppLanguage.message("Conversation")
        }
    }

    var isBot: Bool {
        if case .bot = self { return true }
        return false
    }

    var supportsTasks: Bool {
        switch self {
        case .bot: return true
        case let .room(room): return room.dm != true && room.tasks != nil
        }
    }

    var rosterDetail: String {
        if case .bot = self { return "" }
        return subtitle
    }

    var subtitle: String {
        switch self {
        case let .bot(bot): return bot.title
        case let .room(room): return "\(room.memberIds.count) bots"
        }
    }

    var unread: Bool {
        switch self {
        case let .bot(bot): return bot.unread
        case let .room(room): return room.unread
        }
    }

    var busy: Bool {
        switch self {
        case let .bot(bot): return bot.busy ?? false
        case let .room(room): return room.busyBotId != nil
        }
    }

    var color: String {
        switch self {
        case let .bot(bot): return bot.color
        case .room: return "blue"
        }
    }
}

struct ChatSummary: Identifiable, Hashable {
    let chat: Chat
    let line: MessageLine
    let notice: MessageNotice
    let pinned: Bool

    var preview: String { line.text }
    var lastActivity: Double { line.at }

    var id: String { chat.id }
}

extension CompanionState {
    func chatSummaries(for selected: [Bot]? = nil) -> [ChatSummary] {
        let chats = (selected ?? bots).filter { $0.hidden != true }.map(Chat.bot)
            + (selected == nil ? rooms.map(Chat.room) : [])
        return chats.map { chat in
            var target = chat
            var line = messageLine(for: chat)
            var notice = line.notice
            if case let .bot(bot) = chat {
                notice = notices(tasks: bot.tasks, threadID: bot.threadId, unread: bot.unread)
                for task in bot.visibleTasks where task.threadId != bot.threadId && task.archivedAt == nil &&
                    task.closedAt == nil && task.closedBy == nil && task.snoozedUntil == nil && messages[task.threadId] != nil {
                    let candidate = messageLine(threadID: task.threadId, task: task, unread: false)
                    if candidate.at > line.at, let selected = bot.projected(forThread: task.threadId) {
                        target = .bot(selected)
                        line = candidate
                    }
                }
            }
            return ChatSummary(chat: target, line: line, notice: notice, pinned: Self.pinned(chat))
        }
        .sorted { left, right in
            if left.pinned != right.pinned { return left.pinned }
            if left.notice.isUnread != right.notice.isUnread { return left.notice.isUnread }
            return left.lastActivity > right.lastActivity
        }
    }

    private static func pinned(_ chat: Chat) -> Bool {
        if case let .bot(bot) = chat { return bot.pinned ?? false }
        return false
    }

}
