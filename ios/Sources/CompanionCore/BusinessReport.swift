import Foundation

extension BotTask {
    public var canReceiveBusinessReport: Bool {
        archivedAt == nil && closedBy == nil && closedAt == nil && routineRunId == nil
    }
}

public struct BusinessReportOffer: Codable, Hashable, Sendable {
    public let key: String
    public let source: String
    public let template: String

    public var access: String? {
        switch (source, template) {
        case ("Gmail", "receivables"), ("Gmail", "invoices"): return "read-gmail"
        case ("Outlook", "receivables"), ("Outlook", "invoices"): return "read-outlook"
        case ("Google Calendar", "meetings"): return "read-calendar"
        default: return nil
        }
    }
}

struct ReportOffersResponse: Decodable { let offers: [BusinessReportOffer] }

public struct BusinessReportDraft: Sendable {
    public let offer: BusinessReportOffer
    public let botID: String
    public let name: String
    public let prompt: String
    public let days: Int
    public let hour: Int
    public let minute: Int
    public let week: String
    public let zone: String
    public let thread: String?

    public init(offer: BusinessReportOffer, botID: String, name: String, prompt: String,
                days: Int, hour: Int, minute: Int, week: String, zone: String, thread: String?) {
        self.offer = offer
        self.botID = botID
        self.name = name
        self.prompt = prompt
        self.days = days
        self.hour = hour
        self.minute = minute
        self.week = week
        self.zone = zone
        self.thread = thread
    }

    func body() throws -> [String: Any] {
        guard let access = offer.access, offer.key.hasPrefix("business-offer:"), !botID.isEmpty,
              [1, 7, 30].contains(days), ["*", "1-5", "0,6"].contains(week),
              (0..<24).contains(hour), (0..<60).contains(minute), TimeZone(identifier: zone) != nil,
              !name.isEmpty, !prompt.isEmpty, thread?.isEmpty != true else { throw APIError.badURL }
        return [
            "businessOfferKey": offer.key, "fromBusinessOffer": true, "enabled": false,
            "botId": botID, "access": access, "prompt": prompt, "name": name,
            "resultsThreadId": (thread as Any?) ?? NSNull(),
            "businessReport": ["template": offer.template, "days": days] as [String: Any],
            "schedule": ["type": "cron", "expression": "\(minute) \(hour) * * \(week)", "timeZone": zone],
        ]
    }
}
