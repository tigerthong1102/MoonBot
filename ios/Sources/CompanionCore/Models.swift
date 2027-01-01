// Modified for StartupBot; original copyright and license retained.
import Foundation


public struct SkillReferenceFile: Codable, Hashable, Sendable {
    public var path: String
    public var content: String
}

public struct SkillRequestCardData: Codable, Hashable, Sendable {
    public var version: Int
    public var requestId: String
    public var botId: String
    public var threadId: String
    public var stagedId: String
    public var action: String
    public var name: String
    public var gist: String
    /// Optional so approval cards persisted by older desktop builds still decode.
    public var source: String?
    /// The exact, secret-scrubbed instructions the approval enables.
    public var preview: String?
    public var sha256: String?
    public var warnings: [String]
    public var createdAt: Int64
    public var references: [SkillReferenceFile]? = nil
    public var referencesSha256: String? = nil

    /// A current client echoes this only after it can show the complete
    /// proposal. Legacy cards remain visible but deny-only.
    public var reviewedSha256: String? {
        guard let preview, !preview.isEmpty, let sha256, sha256.utf8.count == 64 else { return nil }
        let hexadecimal = CharacterSet(charactersIn: "0123456789abcdefABCDEF")
        guard sha256.unicodeScalars.allSatisfy(hexadecimal.contains) else { return nil }
        if referencesSha256 != nil || references?.isEmpty == false {
            guard let references, !references.isEmpty, let referencesSha256,
                  referencesSha256.utf8.count == 64,
                  referencesSha256.unicodeScalars.allSatisfy(hexadecimal.contains),
                  Set(references.map(\.path)).count == references.count,
                  references.allSatisfy({ $0.path.hasPrefix("references/") && !$0.path.contains("..") }) else { return nil }
        }
        return sha256
    }
}

public struct OptionCard: Codable, Hashable, Sendable {
    public var transferSource: String? = nil
    public var sourceMessageId: String? = nil
    public var title: String
    public var subtitle: String
    public var options: [String]
    public var answered: String?
    public var answeredText: String? = nil
    public var dismissed: Bool?
    /// Present when this card is a live provider ask — the thing that makes
    /// it answerable rather than historical.
    public var requestId: String?
    public var tool: String?
    /// Why auto mode stopped to ask anyway.
    public var held: String?
    /// The narrow grant "always allow" would remember, e.g. `Bash:git`.
    public var allowKey: String?
    /// Learned skills must show their complete reviewed contents before an
    /// approval button is offered on a compact companion surface.
    public var skillRequest: SkillRequestCardData? = nil
    public var requestType: String? = nil
    public var questionRequest: QuestionRequestCardData? = nil

    /// A card is actionable while it is unanswered and still has a request
    /// behind it. Everything else is transcript.
    public var isPending: Bool {
        requestId != nil && answered == nil && dismissed != true
    }

    /// Permission cards carry a tool; questions do not.
    public var isPermission: Bool {
        guard questionRequest == nil, requestType != "question" else { return false }
        return requestType == "permission" || (requestType == nil && tool != nil)
    }

    /// The wire API accepts an approval behavior rather than the button's
    /// display text. Treat the one refusal as deny and every other offered
    /// permission choice as allow: providers may say "Approve", "Yes", or
    /// "Always allow", and none of those should accidentally become a deny.
    public func responseBehavior(for choice: String) -> String {
        Self.responseBehavior(for: choice, isPermission: isPermission)
    }

    /// The ID-only form is used by Live Activity buttons, which carry the
    /// card kind but not the full card payload.
    public static func responseBehavior(for choice: String, isPermission: Bool) -> String {
        guard isPermission else { return "answer" }
        return isRefusal(choice) ? "deny" : "allow"
    }

    /// Shared by all of the app's card surfaces and by Live Activities.
    public static func isRefusal(_ choice: String) -> Bool {
        let normalized = choice.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return ["deny", "cancel", "dismiss", "skip"].contains(normalized)
    }

    /// A provider may include the standing grant as an option of its own.
    /// Only remember it when the server supplied the narrow grant key.
    public func shouldRememberPermission(for choice: String) -> Bool {
        guard isPermission, allowKey != nil else { return false }
        let normalized = choice.trimmingCharacters(in: .whitespacesAndNewlines)
        return normalized.caseInsensitiveCompare("Always allow") == .orderedSame
    }
}

public struct ToolActivity: Codable, Hashable, Sendable {
    public var name: String
    public var ok: Bool?
    /// The same chip as a phrase a voice can read.
    public var spoken: String?
    /// Marks an error fixed by installing something, not by retrying.
    public var setup: Bool?
}

/// The thread an activity chip opened — "Opened thread #Title on Scout" —
/// so the phone can go there. Newer computers only; a chip without one is
/// just a receipt.
public struct ThreadRef: Codable, Hashable, Sendable {
    public var botId: String
    public var threadId: String
    public var title: String
}

/// A credential request created by the desktop for one paused task.
///
/// The phone may fill this request only through the QR-pinned HPKE transport.
/// The payload contains identifiers and display copy, never the credential.
public struct SecretRequestCardData: Codable, Hashable, Sendable {
    public var target: String?
    public var label: String?
    public var description: String?
    public var placeholder: String?
    public var helpUrl: String?
    public var requestKey: String?
    public var provided: Bool?
    public var dismissed: Bool?
    public var resumed: Bool?
    public var error: String?

    public var isPending: Bool { provided != true && dismissed != true }
}

public struct Sender: Codable, Hashable, Sendable {
    public var botId: String
    public var name: String
    public var color: String
}

public struct Reaction: Codable, Hashable, Sendable {
    public var emoji: String
    public var by: String
}

public struct CommChip: Codable, Hashable, Sendable {
    public var groupId: String
    public var withBotId: String
    public var withName: String
    public var withColor: String
}

public struct DraftBlockCardData: Codable, Hashable, Sendable {
    public let botId: String
    public let title: String?
    public let text: String
    public let editedAt: Double?

    public static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.botId == rhs.botId && lhs.title == rhs.title && lhs.editedAt == rhs.editedAt &&
            lhs.text.utf8.elementsEqual(rhs.text.utf8)
    }

    public var canAdvanceRevision: Bool { (editedAt ?? 0) < 9_007_199_254_740_991 }

    public func editable(by directBotId: String?, pairedAndLive: Bool) -> Bool {
        canAdvanceRevision && pairedAndLive && directBotId == botId
    }

    public static let textLimit = 100_000
    public static func accepts(_ text: String) -> Bool {
        text.utf16.count <= textLimit && text.unicodeScalars.contains { scalar in
            switch scalar.value {
            case 0x09...0x0d, 0x20, 0xa0, 0x1680, 0x2000...0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
                return false
            default: return true
            }
        }
    }
}

public struct DraftBlockEditorIdentity: Hashable, Sendable {
    public let connectionID: String?
    public let generation: Int

    public init(connectionID: String?, generation: Int) {
        self.connectionID = connectionID
        self.generation = generation
    }
}

public struct DraftBlockRequestScope: Equatable, Sendable {
    public let connectionID: String?
    public let revision: UUID
    public let streamEpoch: UInt64?

    public init(connectionID: String?, revision: UUID, streamEpoch: UInt64? = nil) {
        self.connectionID = connectionID
        self.revision = revision
        self.streamEpoch = streamEpoch
    }

    public func authorizes(_ current: Self) -> Bool {
        connectionID != nil && self == current
    }
}

public struct DraftBlockSaveReceipt: Codable, Hashable, Sendable {
    public let ok: Bool
    public let draftBlock: DraftBlockCardData?

    public init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        ok = try fields.decode(Bool.self, forKey: .ok)
        guard fields.contains(.draftBlock) else {
            draftBlock = nil
            return
        }
        let block = try fields.decode(DraftBlockCardData.self, forKey: .draftBlock)
        guard block.validReceipt else {
            throw DecodingError.dataCorruptedError(forKey: .draftBlock, in: fields, debugDescription: "Invalid draft receipt")
        }
        draftBlock = block
    }

    public func matches(botID: String, after baseline: Double?) -> Bool {
        guard ok else { return false }
        guard let draftBlock else { return true }
        guard draftBlock.botId == botID, let revision = draftBlock.editedAt else { return false }
        return revision > (baseline ?? 0)
    }
}

private extension DraftBlockCardData {
    var validReceipt: Bool {
        guard let editedAt else { return false }
        return !botId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && Self.accepts(text) &&
            editedAt > 0 && editedAt <= 9_007_199_254_740_991 && editedAt.rounded() == editedAt
    }
}

private extension KeyedDecodingContainer {
    // An explicit null is a broken receipt, not permission to display its private fallback.
    func decodeIfPresent(_ type: PublishedPagePreview.Type, forKey key: Key) throws -> PublishedPagePreview? {
        guard contains(key) else { return nil }
        return try PublishedPagePreview(from: superDecoder(forKey: key))
    }

    func decodeIfPresent(_ type: DraftBlockCardData.Type, forKey key: Key) throws -> DraftBlockCardData? {
        guard let block = try? decode(type, forKey: key),
              !block.botId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              block.editedAt == nil || block.validReceipt else { return nil }
        return block
    }
}

public struct DraftBlockEditState: Equatable, Sendable {
    public private(set) var saved: String
    public private(set) var editedAt: Double?
    public var text: String {
        didSet {
            if !oldValue.utf8.elementsEqual(text.utf8) { awaitingConfirmation = false }
            if !isDirty { hasConflict = false }
        }
    }
    public private(set) var hasConflict = false
    public private(set) var awaitingConfirmation = false

    public static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.editedAt == rhs.editedAt && lhs.hasConflict == rhs.hasConflict && lhs.awaitingConfirmation == rhs.awaitingConfirmation &&
            lhs.saved.utf8.elementsEqual(rhs.saved.utf8) && lhs.text.utf8.elementsEqual(rhs.text.utf8)
    }

    public init(_ initial: String, editedAt: Double? = nil) {
        saved = initial
        text = initial
        self.editedAt = editedAt
        awaitingConfirmation = false
    }

    public mutating func observe(_ current: String, editedAt revision: Double? = nil) {
        if let editedAt, (revision ?? -.infinity) < editedAt { return }
        let changed = revision != editedAt || !saved.utf8.elementsEqual(current.utf8)
        if !isDirty { text = current }
        if text.utf8.elementsEqual(current.utf8) {
            awaitingConfirmation = false
            hasConflict = false
        } else if changed {
            hasConflict = true
        }
        saved = current
        editedAt = revision
    }

    public var canAdvanceRevision: Bool { (editedAt ?? 0) < 9_007_199_254_740_991 }
    public var isDirty: Bool { !text.utf8.elementsEqual(saved.utf8) }

    public mutating func beginSave() { awaitingConfirmation = false }

    public mutating func confirmLegacy(submitted: String) {
        awaitingConfirmation = text.utf8.elementsEqual(submitted.utf8) && isDirty
    }

    public mutating func confirm(submitted: String, receipt: DraftBlockCardData) {
        guard receipt.validReceipt else { return }
        awaitingConfirmation = false
        let unchanged = text.utf8.elementsEqual(submitted.utf8)
        let conflictsWithPatch = editedAt == receipt.editedAt && !saved.utf8.elementsEqual(receipt.text.utf8)
        if !conflictsWithPatch {
            observe(receipt.text, editedAt: receipt.editedAt)
        }
        if unchanged { text = saved }
    }

    public mutating func cancel() { awaitingConfirmation = false; text = saved }
}

public struct Message: Codable, Hashable, Identifiable, Sendable {
    public enum Kind: String, Codable, Sendable {
        case text, options, activity, screen, secret, digest, app
        /// A kind this build has never heard of.
        ///
        /// Not decorative. `kind` is not optional, so without this a single
        /// unrecognised message fails the decode of the whole response it
        /// arrived in — the thread does not render one message oddly, it
        /// does not render. The harness gains message kinds on its own
        /// schedule and the phone is updated on the App Store's, so "newer
        /// computer than phone" is the normal state of things, not an edge
        /// case. Degrading to the text a message carries is worth more than
        /// being right about its shape.
        case unknown

        public init(from decoder: any Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Kind(rawValue: raw) ?? .unknown
        }
    }

    public enum Role: String, Codable, Sendable {
        case bot, user, unknown

        /// Preserve role provenance for privileged actions, including after a cache round trip.
        public init(from decoder: any Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Role(rawValue: raw) ?? .unknown
        }
    }

    public var id: String
    public var role: Role
    /// An unrecognized sender stays on the bot side without acquiring bot actions.
    public var displayRole: Role { role == .user ? .user : .bot }
    public var validPublicationSource: Bool { role == .bot && (kind == .text || kind == .app) }
    public var kind: Kind
    public var at: Double
    public var text: String?
    public var kenDecision: String?
    public var card: OptionCard?
    public var digest: TurnDigestSummary?
    public var secret: SecretRequestCardData?
    public var tool: ToolActivity?
    public var threadRef: ThreadRef?
    /// The message this one follows; nil at the thread root. Two messages
    /// sharing a parent are a fork.
    public var parentId: String?
    /// Rooms: which member said this.
    public var from: Sender?
    public var reactions: [Reaction]?
    public var comm: CommChip?
    struct SourceMarker: Codable, Hashable, Sendable {
        init(from _: Decoder) {}
    }
    var inbox: SourceMarker?
    var relay: SourceMarker?
    var peerAsk: SourceMarker?
    var peerPost: SourceMarker?
    var reaction: SourceMarker?
    var webhookContent: SourceMarker?
    var automated: Bool?
    var relayed: Bool?
    var aside: Bool?
    var webhookPost: Bool?
    var turnId: String?
    var turnTerminal: Bool?
    /// Screen messages in the paged shape: the pixels live behind
    /// `/api/threads/:threadId/messages/:id/image` rather than inline.
    public var hasImage: Bool?
    /// Screen messages in the full shape: base64 pixels, inline.
    public var png: String?
    public var mime: String?
    /// A user line the engine took INTO the turn that was already running,
    /// rather than one that started a turn of its own.
    public var steered: Bool?
    /// The steer-queue entry this user line drained from. It is how a client
    /// that is showing the held message knows which placeholder to retire
    /// when the real line finally lands.
    public var queueId: String?
    public var computerNeeded: Bool?
    public var publishedPage: PublishedPagePreview?
    public var draftBlock: DraftBlockCardData? = nil
    public var app: PageReviewHint?
    public var sendId: String?
    public var pointed: [FilePointedRef]?

    public var selectableText: String {
        if let publishedPage { return publishedPage.title }
        guard kind != .digest else { return "" }
        return AttachedMessageContent.parse(text ?? "").text
    }

    public var date: Date { Date(timeIntervalSince1970: at / 1000) }
}


public struct ModelSelection: Codable, Hashable, Sendable {
    public var approvedMobileModel: String? {
        instanceId == "startupbot-text" && !model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? model : nil
    }

    public var accountRecipient: String? {
        switch instanceId {
        case "openai-direct", "openai-personal": return "OpenAI"
        case "startupbot-text":
            let parts = model.lowercased().split(separator: "/", omittingEmptySubsequences: false)
            guard parts.count == 2, !parts[1].isEmpty else { return "OpenRouter" }
            let family: String
            switch parts[0] {
            case "deepseek": family = "DeepSeek"
            case "openai": family = "OpenAI"
            case "anthropic": family = "Claude"
            case "google": family = parts[1].hasPrefix("gemini") ? "Gemini" : "Google"
            case "x-ai": family = "Grok"
            case "mistralai": family = "Mistral AI"
            case "qwen": family = "Qwen"
            case "meta-llama": family = "Llama"
            case "moonshotai": family = parts[1].hasPrefix("kimi") ? "Kimi" : "Moonshot AI"
            case "minimax": family = "MiniMax"
            case "z-ai": family = "Z.ai"
            default: return "OpenRouter"
            }
            return family + " (OpenRouter)"
        default: return nil
        }
    }

    public var instanceId: String
    public var model: String
    /// Optional reasoning effort passed through to engines that support it.
    /// Older computers omit this field, which means the engine default.
    public var effort: String?

    public init(instanceId: String, model: String, effort: String? = nil) {
        self.instanceId = instanceId
        self.model = model
        self.effort = effort
    }
}

/// The bot that opened a thread, on itself or on a teammate. Absent — which
/// is every thread from an older computer — means the person opened it.
public struct ThreadOpener: Codable, Hashable, Sendable {
    public var botId: String
    public var name: String
    public var delegationId: String?
    public var at: Double
}

/// Bot tasks use botId and at. Room tasks use kind and id, with closedAt on the task.
public struct ThreadCloser: Codable, Hashable, Sendable {
    public var name: String
    public var botId: String?
    public var at: Double?
    public var kind: String?
    public var id: String?
}

/// A folder within one bot, in the order saved by the desktop.
public struct BotProject: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var emoji: String?
}

public struct KenBrief: Codable, Hashable, Sendable {
    public let at: Double
    public let progress: String
    public let blocker: String
    public let next: String
}

public struct BotTask: Codable, Hashable, Sendable {
    public var shopReadOnly: Bool?
    public var `private`: Bool?
    public var kenBrief: KenBrief?
    public var kenPulse: String?
    public var working: Bool?
    public var closedAt: Double?
    public var updatedAt: Double?
    public var threadId: String
    public var title: String
    public var titleMode: String?
    public var createdAt: Double
    public var modelSelection: ModelSelection?
    public var busy: Bool?
    public var mobileTurnId: String?
    public var pinned: Bool?
    public var archivedAt: Double?
    /// Optional runtime state for tasks on computers that report background approvals.
    public var activity: String?
    public var unread: Bool?
    public var lastReadMessageId: String?
    public var heldUnread: String?
    public var unreadCount: Int?
    public var unreadThroughId: String?
    public var unreadThroughAt: Double?
    public var approvalMode: String?
    public var autoApprove: Bool?
    public var alwaysAllow: [String]?
    public var projectId: String?
    public var openedBy: ThreadOpener?
    public var closedBy: ThreadCloser?
    public var snoozedUntil: Double?
    /// Bot-only internal execution. Keep it addressable, but out of thread pickers.
    public var routineRunId: String?

    /// The thread list's quiet second line, worded as the desktop words it.
    public var openedByLabel: String? {
        openedBy.map { "opened by \($0.name)" }
    }
}

/// Only absence is the legacy owner contract. Null, view, and future grants fail closed.
public struct DraftBotAccess: Codable, Hashable, Sendable {
    private let grant: String
    public var permitsChat: Bool { grant == "chat" || grant == "edit" }
    public init(from decoder: Decoder) throws {
        let grant = try? decoder.singleValueContainer().decode(String.self)
        self.grant = grant ?? "view"
    }
    public func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        try value.encode(grant)
    }
}

private extension KeyedDecodingContainer {
    func decodeIfPresent(_ type: DraftBotAccess.Type, forKey key: Key) throws -> DraftBotAccess? {
        guard contains(key) else { return nil }
        return try decode(type, forKey: key)
    }
}

public struct Bot: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var threadId: String
    public var name: String
    public var title: String
    public var description: String
    public var notifications: Bool
    public var color: String
    /// An app-owned `/api/attachments/:name` URL. The URL is intentionally
    /// relative so every paired device fetches it from its own computer.
    public var avatarUrl: String?
    /// The wire value `mascot` selects the built-in avatar; other values name the mask applied to `avatarUrl`.
    public var avatarCrop: AvatarCrop?
    public var unread: Bool
    public var modelSelection: ModelSelection
    public var createdAt: Double
    public var busy: Bool?
    public var pinned: Bool?
    public var hidden: Bool?
    /// Desktop sidebar section. Missing or blank means the built-in Bots area.
    public var section: String?
    public var chiefOfStaff: Bool?
    public var councilRole: String?
    /// ask, auto, full, or custom. Missing on older harnesses; autoApprove
    /// remains the compatibility mirror for older companion builds.
    public var approvalMode: String?
    public var autoApprove: Bool?
    public var alwaysAllow: [String]?
    public var computer: String?
    /// Which cloud computer backs `computer == "cloud"`. Absent (older
    /// harnesses included) means the hosted Box; "vps" means the user's own
    /// server, which has no interactive desktop to offer a phone.
    public var cloudBackend: String?
    public var speakReplies: Bool?
    public var voice: String?
    public var mascotExpression: String?
    /// Which body from the mascot body catalog this bot wears. Absent (an
    /// older harness included) means the shipped `cursor` silhouette.
    public var mascotBody: String?
    public var tasks: [BotTask]?
    public var projects: [BotProject]?
    public var yourAccess: DraftBotAccess? = nil
    public func permitsDraftEdit(directOwner: Bool) -> Bool { yourAccess?.permitsChat ?? directOwner }
    public var mainThreadId: String? = nil
    public var messages: [Message]?
    public var activeLeafId: String?
    /// Paged responses only: there is more transcript above what you got.
    public var hasMore: Bool?

    /// Routine results are ordinary tasks; only their per-run executions are hidden.
    public var visibleTasks: [BotTask] {
        (tasks ?? []).filter { $0.routineRunId == nil }
    }

    /// Older computers only send the profile default. Newer ones snapshot
    /// each thread's model independently, including the thread open here.
    public var currentTaskModelSelection: ModelSelection {
        tasks?.first { $0.threadId == threadId }?.modelSelection ?? modelSelection
    }

    public var currentTaskBusy: Bool? {
        tasks?.first { $0.threadId == threadId }?.busy ?? busy
    }

    /// A view snapshot, never a replacement for the shared profile record.
    /// The selected thread stays local even when another client navigates.
    public func projected(forThread selectedThreadId: String) -> Bot? {
        let task = tasks?.first { $0.threadId == selectedThreadId }
        guard task != nil || selectedThreadId == threadId else { return nil }
        var view = self
        view.threadId = selectedThreadId
        view.modelSelection = task?.modelSelection ?? modelSelection
        view.busy = task?.busy ?? (selectedThreadId == threadId ? busy : false)
        view.unread = task?.unread ?? (selectedThreadId == threadId ? unread : false)
        view.approvalMode = task?.approvalMode ?? task?.autoApprove.map { $0 ? "auto" : "ask" } ?? approvalMode
        view.autoApprove = task?.autoApprove ?? autoApprove
        view.alwaysAllow = task?.alwaysAllow ?? alwaysAllow
        if selectedThreadId != threadId {
            view.messages = nil
            view.activeLeafId = nil
            view.hasMore = nil
        }
        return view
    }
}

public enum AvatarCrop: String, Codable, CaseIterable, Hashable, Sendable {
    case mascot, circle, rounded, square

    /// The desktop may gain crop modes before this app updates. Falling back
    /// keeps the complete bot/fleet payload decodable and guarantees a safe,
    /// deterministic identity image instead of dropping the agent.
    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: raw) ?? .mascot
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

/// The "who" section of a bot overview: identity and its soul in one line.
public struct BotOverviewWho: Codable, Hashable, Sendable {
    public var name: String
    public var title: String
    public var blurb: String
    public var soulLead: String
}

public struct BotOverviewRecent: Codable, Hashable, Sendable {
    /// epoch milliseconds, like every other timestamp on the wire
    public var at: Double
    public var summary: String
}

/// A read-only summary of one bot: who it is, what it does, what it can
/// reach, what it won't do, and its recent activity. No settings and no
/// transcript — this is the shape a phone is allowed to poll for.
public struct BotOverview: Codable, Hashable, Sendable {
    public var who: BotOverviewWho
    public var does: [String]
    public var reaches: [String]
    public var wont: [String]
    public var recent: [BotOverviewRecent]
}

public struct GroupResponder: Codable, Hashable, Sendable {
    public var kind: String
    public var botId: String?
}

public struct Room: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var threadId: String
    public var name: String
    public var memberIds: [String]
    public var defaultResponder: GroupResponder
    public var bulletin: String
    public var unread: Bool
    public var lastReadMessageId: String?
    public var createdAt: Double
    public var dm: Bool?
    public var councilAvailable: Bool?
    public var kenBoardAvailable: Bool?
    public var kenBoardIds: [String]?
    public var kenBoardTasks: [String: String]?
    public var kenBoardState: String?
    public var description: String?
    /// Desktop sidebar section. Missing or blank means the built-in Channels area.
    public var section: String?
    public var busyBotId: String?
    /// Independent user conversations in this channel. Bot-to-bot rooms
    /// omit tasks because their transcript is the canonical private chat.
    public var tasks: [BotTask]?
    public var messages: [Message]?
    public var hasMore: Bool?

    public func projected(forThread selectedThreadId: String) -> Room? {
        let task = tasks?.first(where: { $0.threadId == selectedThreadId })
        guard task != nil || threadId == selectedThreadId else { return nil }
        var view = self
        view.lastReadMessageId = threadId == selectedThreadId ? lastReadMessageId ?? task?.lastReadMessageId : task?.lastReadMessageId
        view.unread = task?.unread ?? (tasks == nil && threadId == selectedThreadId ? unread : false)
        if threadId != selectedThreadId {
            view.threadId = selectedThreadId
            view.messages = nil
            view.hasMore = nil
            view.busyBotId = nil
        }
        return view
    }
}


private struct Lossy<Element: Decodable>: Decodable {
    let value: Element?

    init(from decoder: Decoder) throws {
        value = try? Element(from: decoder)
    }
}

public struct Fleet: Decodable, Sendable {
    public var bots: [Bot]
    public var groups: [Room]
    public var sections: [String]
    public var botQueuedMessages: [String: [QueuedSend]]?

    public private(set) var planOnly = false

    private enum CodingKeys: String, CodingKey { case bots, groups, sections, botQueuedMessages, planOnly }

    public init(bots: [Bot], groups: [Room], botQueuedMessages: [String: [QueuedSend]]? = nil, sections: [String] = []) {
        self.bots = bots
        self.groups = groups
        self.sections = sections
        self.botQueuedMessages = botQueuedMessages
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        bots = try container.decodeIfPresent([Lossy<Bot>].self, forKey: .bots)?.compactMap(\.value) ?? []
        groups = try container.decodeIfPresent([Lossy<Room>].self, forKey: .groups)?.compactMap(\.value) ?? []
        planOnly = (try? container.decode(Bool.self, forKey: .planOnly)) == true
        sections = (try? container.decode([String].self, forKey: .sections)) ?? []
        botQueuedMessages = try? container.decodeIfPresent([String: [QueuedSend]].self, forKey: .botQueuedMessages)
    }
}

public struct ThreadPage: Codable, Sendable {
    public var messages: [Message]
    public var hasMore: Bool?
    public var activeLeafId: String?
}

public struct SearchHit: Codable, Hashable, Identifiable, Sendable {
    public var threadId: String
    public var messageId: String
    public var at: Double
    public var role: Message.Role
    public var kind: Message.Kind
    public var snippet: String
    public var matchStart: Int
    public var matchLength: Int
    public var botId: String?
    public var groupId: String?
    public var name: String
    public var task: String?
    public var onActivePath: Bool
    public var previewSafe: Bool?

    public var id: String { "\(threadId):\(messageId)" }
}

public struct TranscriptExport: Sendable {
    public var data: Data
    public var filename: String
    public var contentType: String

    public init(data: Data, filename: String, contentType: String) {
        self.data = data
        self.filename = filename
        self.contentType = contentType
    }
}

public struct PairedDevice: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var createdAt: Double
    public var lastSeenAt: Double
}

public struct PairResponse: Codable, Sendable {
    public var token: String
    public var device: PairedDevice
    /// What the computer calls itself — worth showing so someone with two
    /// paired machines can tell them apart.
    public var serverName: String
    /// Every address the computer answers on, best first. Stored with the
    /// connection so the app can walk to the next one when the address it
    /// paired on stops resolving. Absent from older sidecars.
    public var hosts: [String]?
    /// Full HTTPS/HTTP routes from newer sidecars. Absent during a staggered
    /// rollout; `hosts` remains the compatibility path for older builds.
    public var endpoints: [CompanionEndpoint]?

    private enum CodingKeys: String, CodingKey {
        case token, device, serverName, hosts, endpoints
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        token = try container.decode(String.self, forKey: .token)
        device = try container.decode(PairedDevice.self, forKey: .device)
        serverName = try container.decode(String.self, forKey: .serverName)
        hosts = try container.decodeIfPresent([String].self, forKey: .hosts)
        if container.contains(.endpoints) {
            // These routes are advisory and the credential may already have
            // been redeemed. One malformed or future-kind entry must not
            // discard the valid token and legacy host fallback with it.
            endpoints = (try? container.decode([Lossy<CompanionEndpoint>].self, forKey: .endpoints))?
                .compactMap(\.value) ?? []
        } else {
            endpoints = nil
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(token, forKey: .token)
        try container.encode(device, forKey: .device)
        try container.encode(serverName, forKey: .serverName)
        try container.encodeIfPresent(hosts, forKey: .hosts)
        try container.encodeIfPresent(endpoints, forKey: .endpoints)
    }
}

/// The authenticated, refreshable connection identity advertised by the
/// companion sidecar at `GET /api/companion/endpoints`.
///
/// This intentionally mirrors only the non-secret routing subset of a pair
/// response. Existing paired phones can learn that hosted access was enabled
/// later without minting another device token or scanning another QR code.
public struct CompanionConnectionMetadata: Decodable, Sendable {
    public var serverName: String
    public var hosts: [String]?
    public var endpoints: [CompanionEndpoint]

    private enum CodingKeys: String, CodingKey { case serverName, hosts, endpoints }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        serverName = try container.decode(String.self, forKey: .serverName)
        hosts = try container.decodeIfPresent([String].self, forKey: .hosts)

        let decoded = try container.decode([Lossy<CompanionEndpoint>].self, forKey: .endpoints)
            .compactMap(\.value)
        let stable = decoded.enumerated().sorted {
            $0.element.priority == $1.element.priority
                ? $0.offset < $1.offset
                : $0.element.priority < $1.element.priority
        }.map(\.element)
        var seen = Set<String>()
        endpoints = stable.filter { seen.insert($0.url).inserted }.prefix(8).map { $0 }
        guard !endpoints.isEmpty else {
            throw DecodingError.dataCorruptedError(
                forKey: .endpoints,
                in: container,
                debugDescription: "Companion endpoint metadata must contain at least one valid route."
            )
        }
    }
}

/// A freshly minted provider viewer. It is deliberately not Codable for
/// persistence: the URL is a short-lived bearer credential and belongs only
/// in memory for the browser session that requested it.
public struct CloudDesktopSession: Decodable, Sendable {
    public let url: URL

    private enum CodingKeys: String, CodingKey { case joinUrl }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let raw = try container.decode(String.self, forKey: .joinUrl)
        guard let parsed = URL(string: raw),
              parsed.scheme?.lowercased() == "https",
              parsed.host != nil
        else {
            throw DecodingError.dataCorruptedError(
                forKey: .joinUrl,
                in: container,
                debugDescription: "Cloud desktop URL must be HTTPS"
            )
        }
        url = parsed
    }
}

public struct ProviderSnapshot: Codable, Hashable, Sendable {
    public var state: String
    public var reason: String?
    public var authenticated: Bool?
    public var version: String?
    public var billing: String? = nil
    public var chatgptPlan: Bool? = nil
    public var freeFallback: Bool? = nil
    public var unverified: Bool? = nil

    public var isAvailable: Bool { state == "available" }
}

/// Display-only rates in USD per million text tokens from the server catalog.
public struct ModelTokenRates: Codable, Hashable, Sendable {
    public var inputUsdPerMillion: Double
    public var outputUsdPerMillion: Double
    public var expiresAt: Double?
    public var maxContextExclusive: Int?
    public var estimated: Bool?
    public var maxInputUsdPerMillion: Double?
    public var maxOutputUsdPerMillion: Double?

    public func isFresh(at now: Date = Date()) -> Bool {
        guard let expiresAt, expiresAt.isFinite,
              expiresAt > now.timeIntervalSince1970 * 1000,
              expiresAt - now.timeIntervalSince1970 * 1000 <= 7 * 24 * 60 * 60 * 1000,
              inputUsdPerMillion.isFinite, outputUsdPerMillion.isFinite,
              inputUsdPerMillion >= 0, outputUsdPerMillion >= 0,
              inputUsdPerMillion <= 1_000_000, outputUsdPerMillion <= 1_000_000
        else { return false }
        if let maxContextExclusive, maxContextExclusive <= 0 || maxContextExclusive > 1_000_000_000 { return false }
        if let maxInputUsdPerMillion {
            guard maxInputUsdPerMillion.isFinite, maxInputUsdPerMillion <= 1_000_000, maxInputUsdPerMillion >= inputUsdPerMillion,
                  let maxOutputUsdPerMillion, maxOutputUsdPerMillion.isFinite,
                  maxOutputUsdPerMillion <= 1_000_000, maxOutputUsdPerMillion >= outputUsdPerMillion else { return false }
        } else if maxOutputUsdPerMillion != nil { return false }
        return true
    }
}

public struct ModelOption: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var label: String
    public var tokenRates: ModelTokenRates? = nil
    public var priceApplicable: Bool? = nil
    public var custom: Bool? = nil
    public var orgBlocked: Bool? = nil
    public var needsCliUpdate: String? = nil
    public var unavailableInChat: Bool? = nil
    public var effortLevels: [String]? = nil
    public var isBlockedForChat: Bool {
        orgBlocked == true || needsCliUpdate != nil || unavailableInChat == true
    }

    private enum CodingKeys: String, CodingKey { case id, label, tokenRates, priceApplicable, custom, orgBlocked, needsCliUpdate, unavailableInChat, effortLevels }

    public init(id: String, label: String, tokenRates: ModelTokenRates? = nil) {
        self.id = id
        self.label = label
        self.tokenRates = tokenRates
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        label = try values.decode(String.self, forKey: .label)
        tokenRates = try? values.decodeIfPresent(ModelTokenRates.self, forKey: .tokenRates)
        priceApplicable = try? values.decodeIfPresent(Bool.self, forKey: .priceApplicable)
        do { custom = try values.decodeIfPresent(Bool.self, forKey: .custom) }
        catch { custom = true }
        do { orgBlocked = try values.decodeIfPresent(Bool.self, forKey: .orgBlocked) }
        catch { orgBlocked = true }
        do { needsCliUpdate = try values.decodeIfPresent(String.self, forKey: .needsCliUpdate) }
        catch { needsCliUpdate = "unknown" }
        do { unavailableInChat = try values.decodeIfPresent(Bool.self, forKey: .unavailableInChat) }
        catch { unavailableInChat = true }
        do { effortLevels = try values.decodeIfPresent([String].self, forKey: .effortLevels) }
        catch { effortLevels = [] }
    }
}

public struct ModelCatalog: Codable, Hashable, Sendable {
    public var `default`: String
    public var options: [ModelOption]
    public var otherModels: [ModelOption]?
}

/// The small, phone-safe part of an engine's capabilities needed by bot
/// settings. Missing capabilities or effort levels mean the engine does not
/// offer a reasoning control.
public struct InstanceCapabilities: Codable, Hashable, Sendable {
    public var effortLevels: [String]?
    /// The engine can take a message into a turn that is already running.
    /// Engines without it hold mid-turn sends until the turn settles, which
    /// is a different promise and deserves different words in the composer.
    public var queueing: Bool?

    public init(effortLevels: [String]? = nil, queueing: Bool? = nil) {
        self.effortLevels = effortLevels
        self.queueing = queueing
    }
}

public struct Instance: Codable, Hashable, Identifiable, Sendable {
    public var instanceId: String
    public var driverKind: String
    public var displayName: String?
    public var snapshot: ProviderSnapshot
    public var models: ModelCatalog
    public var capabilities: InstanceCapabilities? = nil
    public var access: String? = nil
    public var modelsUnconfirmed: Bool? = nil
    public var readOnly: Bool? = nil

    private struct Override: Codable, Hashable, Sendable {
        init(from decoder: Decoder) throws {}
    }
    private var url: String? = nil
    private var customHeaders: Override? = nil
    private var managed: Override? = nil
    private var managedModels: Override? = nil
    private var policy: Override? = nil
    private var claudeBedrock: Override? = nil
    private var claudeEndpoint: Override? = nil
    private var codexEndpoint: Override? = nil
    private var placeholderKey: Bool? = nil

    public var pairedModelRecipients: [String: String] {
        guard let name = pairedRecipient else { return [:] }
        let options = models.options + (models.otherModels ?? [])
        let localPrefixes = ["omlx-", "ollama-", "local_ollama-", "local-ollama-", "exo-", "lmstudio-", "unsloth-", "rapid_mlx-"]
        return Dictionary(grouping: options, by: \.id).compactMapValues { matches in
            guard matches.count == 1, let option = matches.first, !option.isBlockedForChat,
                  option.custom != true, !option.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  !option.id.contains("::"), !localPrefixes.contains(where: option.id.lowercased().hasPrefix) else { return nil }
            return name
        }
    }

    public var pairedRecipient: String? {
        guard readOnly != true, policy == nil, !instanceId.isEmpty, hasConfirmedModelCatalog, snapshot.authenticated != false,
              snapshot.freeFallback != true, placeholderKey != true, access != "custom",
              managed == nil, managedModels == nil, customHeaders == nil,
              claudeBedrock == nil, claudeEndpoint == nil, codexEndpoint == nil else { return nil }
        if let url {
            switch url.hasSuffix("/") ? String(url.dropLast()) : url {
            case "https://openrouter.ai/api/v1": return "OpenRouter"
            case "https://api.openai.com/v1": return "OpenAI"
            case "https://api.anthropic.com/v1": return "Claude"
            case "https://api.deepseek.com", "https://api.deepseek.com/v1": return "DeepSeek"
            case "https://generativelanguage.googleapis.com/v1beta/openai": return "Gemini"
            case "https://api.x.ai/v1": return "Grok"
            default: return nil
            }
        }
        switch driverKind {
        case "codex":
            return snapshot.chatgptPlan == true && snapshot.authenticated == true ? "ChatGPT" : "OpenAI"
        case "openai": return "OpenAI"
        case "claude", "anthropic", "claudeAgent": return "Claude"
        case "deepseek", "deepseekAgent": return "DeepSeek"
        case "openrouter": return "OpenRouter"
        case "gemini", "geminiAgent", "antigravityAgent": return "Gemini"
        case "xai", "grok", "grokAgent", "grokBuild": return "Grok"
        case "kimiAgent": return "Kimi"
        case "qwenAgent": return "Qwen"
        case "mistral", "mistralVibeAgent": return "Mistral AI"
        case "minimax", "minimaxCodeAgent": return "MiniMax"
        case "groq": return "Groq"
        case "cerebras": return "Cerebras"
        case "copilotAgent": return "GitHub Copilot"
        default: return nil
        }
    }

    /// Retain a saved model identity, but never offer a stale/unverified account catalog as a new choice.
    public var hasConfirmedModelCatalog: Bool {
        snapshot.isAvailable && snapshot.unverified != true && modelsUnconfirmed != true &&
            (access != "api" || snapshot.authenticated != false)
    }

    public func offeredEfforts(for model: String) -> [String] {
        guard hasConfirmedModelCatalog else { return [] }
        let option = models.options.first { $0.id == model }
        guard option?.isBlockedForChat != true else { return [] }
        var seen = Set<String>()
        return (option?.effortLevels ?? capabilities?.effortLevels ?? []).filter {
            !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && seen.insert($0).inserted
        }
    }

    public func displayTokenRates(_ option: ModelOption?) -> ModelTokenRates? {
        guard access == "api", hasConfirmedModelCatalog, snapshot.authenticated != false, snapshot.billing != "subscription",
              let option, option.priceApplicable == true, !option.isBlockedForChat else { return nil }
        return option.tokenRates
    }

    public var id: String { instanceId }
}

public struct InstanceList: Codable, Sendable {
    public var instances: [Instance]
}

/// The synthesis provider represented by the configuration response.
public enum VoiceProvider: Hashable, Sendable {
    case elevenlabs
    case system
}

public struct ConfigFlag: Codable, Hashable, Sendable {
    public var configured: Bool
    public var apiKeyConfigured: Bool?
    public var ready: Bool?
    public var voice: String?
    /// The voice engine, absent on a computer that predates the choice. Read
    /// it through `ConfigStatus.voiceProvider`, which applies the server's own
    /// fallback; nothing should compare this string directly.
    public var provider: String?
}

public struct Profile: Codable, Hashable, Sendable {
    public var name: String
    public var email: String
}

public struct ConfigStatus: Codable, Sendable {
    public var composio: ConfigFlag?
    public var box: ConfigFlag?
    public var tts: ConfigFlag?
    public var imageGen: ConfigFlag?
    public var profile: Profile?

    /// Provider-neutral synthesis availability. Credential values are never included in this response.
    public var isTTSConfigured: Bool {
        tts?.configured == true || tts?.apiKeyConfigured == true
    }

    /// An empty voice means there is no workspace fallback. Clients must not
    /// present that state as a usable "Workspace default" choice.
    public var hasWorkspaceDefaultVoice: Bool {
        !(tts?.voice?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    }

    public func canSpeak(agentVoice: String?) -> Bool {
        let hasAgentVoice = !(agentVoice?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        return isTTSConfigured && (hasAgentVoice || hasWorkspaceDefaultVoice)
    }

    /// The wire value `system` selects built-in synthesis; missing or unknown values select ElevenLabs.
    public var voiceProvider: VoiceProvider {
        tts?.provider == "system" ? .system : .elevenlabs
    }
}


public struct BotProfilePatch: Encodable, Sendable {
    /// `nil` means "leave the field alone". Profile actions deliberately send
    /// only the fields they own so an avatar upload cannot overwrite identity
    /// or voice values that changed on another client while the sheet was open.
    public var name: String?
    public var title: String?
    public var description: String?
    public var notifications: Bool?
    public var avatarUrl: AvatarURL?
    public var avatarCrop: AvatarCrop?
    public var mascotBody: String?
    public var voice: String?
    public var speakReplies: Bool?

    /// `avatarUrl` needs three wire states: omitted, a stored path, or JSON
    /// null to clear. A nested optional would technically represent that, but
    /// makes call sites easy to get wrong (`nil` is ambiguous at a glance).
    public enum AvatarURL: Equatable, Sendable {
        case set(String)
        case clear
    }

    public init(
        name: String? = nil,
        title: String? = nil,
        description: String? = nil,
        notifications: Bool? = nil,
        avatarUrl: AvatarURL? = nil,
        avatarCrop: AvatarCrop? = nil,
        mascotBody: String? = nil,
        voice: String? = nil,
        speakReplies: Bool? = nil
    ) {
        self.name = name
        self.title = title
        self.description = description
        self.notifications = notifications
        self.avatarUrl = avatarUrl
        self.avatarCrop = avatarCrop
        self.mascotBody = mascotBody
        self.voice = voice
        self.speakReplies = speakReplies
    }

    private enum CodingKeys: String, CodingKey {
        case name, title, description, notifications, avatarUrl, avatarCrop, mascotBody, voice, speakReplies
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encodeIfPresent(name, forKey: .name)
        try values.encodeIfPresent(title, forKey: .title)
        try values.encodeIfPresent(description, forKey: .description)
        try values.encodeIfPresent(notifications, forKey: .notifications)
        if let avatarUrl {
            switch avatarUrl {
            case let .set(path): try values.encode(path, forKey: .avatarUrl)
            case .clear: try values.encodeNil(forKey: .avatarUrl)
            }
        }
        try values.encodeIfPresent(avatarCrop, forKey: .avatarCrop)
        try values.encodeIfPresent(mascotBody, forKey: .mascotBody)
        try values.encodeIfPresent(voice, forKey: .voice)
        try values.encodeIfPresent(speakReplies, forKey: .speakReplies)
    }
}

public struct Voice: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var label: String
    public var description: String?
}

public struct RoutineSchedule: Codable, Hashable, Sendable {
    public enum Kind: String, Codable, Sendable {
        case once, daily, interval
        /// A schedule introduced by a newer desktop. It remains visible but
        /// cannot be toggled or saved until the user chooses a supported kind.
        case unknown

        public init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Self(rawValue: raw) ?? .unknown
        }

        public func encode(to encoder: Encoder) throws {
            var container = encoder.singleValueContainer()
            try container.encode(rawValue)
        }
    }
    public var type: Kind
    public var at: Double?
    public var time: String?
    public var weekdays: [Int]?
    public var everyMinutes: Int?
    public var anchorAt: Int64?
    public var expression: String?
    public var timeZone: String?

    public static func once(at: Date) -> Self {
        .init(type: .once, at: at.timeIntervalSince1970 * 1_000, time: nil, weekdays: nil)
    }

    public static func daily(time: String, weekdays: [Int]) -> Self {
        .init(type: .daily, at: nil, time: time, weekdays: weekdays)
    }

    public static func interval(everyMinutes: Int, anchorAt: Date) -> Self {
        .init(
            type: .interval,
            at: nil,
            time: nil,
            weekdays: nil,
            everyMinutes: everyMinutes,
            anchorAt: Int64((anchorAt.timeIntervalSince1970 * 1_000).rounded())
        )
    }
}

public struct Routine: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var prompt: String
    public var botId: String
    public var runOn: String
    public var enabled: Bool
    public var schedule: RoutineSchedule
    public var durationMinutes: Int
    public var timeoutMinutes: Int?
    public var nextRunAt: Double?
    public var createdAt: Double
    public var updatedAt: Double
}

public struct RoutineRun: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var routineId: String
    public var routineName: String
    public var prompt: String?
    public var durationMinutes: Int?
    public var timeoutMinutes: Int?
    public var botId: String
    public var runOn: String
    public var scheduledFor: Double
    public var status: String
    public var manual: Bool
    public var triggerSource: String?
    public var threadId: String?
    public var startedAt: Double?
    public var finishedAt: Double?
    public var output: String?
    public var error: String?
    public var createdAt: Double
    public var seenAt: Double?
}

public enum RoutineRunAction: String, Sendable {
    case cancel, seen

    public func permits(_ run: RoutineRun) -> Bool {
        switch self {
        case .cancel: return ["queued", "running", "waiting"].contains(run.status)
        case .seen: return ["failed", "missed"].contains(run.status) && (run.seenAt ?? 0) == 0
        }
    }

    public func acknowledged(_ run: RoutineRun) -> Bool {
        switch self {
        case .cancel: return run.status == "cancelled"
        case .seen: return (run.seenAt ?? 0) > 0
        }
    }
}

public extension RoutineRun {
    func sameReceipt(as other: RoutineRun) -> Bool {
        id == other.id && routineId == other.routineId && botId == other.botId &&
            scheduledFor == other.scheduledFor && createdAt == other.createdAt
    }
}

public struct RoutineInput: Encodable, Sendable {
    public var name: String
    public var prompt: String
    public var botId: String
    public var runOn: String
    public var enabled: Bool?
    public var schedule: RoutineSchedule
    public var durationMinutes: Int
    /// A value replaces the stored limit; nil leaves it unchanged on PATCH.
    public var timeoutMinutes: Int?
    /// Explicitly writes JSON null when `timeoutMinutes` is nil.
    public var clearTimeout: Bool

    public init(
        name: String, prompt: String, botId: String, runOn: String = "maus",
        enabled: Bool? = nil, schedule: RoutineSchedule, durationMinutes: Int = 30,
        timeoutMinutes: Int? = nil, clearTimeout: Bool = false
    ) {
        self.name = name
        self.prompt = prompt
        self.botId = botId
        self.runOn = runOn
        self.enabled = enabled
        self.schedule = schedule
        self.durationMinutes = durationMinutes
        self.timeoutMinutes = timeoutMinutes
        self.clearTimeout = clearTimeout
    }

    private enum CodingKeys: String, CodingKey {
        case name, prompt, botId, runOn, enabled, schedule, durationMinutes, timeoutMinutes
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(name, forKey: .name)
        try values.encode(prompt, forKey: .prompt)
        try values.encode(botId, forKey: .botId)
        try values.encode(runOn, forKey: .runOn)
        try values.encodeIfPresent(enabled, forKey: .enabled)
        try values.encode(schedule, forKey: .schedule)
        try values.encode(durationMinutes, forKey: .durationMinutes)
        if let timeoutMinutes { try values.encode(timeoutMinutes, forKey: .timeoutMinutes) }
        else if clearTimeout { try values.encodeNil(forKey: .timeoutMinutes) }
    }
}

public enum RoutineRunLocation: String, CaseIterable, Codable, Hashable, Sendable {
    case maus
    case cloud
}

/// Desktop-equivalent run-location availability, derived only from paired-safe
/// status endpoints. Selecting Cloud VM requires both the host credential and
/// an available Box agent. An existing cloud routine remains editable without
/// silently changing where it runs if that VM is temporarily unavailable.
public struct RoutineRunAvailability: Equatable, Sendable {
    public var cloudConfigured: Bool
    public var cloudInstanceAvailable: Bool

    public init(config: ConfigStatus?, instances: [Instance]) {
        cloudConfigured = config?.box?.configured == true
        cloudInstanceAvailable = instances.contains {
            $0.driverKind == "boxAgent" && $0.snapshot.isAvailable
        }
    }

    public var cloudReady: Bool { cloudConfigured && cloudInstanceAvailable }

    public func canSelect(_ location: RoutineRunLocation, preserving current: RoutineRunLocation) -> Bool {
        location == .maus || cloudReady || current == .cloud
    }
}

public extension Routine {
    var runLocation: RoutineRunLocation {
        RoutineRunLocation(rawValue: runOn) ?? .maus
    }

    func showsPausedBadge(at date: Date = Date()) -> Bool {
        !enabled && (canToggle(at: date) || (schedule.type == .unknown &&
            schedule.expression?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false))
    }

    /// Mirrors the desktop `canToggleRoutine` policy. A one-time routine has
    /// no meaningful Resume action once its scheduled instant has passed.
    func canToggle(at date: Date = Date()) -> Bool {
        switch schedule.type {
        case .daily:
            true
        case .interval:
            (5...1_440).contains(schedule.everyMinutes ?? 0) && schedule.anchorAt != nil
        case .once:
            (schedule.at ?? -.infinity) > date.timeIntervalSince1970 * 1_000
        case .unknown:
            false
        }
    }
}

public struct NotificationTarget: Equatable, Sendable {
    public let botId: String
    public let threadId: String
    public let connectionID: String?

    public init?(botId: String?, threadId: String?, connectionID: String? = nil) {
        guard let botId, let threadId,
              !botId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !threadId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { return nil }
        if let connectionID, connectionID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return nil }
        self.botId = botId
        self.threadId = threadId
        self.connectionID = connectionID
    }

    public init?(payload: [String: String]) {
        self.init(botId: payload["botId"], threadId: payload["threadId"], connectionID: payload["connectionId"])
    }

    public func requiresTaskSwitch(activeThreadId: String) -> Bool {
        threadId != activeThreadId
    }
}


public struct ConnectorCard: Codable, Hashable, Identifiable, Sendable {
    public var slug: String
    public var label: String
    public var blurb: String
    public var logo: String?
    public var domain: String?
    public var categories: [String]?
    public var id: String { slug }
}

public struct ConnectorAccount: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var alias: String?
    public var status: String

    /// Composio lifecycle values include both `ACTIVE` and `INACTIVE`; an
    /// exact normalized comparison avoids rendering the latter as connected.
    public var isActive: Bool {
        status.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() == "ACTIVE"
    }
}

public struct ConnectorStatus: Codable, Hashable, Sendable {
    public var own: Bool?
    public var connected: Bool
    public var pending: Bool?
    public var status: String?
    public var accounts: [ConnectorAccount]?
}

public struct ConnectorCatalog: Codable, Sendable {
    public var configured: Bool
    public var mode: String?
    public var source: String?
    public var cards: [ConnectorCard]
}

public struct ConnectorStatuses: Codable, Sendable {
    public var configured: Bool
    public var services: [String: ConnectorStatus]
    /// `"ok"`, `"unavailable"`, or absent on a computer that predates the
    /// field. Read it through `isAuthoritative`; nothing should compare it
    /// directly.
    public var credentialStore: String?
    public var inventoryComplete: Bool?
    public var ownApps: Bool?
    public var accountDisconnectScope: String?

    /// Older hosts may interpret a single-account action as a service-wide change.
    public var supportsAccountDisconnect: Bool {
        confirmedInventory && accountDisconnectScope == "account-v1" && ownApps != true &&
            !services.values.contains(where: { $0.own == true })
    }

    public func permitsDisconnect(slug: String, account: ConnectorAccount) -> Bool {
        guard supportsAccountDisconnect, CompanionClient.validConnectorSlug(slug),
              CompanionClient.validConnectorAccountID(account.id),
              !services.contains(where: { $0.key != slug && $0.value.accounts?.contains(where: { $0.id == account.id }) == true }),
              let service = services[slug], service.pending != true,
              let rows = service.accounts, rows.filter({ $0.id == account.id }) == [account] else { return false }
        let pending = ["PENDING", "INITIATED", "INITIALIZING"]
        let state = account.status.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        return !state.isEmpty && !pending.contains(state) &&
            !pending.contains(service.status?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() ?? "")
    }

    public func confirmsDisconnect(slug: String, accountID: String) -> Bool {
        guard supportsAccountDisconnect, CompanionClient.validConnectorSlug(slug),
              CompanionClient.validConnectorAccountID(accountID),
              !services.values.contains(where: { $0.accounts?.contains(where: { $0.id == accountID }) == true }) else { return false }
        guard let service = services[slug] else { return true }
        guard service.pending != true, let rows = service.accounts,
              !service.connected || rows.contains(where: { $0.isActive }) else { return false }
        return !rows.contains { $0.id == accountID }
    }

    /// Legacy responses remain decodable. Mutations and current account labels
    /// require positive confirmation of both store health and inventory scope.
    public var confirmedInventory: Bool {
        configured && credentialStore == "ok" && inventoryComplete == true
    }

    /// `credentialStore: "unavailable"` means the connected-account inventory is unknown, including when `services` is empty.
    public var isAuthoritative: Bool {
        credentialStore != "unavailable"
    }
}

/// The harness's error body. Every non-2xx response carries one.
public struct APIErrorBody: Codable, Sendable {
    public var error: String
    public var computerNeeded: Bool?
    public var verification: String?
}

/// One frame of a bot's computer, as it arrives on the stream.
public struct ScreenFrame: Hashable, Sendable {
    public var png: String
    public var mime: String

    public init(png: String, mime: String) {
        self.png = png
        self.mime = mime
    }

    /// Decoded pixels, or nil if the base64 was not what it claimed to be.
    /// Returning nil rather than throwing keeps the caller a view.
    public var data: Data? { Data(base64Encoded: png) }
}

/// `POST /api/bots` — the harness answers with the bot it made.
public struct CreatedBot: Codable, Sendable {
    public var bot: Bot
}

/// `POST /api/groups` — the harness answers with the room it made.
public struct CreatedRoom: Codable, Sendable {
    public var group: Room
}

struct SearchResponse: Codable, Sendable {
    var hits: [SearchHit]
}

struct MessageResponse: Codable, Sendable {
    var message: Message
}

struct ActiveBranchResponse: Codable, Sendable {
    var activeLeafId: String
}

struct BotResponse: Codable, Sendable {
    var bot: Bot
}

struct ThreadFolderMoveReceipt: Decodable, Sendable {
    struct Move: Decodable, Sendable {
        let botId: String
        let threadId: String
        let projectId: String?

        private enum Keys: CodingKey { case botId, threadId, projectId }

        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: Keys.self)
            botId = try values.decode(String.self, forKey: .botId)
            threadId = try values.decode(String.self, forKey: .threadId)
            projectId = try values.decode(String?.self, forKey: .projectId)
        }
    }
    let folderMove: Move?
    struct Task: Decodable, Sendable {
        let threadId: String
        let projectId: String?
    }
    struct Bot: Decodable, Sendable { let id: String }
    let task: Task
    let bot: Bot
}
struct SidebarSectionResponse: Codable, Sendable {
    var section: String
    var bots: [Bot]
}
struct RoomResponse: Codable, Sendable {
    var group: Room
}
struct VoiceListResponse: Codable, Sendable {
    var voices: [Voice]
    var error: String?
}

struct AttachmentResponse: Codable, Sendable {
    var path: String
    var mime: String
    var bytes: Int
}

struct GeneratedAvatarResponse: Codable, Sendable {
    var avatarUrl: String
    var bot: Bot
}

struct RoutinesResponse: Codable, Sendable {
    var routines: [Routine]
    var runs: [RoutineRun]
}

struct RoutineResponse: Codable, Sendable { var routine: Routine }
struct RoutineRunResponse: Codable, Sendable { var run: RoutineRun }

struct ConnectorAuthorizationResponse: Codable, Sendable {
    var url: String
}


/// What `POST /api/auth/pair` returns on a server: the bearer, the session
/// it opened, and the server's public descriptor.
public struct ServerPairResponse: Codable, Sendable {
    public var token: String
    public var session: ServerSession
    public var environment: ServerEnvironment
}

public struct ServerSession: Codable, Hashable, Sendable {
    public var id: String
    public var label: String
    public var scopes: [String]
    public var expiresAt: Double?

    public var isAdmin: Bool { scopes.contains("admin") }
}

/// `GET /.well-known/openmausbot/environment`, served without a session.
public struct ServerEnvironment: Codable, Hashable, Sendable {
    public var environmentId: String
    public var label: String
    public var platform: String?
    public var version: String?
}
