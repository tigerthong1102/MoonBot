import Foundation

public struct CompanyIndex: Decodable, Sendable {
    public struct Entry: Decodable, Identifiable, Sendable {
        public let id, name: String
    }
    public let version: Int
    public let companies: [Entry]
    public let reviewOnly: Bool?
    public let profileAccess: Bool?
    public let profilesOnly: Bool?
    public var canManageProfiles: Bool { reviewOnly != true || profileAccess == true }
}

public struct CompanyRecord: Decodable, Sendable, Identifiable {
    public let registrationAvailable: Bool?
    public let profilesOnly, renameAvailable, pauseAvailable: Bool?

    public func correctedName(_ proposed: String) -> String? {
        guard renameAvailable == true, !revoked, revision >= 0, revision < Int.max,
              !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              CompanySetup.validField(proposed, limit: 100) else { return nil }
        let trimmed = proposed.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty || trimmed == name ? nil : trimmed
    }

    public struct KenOffer: Decodable, Sendable {
        public let after, contextFrom, outcomeFrom: String?
        public let slots: Int?
        public let retryOf: String?
        public let memoryRevision: String?
        public let period: String
        public let limit, available: Int64
        public let models: [String]
        public let modelLimits: [String: Int64]?
        public struct Recommendation: Decodable, Sendable {
            public let decision, draft: String
        }
        public let recommended: Recommendation?

        public func automaticModel(question: String?, sharing: Bool) -> String? {
            guard isConsistent, retryOf == nil, let recommended, modelLimits != nil else { return nil }
            let prompt = (question ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let rewrite = ["rewrite ", "rephrase ", "shorten ", "viết lại ", "rút gọn ", "reescribe ",
                           "réécris ", "kürze ", "reescreva ", "riscrivi ", "перепиши ", "перефразуй ",
                           "skróć ", "kısalt ", "بازنویسی ", "संक्षिप्त ", "tulis ulang ", "ย่อ", "要約", "요약", "改写", "改寫"]
            let simple = !sharing && prompt.count <= 160 && rewrite.contains(where: prompt.hasPrefix)
                && !prompt.contains(where: { $0.isNumber || $0.isNewline || $0 == "?" })
            let id = simple ? recommended.draft : recommended.decision
            let amount = ceiling(for: id)
            return amount > 0 && amount <= min(available, 200_000) ? id : nil
        }
        public func ceiling(for model: String) -> Int64 {
            guard models.contains(model) else { return 0 }
            return modelLimits?[model] ?? limit
        }
        public let windows: [PlanWindow]

        public var isConsistent: Bool {
            !period.isEmpty && limit == 10_000 && available >= 0 &&
                !models.isEmpty && Set(models).count == models.count &&
                models.allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } &&
                (modelLimits.map { values in
                    Set(values.keys) == Set(models) && values.values.allSatisfy { (0...min(available, 200_000)).contains($0) }
                } ?? true) &&
                PlanWindow.valid(windows, available: available)
        }
    }
    public let ken: KenOffer?
    public let kenNext: KenOffer?
    public let kenFull: Bool?
    public let kenReportFor: String?
    public struct Draft: Decodable, Identifiable, Sendable {
        public let id, kind, output, status: String
        public let ken, incomplete: Bool?
        public let question, after, contextFrom, outcome, outcomeFrom: String?
        public func canShareResult(in offer: KenOffer) -> Bool {
            ken == true && kind == "ken" && !id.isEmpty && id == offer.after && id == offer.outcomeFrom &&
                status == "accepted" && incomplete != true && outcome.map(CompanyAction.validQuestion) == true
        }
        public func canInclude(in offer: KenOffer) -> Bool {
            ken == true && kind == "ken" && !id.isEmpty && id == offer.after && id == offer.contextFrom &&
                incomplete != true && (status == "review" || status == "accepted") &&
                !output.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        public let model: String?
        public let modelCalls, providerCostMicros: Int?
    }
    public let id, name: String
    public let revision: Int
    public let goal, priority, deadline, blocker, source, locale: String?
    public let template, businessLabel: String?
    public struct Competitor: Decodable, Identifiable, Sendable {
        public struct Observation: Decodable, Sendable {
            public let note, source: String
            public let area: String?
            public let at: Int64
        }
        public let id, name: String
        public let observations: [Observation]
        public let due: Bool
    }
    public struct Suggestion: Decodable, Sendable {
        public let name, reason: String
    }
    public let marketArea: String?
    public let competitors: [Competitor]?
    public let competitorIdeas: [Suggestion]?
    public var businessType: String? {
        guard !revoked, let template, CompanySetup.businessTypes.contains(template) else { return nil }
        return template == "custom" ? businessLabel : template
    }
    public let updatedAt: Int64?
    public let paused, stale, revoked: Bool
    public struct EarlierUsage: Decodable, Sendable {
        public let modelCalls, providerCostMicros: Int?
        public var measured: (calls: Int, dollars: Decimal)? {
            guard let calls = modelCalls, calls >= 0, let cost = providerCostMicros, cost >= 0,
                  calls > 0 || cost == 0 else { return nil }
            return (calls, Decimal(cost) / 1_000_000)
        }
    }
    public let earlierUsage: EarlierUsage?
    public let hasRemaining: Bool?
    public let available: [String]
    public let tasks: [Draft]
}

public struct CompanySetup: Sendable {
    public static let businessTypes = [
        "unknown", "custom", "saas", "agency", "shop",
        "advertising", "realEstate", "creativeMedia", "retail", "wholesale",
        "manufacturing", "construction", "foodService", "travel", "education",
        "healthcare", "beautyFitness", "agriculture", "transport", "software",
        "professional", "financial", "homeServices", "events", "nonprofit",
    ]
    public var name = "", goal = "", product = "", audience = "", source = ""
    public var template = "unknown", stage = "", businessLabel = ""
    public init() {}
    /// Check controls separately from the submitted text. Persian words can contain a non-joiner between letters.
    static func textForControlCheck(_ text: String) -> String {
        text.replacingOccurrences(of: #"(?<=\p{L})\x{200C}(?=\p{L})"#, with: "", options: .regularExpression)
    }

    public static func validField(_ value: String, limit: Int) -> Bool {
        !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        value.utf16.count <= limit &&
        textForControlCheck(value).rangeOfCharacter(from: CharacterSet.controlCharacters.union(.newlines)) == nil
    }

    public var complete: Bool {
        var fields = [(name,100),(goal,300),(product,300),(audience,200),(source,200)]
        if template == "custom" { fields.append((businessLabel,100)) }
        return fields.allSatisfy { value, limit in
            Self.validField(value, limit: limit)
        } && Self.businessTypes.contains(template) && ["new","existing"].contains(stage)
    }
}

public enum CompanyAction: Sendable {
    case kenPlan(CompanyRecord, model: String, question: String? = nil, contextFrom: String? = nil, includeOutcome: Bool = false, includeBusinessType: Bool = false)
    case kenOutcome(CompanyRecord, task: String, text: String)

    public static func fitsContext(goal: String, question: String, draft: CompanyRecord.Draft?, outcome: String?, businessType: String? = nil) -> Bool {
        var input: [String: Any] = ["goal": goal, "question": question.trimmingCharacters(in: .whitespacesAndNewlines)]
        if let draft {
            var previous = ["draft": draft.output]
            previous["question"] = draft.question
            input["previous"] = previous
        }
        if let outcome { input["outcome"] = outcome }
        if let businessType { input["businessType"] = businessType }
        guard let data = try? JSONSerialization.data(withJSONObject: input, options: .withoutEscapingSlashes)
        else { return false }
        return data.count <= 6_000
    }

    public static func validQuestion(_ text: String) -> Bool {
        let excluded = CharacterSet.controlCharacters.subtracting(CharacterSet(charactersIn: "\n"))
        return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            text.utf16.count <= 600 && CompanySetup.textForControlCheck(text).rangeOfCharacter(from: excluded) == nil
    }
    case serviceArea(CompanyRecord, area: String)
    case track(CompanyRecord, name: String)
    case observe(CompanyRecord, entry: String, note: String, source: String)
    case removeCompetitor(CompanyRecord, entry: String)
    case read(String, recoverKen: Bool = false)
    case visit(String)
    case rename(CompanyRecord, name: String)
    case create(CompanySetup, version: Int, language: String)
    case draft(CompanyRecord, kind: String)
    case decide(CompanyRecord, task: String, accept: Bool)
    case pause(CompanyRecord, paused: Bool)

    func body(account: String) throws -> [String: Any] {
        var body: [String: Any] = ["account": account]
        switch self {
        case let .serviceArea(record, area):
            try record.prepareMarketChange(&body, entry: nil)
            guard let value = area.isEmpty ? "" : Self.validArea(area) else { throw CocoaError(.coderInvalidValue) }
            body["action"] = "competitorArea"
            body["area"] = value
        case let .track(record, name):
            try record.prepareMarketChange(&body, entry: nil)
            guard let value = Self.marketField(name, 80), (record.competitors?.count ?? 0) < 12 else { throw CocoaError(.coderInvalidValue) }
            body["action"] = "competitorAdd"
            body["name"] = value
        case let .observe(record, entry, note, source):
            try record.prepareMarketChange(&body, entry: entry)
            guard let note = Self.marketField(note, 180), let source = Self.marketField(source, 160) else { throw CocoaError(.coderInvalidValue) }
            body["action"] = "competitorNote"
            body["note"] = note
            body["source"] = source
        case let .removeCompetitor(record, entry):
            try record.prepareMarketChange(&body, entry: entry)
            body["action"] = "competitorRemove"
            body["confirm"] = entry
        case let .kenOutcome(record, task, text):
            guard record.profilesOnly != true, record.kenReportFor == task, !task.isEmpty, !record.paused, !record.revoked, !record.stale,
                  let draft = record.tasks.first(where: { $0.ken == true }), draft.kind == "ken", draft.id == task,
                  draft.status == "accepted", draft.incomplete != true, draft.outcome == nil, Self.validQuestion(text)
            else { throw CocoaError(.coderInvalidValue) }
            body["action"] = "kenOutcome"
            body["task"] = task
            body["confirm"] = task
            body["id"] = record.id
            body["revision"] = record.revision
            body["outcome"] = text.trimmingCharacters(in: .whitespacesAndNewlines)
        case let .kenPlan(record, model, question, contextFrom, includeOutcome, includeBusinessType):
            if includeBusinessType {
                guard record.businessType != nil else { throw CocoaError(.coderInvalidValue) }
                body["includeBusinessType"] = true
            }
            let business = includeBusinessType ? record.businessType : nil
            let prior = record.tasks.filter { $0.ken == true }
            guard record.profilesOnly != true, let offer = prior.isEmpty ? record.ken : record.kenNext,
                  !record.paused, !record.revoked, !record.stale, record.kenFull != true,
                  offer.after == prior.first?.id, offer.models.contains(model), !model.isEmpty,
                  offer.ceiling(for: model) > 0, offer.available >= offer.ceiling(for: model)
            else { throw CocoaError(.coderInvalidValue) }
            guard offer.isConsistent else { throw CocoaError(.coderInvalidValue) }
            if includeOutcome {
                guard let draft = prior.first, draft.status == "accepted", let outcome = draft.outcome,
                      Self.validQuestion(outcome) else { throw CocoaError(.coderInvalidValue) }
                if contextFrom == nil {
                    guard draft.canShareResult(in: offer), let question, let goal = record.goal,
                          Self.fitsContext(goal: goal, question: question, draft: nil, outcome: outcome, businessType: business)
                    else { throw CocoaError(.coderInvalidValue) }
                    body["outcomeFrom"] = draft.id
                }
            }
            if let contextFrom {
                guard let question, let goal = record.goal, let draft = prior.first, draft.id == contextFrom,
                      draft.canInclude(in: offer), Self.fitsContext(goal: goal, question: question, draft: draft,
                                                                  outcome: includeOutcome ? draft.outcome : nil, businessType: business)
                else { throw CocoaError(.coderInvalidValue) }
                body["contextFrom"] = contextFrom
            }
            if let question {
                guard Self.validQuestion(question), let slots = offer.slots, slots > 0,
                      slots == 6 - prior.count, let goal = record.goal, !goal.isEmpty
                else { throw CocoaError(.coderInvalidValue) }
                body["action"] = includeOutcome ? "kenAdapt" : "kenAsk"
                body["question"] = question.trimmingCharacters(in: .whitespacesAndNewlines)
                if let after = offer.after { body["after"] = after }
            } else {
                guard prior.isEmpty else { throw CocoaError(.coderInvalidValue) }
                body["action"] = "kenPlan"
            }
            body["id"] = record.id
            body["confirm"] = record.id
            body["revision"] = record.revision
            body["period"] = offer.period
            if let revision = offer.memoryRevision { body["memoryRevision"] = revision }
            if let retryOf = offer.retryOf { body["retryOf"] = retryOf }
            body["limit"] = offer.ceiling(for: model)
            body["model"] = model
        case let .read(id, recoverKen):
            body["action"] = "read"
            body["id"] = id
            if recoverKen { body["recoverKen"] = true }
        case let .visit(id):
            body["action"] = "visit"
            body["id"] = id
        case let .rename(record, name):
            guard let corrected = record.correctedName(name) else { throw CocoaError(.coderInvalidValue) }
            body["action"] = "rename"
            body["id"] = record.id
            body["revision"] = record.revision
            body["name"] = corrected
        case let .create(setup, version, language):
            guard setup.complete else { throw CocoaError(.coderInvalidValue) }
            body["action"] = "create"
            body["version"] = version
            var profile: [String: Any] = ["version": 1, "approved": true, "consent": false,
                "locale": language, "name": setup.name, "goal": setup.goal,
                "product": setup.product, "audience": setup.audience, "source": setup.source,
                "stage": setup.stage, "template": setup.template]
            if setup.template == "custom" {
                profile["businessLabel"] = setup.businessLabel.trimmingCharacters(in: .whitespacesAndNewlines)
            }
            body["profile"] = profile
        case let .draft(record, kind):
            guard record.profilesOnly != true else { throw CocoaError(.coderInvalidValue) }
            body["action"] = "draft"
            body["kind"] = kind
            body["id"] = record.id
            body["revision"] = record.revision
        case let .decide(record, task, accept):
            guard record.profilesOnly != true else { throw CocoaError(.coderInvalidValue) }
            body["action"] = accept ? "accept" : "reject"
            body["task"] = task
            body["id"] = record.id
            body["revision"] = record.revision
        case let .pause(record, paused):
            guard record.pauseAvailable != false, !record.revoked, !(record.profilesOnly == true && record.hasRemaining == true)
            else { throw CocoaError(.coderInvalidValue) }
            body["action"] = paused ? "pause" : "resume"
            body["id"] = record.id
            body["revision"] = record.revision
        }
        return body
    }
}

extension CompanyRecord {
    fileprivate func prepareMarketChange(_ body: inout [String: Any], entry: String?) throws {
        guard profilesOnly != true, !paused, !revoked, let competitors else { throw CocoaError(.coderInvalidValue) }
        if let entry {
            guard !entry.isEmpty, competitors.contains(where: { $0.id == entry }) else { throw CocoaError(.coderInvalidValue) }
            body["entry"] = entry
        }
        body["id"] = id
        body["revision"] = revision
    }
}

extension CompanyAction {
    public static func appendingMarketLine(_ line: String, to question: String) -> String? {
        guard let line = marketField(line, 600),
              !question.components(separatedBy: "\n").contains(where: { $0.trimmingCharacters(in: .whitespaces) == line })
        else { return nil }
        let separator = question.isEmpty || question.hasSuffix("\n") ? "" : "\n"
        let draft = question + separator + line
        return validQuestion(draft) ? draft : nil
    }

    public static func validArea(_ raw: String) -> String? {
        guard let area = marketField(raw, 90), area.rangeOfCharacter(from: CharacterSet(charactersIn: "|｜◇")) == nil else { return nil }
        return area
    }

    public static func marketField(_ raw: String, _ limit: Int) -> String? {
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value.utf16.count <= limit,
              value.rangeOfCharacter(from: CharacterSet.controlCharacters.union(.newlines)) == nil else { return nil }
        return value
    }

    func verifyMarketChange(_ result: CompanyRecord) throws {
        guard let items = result.competitors else {
            switch self {
            case .serviceArea, .track, .observe, .removeCompetitor: throw URLError(.cannotParseResponse)
            default: return
            }
        }
        let prior: CompanyRecord
        let valid: Bool
        switch self {
        case let .serviceArea(record, area):
            prior = record
            valid = area.isEmpty ? result.marketArea == nil : result.marketArea == Self.validArea(area)
        case let .track(record, name):
            prior = record
            valid = items.first?.name == Self.marketField(name, 80) && items.count == (record.competitors?.count ?? 0) + 1
        case let .observe(record, entry, note, source):
            prior = record
            let latest = items.first { $0.id == entry }?.observations.first
            valid = latest?.area == record.marketArea && latest?.note == Self.marketField(note, 180) && latest?.source == Self.marketField(source, 160)
        case let .removeCompetitor(record, entry):
            prior = record
            valid = !items.contains { $0.id == entry } && items.count + 1 == record.competitors?.count
        default: return
        }
        guard valid, !result.revoked, result.id == prior.id, result.revision > prior.revision else { throw URLError(.cannotParseResponse) }
    }
}
