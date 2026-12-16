// Modified for StartupBot; original copyright and license retained.
import ActivityKit
import AppIntents
import Foundation
import CompanionCore

struct BotActivityAttributes: ActivityAttributes {
    public typealias ContentState = BotActivityContent

    var connectionID: String?
    var botId: String
    var threadId: String
    var name: String
    var color: String
}

struct AnswerApprovalIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = LocalizedStringResource("Answer", table: "BotActivity")
    static var isDiscoverable = false

    @Parameter(title: LocalizedStringResource("Computer", table: "BotActivity")) var connectionID: String?
    @Parameter(title: LocalizedStringResource("Thread", table: "BotActivity")) var threadId: String
    @Parameter(title: LocalizedStringResource("Request", table: "BotActivity")) var requestId: String
    @Parameter(title: LocalizedStringResource("Choice", table: "BotActivity")) var choice: String
    @Parameter(title: LocalizedStringResource("Permission", table: "BotActivity")) var isPermission: Bool

    init() {}
    init(connectionID: String?, threadId: String, requestId: String, choice: String, isPermission: Bool) {
        self.connectionID = connectionID
        self.threadId = threadId
        self.requestId = requestId
        self.choice = choice
        self.isPermission = isPermission
    }

    nonisolated(unsafe) static var handler: ((_ connectionID: String?, _ threadId: String, _ requestId: String, _ choice: String, _ isPermission: Bool) async -> Void)?

    func perform() async throws -> some IntentResult {
        await Self.handler?(connectionID, threadId, requestId, choice, isPermission)
        return .result()
    }
}
