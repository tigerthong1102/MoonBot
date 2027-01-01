import Foundation

public enum StartupBotPlanTier: String, Sendable, CaseIterable {
    case starter, plus, pro, `super`, max, ultra

    public var displayName: String { "Startup AI " + rawValue.capitalized }

    public init?(name: String) {
        let lower = name.lowercased()
        let prefix = lower.hasPrefix("startup ai ") ? "startup ai " : "startupbot "
        self.init(rawValue: String(lower.trimmingPrefix(prefix)))
    }

    public var monthlyUSD: Int {
        switch self {
        case .starter: 10
        case .plus: 20
        case .pro: 50
        case .super: 100
        case .max: 200
        case .ultra: 500
        }
    }
}

public enum MobileBillingTarget: Sendable, Equatable {
    case plan(StartupBotPlanTier), billing, credits

    public var identifier: String {
        switch self {
        case .plan(let tier): tier.rawValue
        case .billing: "billing"
        case .credits: "credits"
        }
    }
}

public enum MobileBillingStatus: Sendable, Equatable {
    case unavailable, invoicesOnly, inactive, resume(StartupBotPlanTier), active(MobilePlusPlan)
}

/// A private plan grant is measured in percent. It is independent of the pilot wallet.
public struct MobilePlusPlan: Sendable, Equatable {
    fileprivate let sessionID: UUID
    fileprivate let account: String
    fileprivate let tier: StartupBotPlanTier
    fileprivate let chatScope: String?
    // Native monthly plans have a scoped chat and no preparation endpoint.
    public var canPrepare: Bool { chatScope == nil }
    public var displayName: String { tier.displayName }
    public let historyGeneration: Int
    public let models: [String]
    public let remaining: Double
    public let ends: Date
    public let autoRenew: Bool?
    public fileprivate(set) var pendingUpgrade: StartupBotPlanTier?
    public fileprivate(set) var allowedTiers: [StartupBotPlanTier]?
    public let next: Date?
    public let settling: Bool
    public let reconciling: Bool
    public let receiptReview: Bool
    public let attachments: Bool
    public let images: Bool
    private let exhausted: Bool
    private let creditAvailable: Bool
    private let imageModels: Set<String>?

    public func supportsImages(_ model: String) -> Bool {
        images && models.contains(model) && imageModels?.contains(model) != false
    }

    /// Zero can mean reserved funds. Only a fresh, explicit grant for the
    /// same account and subscription window may open a new API composer.
    public func permitsFallback(from consent: Self, idle: Bool, dispatched: Bool, allowed: Bool) -> Bool {
        allowed && idle && !dispatched && sharesHistory(with: consent) && hasConfirmedExhaustion(at: .now)
    }

    func hasConfirmedExhaustion(at now: Date) -> Bool {
        ends > now && (next ?? ends) > now && exhausted && !creditAvailable && remaining == 0 &&
            !reconciling && !settling && !receiptReview
    }

    public var canSend: Bool {
        let extra = creditAvailable && chatScope != nil && !exhausted && !reconciling
        return ends > .now && (remaining > 0 || extra) && !settling && !receiptReview
    }

    /// A saved draft and its transcript may remain in memory while offline,
    /// but only a matching, currently valid grant can make them visible.
    public func verifiedForDisplay(_ current: Self?, at now: Date = .now) -> Self? {
        guard let current, current.ends > now, sharesHistory(with: current) else { return nil }
        return current
    }

    public func sharesHistory(with prior: MobilePlusPlan) -> Bool {
        sessionID == prior.sessionID && account == prior.account && tier == prior.tier && ends == prior.ends &&
            historyGeneration == prior.historyGeneration && chatScope == prior.chatScope
    }

    fileprivate static func read(_ data: Data, sessionID: UUID, owner: CompanionClient.MobileHistoryScope) throws -> MobileBillingStatus {
        struct Status: Decodable {
            let ready: Bool
            let chatScope: String?
            let plan, resumePlan, pendingUpgrade, resumeUpgrade: String?
            let models: [String]?
            let imageModels: [String]?
            let remaining: Double?
            let ends, next: Int64?
            let autoRenew: Bool?
            let settling, reconciling, receiptReview, attachments, images: Bool?
            let exhausted, creditAvailable, paid, pending, review: Bool?
        }
        struct Payload: Decodable {
            enum Key: CodingKey { case allowedTiers }
            let status: Status
            let allowedTiers: [StartupBotPlanTier]?

            init(from decoder: Decoder) throws {
                status = try Status(from: decoder)
                let fields = try decoder.container(keyedBy: Key.self)
                guard fields.contains(.allowedTiers) else { allowedTiers = nil; return }
                guard let ids = try? fields.decode([String].self, forKey: .allowedTiers),
                      ids.count == 1, let tier = StartupBotPlanTier(rawValue: ids[0])
                else { allowedTiers = []; return }
                allowedTiers = [tier]
            }
        }
        let payload = try JSONDecoder().decode(Payload.self, from: data)
        let value = payload.status
        if let resume = value.resumePlan {
            guard !value.ready, let tier = StartupBotPlanTier(rawValue: resume),
                  let fields = try JSONSerialization.jsonObject(with: data) as? [String: Any], fields.count == 2
            else { throw URLError(.cannotParseResponse) }
            return .resume(tier)
        }
        guard value.ready else {
            if value.paid == true || value.pending == true || value.review == true { throw URLError(.resourceUnavailable) }
            return .inactive
        }
        if let scope = value.chatScope {
            guard scope.utf8.count == 64, scope.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
            else { throw URLError(.cannotParseResponse) }
        }
        guard let tier = value.plan.flatMap(StartupBotPlanTier.init(rawValue:)),
              let remaining = value.remaining, (0...100).contains(remaining),
              let ends = value.ends, ends > 0, ends <= 9_007_199_254_740_991,
              let models = value.models, models.count <= 4096, !models.isEmpty else { throw URLError(.cannotParseResponse) }
        let expiry = Date(timeIntervalSince1970: Double(ends) / 1000)
        guard expiry > .now else { return .inactive }
        var seen = Set<String>()
        let ids = models.filter { seen.insert($0).inserted }
        guard (value.imageModels?.count ?? 0) <= 4096, ids.allSatisfy(validModel) else { throw URLError(.cannotParseResponse) }
        var pendingUpgrade = value.pendingUpgrade.flatMap(StartupBotPlanTier.init(rawValue:)).flatMap { choice in
            (tier == .plus || tier == .pro) && value.chatScope == nil && value.autoRenew == false &&
                value.settling != true && value.reconciling != true && value.receiptReview != true &&
                value.pending != true && value.review != true && choice.monthlyUSD > tier.monthlyUSD ? choice : nil
        }
        if let resume = value.resumeUpgrade.flatMap(StartupBotPlanTier.init(rawValue:)),
           value.chatScope != nil, value.autoRenew == true, value.pendingUpgrade == nil,
           value.settling == true, value.reconciling == true, value.receiptReview == false,
           value.pending != true, value.review != true, payload.allowedTiers == [resume],
           resume.monthlyUSD > tier.monthlyUSD {
            pendingUpgrade = resume
        }
        return .active(Self(sessionID: sessionID, account: owner.account, tier: tier, chatScope: value.chatScope, historyGeneration: owner.historyGeneration,
                    models: ids, remaining: remaining, ends: expiry, autoRenew: value.autoRenew,
                    pendingUpgrade: pendingUpgrade, allowedTiers: payload.allowedTiers,
                    next: value.next.flatMap { (1..<ends).contains($0) ? Date(timeIntervalSince1970: Double($0) / 1000) : nil },
                    settling: value.settling == true || value.pending == true || value.review == true ||
                        (value.reconciling == true && (value.settling != false || value.receiptReview != false || remaining == 0)),
                    reconciling: value.reconciling == true,
                    receiptReview: value.receiptReview == true,
                    attachments: value.attachments == true, images: value.images == true,
                    exhausted: value.exhausted == true && value.pending != true && value.review != true && (value.next ?? ends) > 0,
                    creditAvailable: value.creditAvailable == true,
                    imageModels: value.imageModels.map { Set($0) }))
    }

    fileprivate static func validModel(_ id: String) -> Bool {
        (3...256).contains(id.utf8.count) &&
            id.range(of: #"\A~?[A-Za-z0-9_-][A-Za-z0-9_.-]*/[A-Za-z0-9_-][A-Za-z0-9_.+~-]*(?::[A-Za-z0-9_-]+)?\z"#,
                     options: .regularExpression) != nil
    }
}

public struct MobilePlusHomeChoice {
    private var considered: UUID?

    public init() {}

    public mutating func shouldOpen(_ plan: MobilePlusPlan?, idle: Bool, personalSource: Bool) -> Bool {
        guard let plan, plan.ends > .now, considered != plan.sessionID else { return false }
        considered = plan.sessionID
        return idle && !personalSource
    }
}

public struct MobilePlusDetails: Sendable, Equatable {
    public let model: String
    public let routedByAuto: Bool
    public let truncated: Bool
    public let historyTruncated: Bool
}

public enum MobilePlusResponse: Sendable, Equatable {
    case answer(MobilePlusTurn)
    case lengthLimit(MobilePlusDetails)
}

public struct MobilePlusTurn: Sendable, Equatable, Identifiable {
    public let id: UUID
    public let question: String
    public let attachmentNames: [String]
    public let answer: String
    public let details: MobilePlusDetails
    fileprivate let sessionID: UUID
    fileprivate let account: String
    fileprivate let tier: StartupBotPlanTier
    fileprivate let chatScope: String?
    fileprivate let period: Date
    fileprivate let generation: Int
}

/// Memory only. A new view must reverify the exact session and billing period before restoring a draft.
public struct MobilePlusDraft: Sendable {
    public struct Contents: Sendable {
        public let text: String
        public let files: [PendingMessageAttachment]
        public let model: String?
        public let pending: UUID?
        public let dispatched: Bool
        public let turns: [MobilePlusTurn]
        public let importFailed: Bool
        public let limitNotice: MobilePlusDetails?
    }

    private let owner: MobilePlusPlan
    private let contents: Contents

    public var hasUnsentContent: Bool {
        !contents.text.isEmpty || !contents.files.isEmpty || contents.pending != nil || contents.importFailed
    }

    public init?(owner: MobilePlusPlan, text: String, files: [PendingMessageAttachment], model: String?,
                 pending: UUID?, dispatched: Bool, turns: [MobilePlusTurn], importFailed: Bool,
                 limitNotice: MobilePlusDetails?) {
        guard !text.isEmpty || !files.isEmpty || pending != nil || importFailed || !turns.isEmpty || model != nil else { return nil }
        self.owner = owner
        contents = Contents(text: text, files: files, model: model, pending: pending, dispatched: dispatched,
                            turns: turns, importFailed: importFailed, limitNotice: limitNotice)
    }

    public func verified(for plan: MobilePlusPlan?) -> Contents? {
        owner.verifiedForDisplay(plan) == nil ? nil : contents
    }
}

/// A local expiry or an explicit gateway rejection before model dispatch.
public enum MobilePlusDispatchError: Error {
    case expired, tooLarge
}

enum MobilePlusStatusError: Error {
    case notOffered, temporarilyUnavailable
}

enum MobilePlusOperation {
    case status(Int)
    case handoff(Int, MobileBillingTarget, Locale, String?)
    case prepare(MobilePlusPlan, String)
    case draft(MobilePlusPlan, String, String, UUID, [MobilePlusTurn], [PendingMessageAttachment])

    var generation: Int {
        switch self {
        case let .status(generation), let .handoff(generation, _, _, _): return generation
        case let .prepare(plan, _), let .draft(plan, _, _, _, _, _): return plan.historyGeneration
        }
    }

    var path: String {
        if case .status = self { return "/api/mobile-plan/status" }
        if case .handoff = self { return "/api/mobile-plan/handoff" }
        return "/api/mobile-plan/draft"
    }

    var stream: Bool {
        if case .draft = self { return true }
        return false
    }

    var contentType: String { stream ? "application/x-ndjson" : "application/json" }
    var limit: Int {
        if case .handoff = self { return 1024 }
        return stream ? 4_194_304 : 1_048_576
    }

    func requireUnexpired(at now: Date = .now) throws {
        switch self {
        case .status, .handoff: return
        case let .prepare(plan, _), let .draft(plan, _, _, _, _, _):
            guard plan.ends > now else { throw MobilePlusDispatchError.expired }
        }
    }

    func body(sessionID: UUID) throws -> (data: Data, historyTruncated: Bool) {
        func verify(_ plan: MobilePlusPlan, _ model: String) throws {
            guard plan.sessionID == sessionID, plan.canSend, plan.models.contains(model) else { throw URLError(.badURL) }
        }
        switch self {
        case .status: return (Data("{}".utf8), false)
        case let .handoff(_, target, locale, intent):
            let lang = locale.language.languageCode?.identifier == "vi" ? "vi" : "en"
            var payload = ["target": target.identifier, "lang": lang]
            payload["intent"] = intent
            return (try JSONEncoder().encode(payload), false)
        case let .prepare(plan, model):
            try verify(plan, model)
            return (try JSONSerialization.data(withJSONObject: ["prepare": true, "model": model]), false)
        case let .draft(plan, model, text, id, turns, attachments):
            try verify(plan, model)
            guard text.utf16.count <= 1000, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  turns.allSatisfy({ $0.sessionID == sessionID && $0.account == plan.account &&
                      $0.tier == plan.tier && $0.period == plan.ends && $0.chatScope == plan.chatScope &&
                      $0.generation == plan.historyGeneration })
            else { throw URLError(.badURL) }
            let budget = 64 * 1024
            func encode(_ value: Any) throws -> Data {
                try JSONSerialization.data(withJSONObject: value, options: [.withoutEscapingSlashes])
            }
            var input: [String: Any] = ["model": model, "text": text, "id": id.uuidString.lowercased(), "stream": true]
            if let scope = plan.chatScope { input["chatScope"] = scope }
            var rows: [[String: String]] = []
            if !turns.isEmpty {
                input["history"] = [[String: String]]()
                var size = try encode(input).count
                for turn in turns.reversed() {
                    let row = ["question": turn.question, "answer": turn.answer]
                    let extra = try encode(row).count + (rows.isEmpty ? 0 : 1)
                    guard size + extra <= budget else { break }
                    rows.append(row)
                    size += extra
                }
                if rows.isEmpty { input.removeValue(forKey: "history") }
                else { input["history"] = Array(rows.reversed()) }
            }
            let body = try encode(input)
            guard body.count <= budget else { throw URLError(.dataLengthExceedsMaximum) }
            guard !attachments.isEmpty else { return (body, rows.count < turns.count) }
            guard plan.supportsImages(model) || !attachments.contains(where: { $0.kind == .image })
            else { throw URLError(.badURL) }
            input["attachments"] = try PlusAttachments.encode(attachments, plan: plan, request: text)
            let withFiles = try encode(input)
            guard withFiles.count <= 9_000_000 else { throw URLError(.dataLengthExceedsMaximum) }
            return (withFiles, rows.count < turns.count)
        }
    }
}

extension CompanionClient {
    private func plusJSON(_ operation: MobilePlusOperation,
                          beforeDispatch: @Sendable () async throws -> Void) async throws -> Data {
        let (bytes, _) = try await mobilePlanBytes(operation, beforeDispatch: beforeDispatch)
        defer { bytes.task.cancel() }
        var data = Data()
        for try await byte in bytes {
            guard data.count < operation.limit else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        try Task.checkCancellation()
        return data
    }

    public func mobileBillingHandoff(_ target: MobileBillingTarget, locale: Locale, intent: String? = nil,
                                     beforeDispatch: @Sendable () async throws -> Void) async throws -> URL {
        guard hasAccountExportSession else { throw APIError.badURL }
        try await beforeDispatch()
        let owner = try await mobileHistoryScope()
        guard !owner.account.isEmpty, owner.historyGeneration >= 0 else { throw URLError(.cannotParseResponse) }
        let data = try await plusJSON(.handoff(owner.historyGeneration, target, locale, intent), beforeDispatch: beforeDispatch)
        guard let reply = try? JSONDecoder().decode([String: String].self, from: data),
              reply.count == 1, let code = reply["code"], code.utf8.count == 64,
              code.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              let url = URL(string: "https://app.startupbot.ai/billing/handoff#" + code)
        else { throw URLError(.cannotParseResponse) }
        try await beforeDispatch()
        let current = try await mobileHistoryScope()
        guard owner.account == current.account, owner.historyGeneration == current.historyGeneration else {
            throw CancellationError()
        }
        try Task.checkCancellation()
        return url
    }

    public func mobilePlusStatus(beforeDispatch: @Sendable () async throws -> Void) async throws -> MobilePlusPlan? {
        switch try await mobileBillingStatus(beforeDispatch: beforeDispatch) {
        case .unavailable, .inactive, .resume: return nil
        case .invoicesOnly: throw URLError(.badServerResponse)
        case .active(var plan):
            plan.pendingUpgrade = nil
            plan.allowedTiers = nil
            return plan
        }
    }

    public func mobileBillingStatus(beforeDispatch: @Sendable () async throws -> Void) async throws -> MobileBillingStatus {
        guard hasAccountExportSession else { throw APIError.badURL }
        try await beforeDispatch()
        let owner = try await mobileHistoryScope()
        guard !owner.account.isEmpty, owner.historyGeneration >= 0 else { throw URLError(.cannotParseResponse) }
        let data: Data
        do { data = try await plusJSON(.status(owner.historyGeneration), beforeDispatch: beforeDispatch) }
        catch MobilePlusStatusError.notOffered { return .unavailable }
        catch MobilePlusStatusError.temporarilyUnavailable { return .invoicesOnly }
        let status = try MobilePlusPlan.read(data, sessionID: plusSessionID, owner: owner)
        if case let .active(plan) = status, plan.hasConfirmedExhaustion(at: .now) {
            try await beforeDispatch()
            let current = try await mobileHistoryScope()
            guard current.account == owner.account, current.historyGeneration == owner.historyGeneration else {
                throw CancellationError()
            }
        }
        return status
    }

    public func prepareMobilePlus(_ plan: MobilePlusPlan, model: String,
                                  beforeDispatch: @Sendable () async throws -> Void) async throws -> Bool {
        guard plan.canPrepare else { return false }
        struct Preparation: Decodable { let prepared: Bool }
        let data = try await plusJSON(.prepare(plan, model), beforeDispatch: beforeDispatch)
        return try JSONDecoder().decode(Preparation.self, from: data).prepared
    }

    public func sendMobilePlus(_ plan: MobilePlusPlan, model: String, text: String, id: UUID,
                               history: [MobilePlusTurn], attachments: [PendingMessageAttachment] = [],
                               beforeDispatch: @Sendable () async throws -> Void,
                               onText: @MainActor @Sendable (String) throws -> Void) async throws -> MobilePlusResponse {
        let operation = MobilePlusOperation.draft(plan, model, text, id, history, attachments)
        let (bytes, trimmed) = try await mobilePlanBytes(operation, beforeDispatch: beforeDispatch)
        defer { bytes.task.cancel() }
        var received = 0, line = Data(), reply = PlusStream()
        for try await byte in bytes {
            received += 1
            guard received <= operation.limit, line.count < 65_536 else { throw URLError(.dataLengthExceedsMaximum) }
            if byte == 10 {
                try Task.checkCancellation()
                if let delta = try reply.read(line) { try await onText(delta) }
                line.removeAll(keepingCapacity: true)
            } else { line.append(byte) }
        }
        try Task.checkCancellation()
        if let delta = try reply.read(line) { try await onText(delta) }
        if reply.tooLarge { throw MobilePlusDispatchError.tooLarge }
        guard let final = reply.final else { throw URLError(.cannotParseResponse) }
        let actual = final.model.flatMap { MobilePlusPlan.validModel($0) ? $0 : nil } ?? model
        let details = MobilePlusDetails(model: actual, routedByAuto: model == PlanModelGroup.auto && actual != model,
                                        truncated: final.truncated == true, historyTruncated: trimmed || final.historyTruncated == true)
        if reply.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            guard details.truncated else { throw URLError(.cannotParseResponse) }
            return .lengthLimit(details)
        }
        return .answer(MobilePlusTurn(id: id, question: text, attachmentNames: attachments.map(\.name),
                                     answer: reply.text, details: details,
                                     sessionID: plusSessionID, account: plan.account, tier: plan.tier,
                                     chatScope: plan.chatScope, period: plan.ends, generation: plan.historyGeneration))
    }
}

private struct PlusStream {
    var text = ""
    var final: Frame?
    var tooLarge = false

    struct Frame: Decodable {
        let text, error, model: String?
        let done, truncated, historyTruncated: Bool?
    }

    mutating func read(_ data: Data) throws -> String? {
        if data.allSatisfy({ $0 == 13 || $0 == 32 || $0 == 9 }) { return nil }
        let frame = try JSONDecoder().decode(Frame.self, from: data)
        guard final == nil, !tooLarge else { throw URLError(.cannotParseResponse) }
        if text.isEmpty, frame.error == "too_large",
           let object = try JSONSerialization.jsonObject(with: data) as? [String: String], object == ["error": "too_large"] {
            tooLarge = true
            return nil
        }
        guard frame.error == nil else { throw URLError(.cannotParseResponse) }
        if frame.done == true {
            guard frame.text == nil else { throw URLError(.cannotParseResponse) }
            final = frame
            return nil
        }
        guard let delta = frame.text, !delta.isEmpty, text.utf16.count + delta.utf16.count <= 100_000
        else { throw URLError(.cannotParseResponse) }
        text.append(delta)
        return delta
    }
}
