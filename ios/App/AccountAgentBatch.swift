import CompanionCore
import CryptoKit
import SwiftUI

struct AccountAgentBatch: Equatable, Sendable {
    let count: Int
    let mascotBody: String?

    enum Command: Equatable {
        case ordinary
        case invalid
        case create(AccountAgentBatch)
    }

    static func providerCommand(_ text: String, mobileAccount: Bool) -> Command {
        mobileAccount ? parse(text) : .ordinary
    }

    private static let prefix = #"(?:ken(?:[:,] ?| ))?(?:hay |please )?(?:tao(?: cho (?:toi|minh))?|create(?: me| for me)?) "#
    private static let subject = #"(?:(?:ai )?agents?(?: */ *bots?)?|bots?)"#
    private static let icon = #"(?:hinh|icons?|bieu tuong|avatars?|mascots?)"#
    private static let candidate = try? NSRegularExpression(pattern:
        #"^\#(prefix)[+-]?[0-9]+(?:[.,][0-9]+)? (?:ai[ -]?)?(?:bots?|agents?)\b"#)
    private static let pattern = try? NSRegularExpression(pattern:
        #"^\#(prefix)([1-9][0-9]{0,2}) \#(subject)(?: (?:(?:voi|with) )?\#(icon) (?:con )?([a-z -]{1,48}?)(?: het| tat ca)?| (?:all )?with (?:an? )?([a-z -]{1,48}) \#(icon))?[.!]?$"#)

    private static let boundary = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}"))

    static func attempted(_ text: String) -> Bool {
        let head = String(text.trimmingCharacters(in: boundary).prefix(256))
        let normalized = AnimalCatalog.clean(head).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return candidate?.firstMatch(in: normalized, range: NSRange(normalized.startIndex..., in: normalized)) != nil
    }

    static func parse(_ text: String) -> Command {
        guard attempted(text) else { return .ordinary }
        let source = text.trimmingCharacters(in: boundary)
        guard source.utf16.count <= 256, source.rangeOfCharacter(from: .newlines) == nil else { return .invalid }
        let normalized = AnimalCatalog.clean(source).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard let match = pattern?.firstMatch(in: normalized, range: NSRange(normalized.startIndex..., in: normalized)),
              let digits = Range(match.range(at: 1), in: normalized),
              let count = Int(normalized[digits]), (2...100).contains(count) else { return .invalid }
        for index in [2, 3] {
            if let range = Range(match.range(at: index), in: normalized) {
                guard let mascot = AnimalCatalog.batchMascot(String(normalized[range])) else { return .invalid }
                return .create(.init(count: count, mascotBody: mascot))
            }
        }
        return .create(.init(count: count, mascotBody: nil))
    }
}

struct PendingAgentBatch {
    let id: UUID
    private let file: URL

    @MainActor
    init(_ batch: AccountAgentBatch, history: CompanionClient.MobileHistoryScope, origin: String,
         root: URL = .applicationSupportDirectory) throws {
        let key = [origin, history.account, String(history.historyGeneration), String(batch.count), batch.mascotBody ?? ""]
        let digest = SHA256.hash(data: try JSONEncoder().encode(key)).map { String(format: "%02x", $0) }.joined()
        var folder = root.appending(path: "PendingAgentBatches", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.complete])
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try folder.setResourceValues(flags)
        file = folder.appending(path: digest)
        do {
            let stored = try String(contentsOf: file, encoding: .utf8)
            guard let previous = UUID(uuidString: stored) else { throw APIError.badURL }
            id = previous
        } catch CocoaError.fileReadNoSuchFile {
            id = UUID()
            try Data(id.uuidString.utf8).write(to: file, options: [.atomic, .completeFileProtection])
        }
    }

    @MainActor
    func acknowledge() {
        guard (try? String(contentsOf: file, encoding: .utf8)) == id.uuidString else { return }
        try? FileManager.default.removeItem(at: file)
    }
}

struct AccountBatchReview: Identifiable {
    let id = UUID()
    let batch: AccountAgentBatch
    let workspace: AccountWorkspaceScope
    let history: CompanionClient.MobileHistoryScope
    let context: ChatView.SendApproval.Context
    let botID: String

    @MainActor
    static func prepareForHome(_ text: String, session: Session, scope: ProviderHome.Scope) async throws -> Self {
        guard scope.connectionID != nil, session.providerHomeScope == scope,
              let chief = session.homeChief,
              case let .create(batch) = AccountAgentBatch.providerCommand(text, mobileAccount: session.isMobileAccount)
        else { throw CancellationError() }
        let chat = Chat.bot(chief)
        let request = ChatView.DraftRequest(store: nil, revision: scope.revision, thread: chat.threadId, active: true, retry: 0)
        let context = ChatView.SendApproval.Context(request: request, scope: nil, conversation: chat.conversationID,
                                                   draft: Data(text.utf8), attachments: [], council: .off,
                                                   liveRevision: session.liveChatRevision)
        return try await prepare(batch, chat: chat, session: session, context: context)
    }

    @MainActor
    static func prepare(_ batch: AccountAgentBatch, chat: Chat, session: Session,
                        context: ChatView.SendApproval.Context) async throws -> Self {
        guard !session.state.planOnly, let workspace = session.accountWorkspaceScope, case let .bot(bot) = chat,
              session.homeChief?.id == bot.id, session.state.bot(forThread: bot.threadId)?.id == bot.id,
              !chat.shopReadOnly, context.request.active, context.request.revision == workspace.identity.clientRevision,
              context.request.thread == bot.threadId, context.conversation == chat.conversationID,
              context.liveRevision == workspace.liveRevision,
              AccountAgentBatch.parse(String(decoding: context.draft, as: UTF8.self)) == .create(batch),
              context.attachments.isEmpty, context.council == .off else { throw CancellationError() }
        let history = try await session.accountWorkspaceRequest(workspace) { try await $0.mobileHistoryScope() }
        guard !history.account.isEmpty, history.historyGeneration >= 0 else { throw CancellationError() }
        if let draft = context.scope {
            guard draft.account == history.account, draft.historyGeneration == history.historyGeneration else { throw CancellationError() }
        }
        return Self(batch: batch, workspace: workspace, history: history, context: context, botID: bot.id)
    }

    @MainActor
    func matches(_ session: Session) -> Bool {
        guard !session.state.planOnly, session.accountWorkspaceScope == workspace, session.homeChief?.id == botID,
              let bot = session.state.bot(forThread: context.request.thread), bot.id == botID,
              !Chat.bot(bot).shopReadOnly else { return false }
        return true
    }

    @MainActor
    func create(_ session: Session, root: URL = .applicationSupportDirectory,
                stillApproved: @escaping @MainActor @Sendable () -> Bool) async throws -> PendingAgentBatch {
        guard matches(session), stillApproved(), let origin = session.connection?.serverEnvironmentId else { throw CancellationError() }
        let roster = try await session.accountWorkspaceRequest(workspace) {
            try await $0.accountAgentRoster(beforeDispatch: session.workspaceDispatch(workspace))
        }
        guard roster.separateAgentCreation, roster.bots.contains(where: {
            $0.id == botID && $0.chiefOfStaff == true && $0.hidden != true
        }), matches(session), stillApproved() else { throw CancellationError() }
        let verified = try await session.accountWorkspaceRequest(workspace) { try await $0.mobileHistoryScope() }
        guard matches(session), stillApproved(), verified.account == history.account,
              verified.historyGeneration == history.historyGeneration else { throw CancellationError() }
        let pending = try PendingAgentBatch(batch, history: history, origin: origin, root: root)
        try await session.accountWorkspaceRequest(workspace) { client in
            try await client.createAccountAgents(count: batch.count, mascotBody: batch.mascotBody,
                                                requestID: pending.id, history: verified) {
                try await MainActor.run {
                    guard !Task.isCancelled, matches(session), stillApproved() else { throw CancellationError() }
                }
            }
        }
        return pending
    }
}

struct AccountBatchConfirmation: View {
    let review: AccountBatchReview
    let confirm: () -> Void
    let cancel: () -> Void
    @Environment(\.locale) private var locale

    var body: some View {
        VStack(spacing: 16) {
            HStack(spacing: 12) {
                if let id = review.batch.mascotBody, let image = AnimalCatalog.image(for: id) {
                    Image(uiImage: image).resizable().scaledToFit().frame(width: 48, height: 48)
                        .accessibilityLabel(Text(verbatim: AnimalCatalog.name(String(id.dropFirst(7)), locale)))
                } else {
                    Image(systemName: "shuffle").font(.title)
                }
                Text(verbatim: review.batch.count.formatted()).monospacedDigit()
                Text("AI Agents")
            }
            .font(.title2.weight(.semibold))
            .accessibilityElement(children: .combine)
            HStack {
                Button("Cancel", role: .cancel, action: cancel).buttonStyle(.bordered)
                Button("Create", action: confirm).buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("account-batch-create")
            }
            .controlSize(.large)
        }
        .padding()
        .presentationDetents([.height(210), .medium])
    }
}
