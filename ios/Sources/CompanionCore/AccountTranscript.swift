// Modified for StartupBot; original copyright and license retained.
import Foundation

extension CompanionClient {
    public static func resumeURL(thread: String) -> URL? {
        guard UUID(uuidString: thread)?.uuidString.lowercased() == thread else { return nil }
        return URL(string: "https://app.startupbot.ai/#conversation=\(thread)")
    }

    public struct Transcript: Decodable, Sendable {
        public struct Conversation: Decodable, Identifiable, Sendable {
            public let id, title: String
            public let updated: Int64
        }

        public struct Line: Decodable, Identifiable, Sendable {
            public let id, text, role: String
            public let at: Int64
            public let name: String?
            public let photos: [String]?
        }

        public let title: String?
        public let threads: [Conversation]?
        public let messages: [Line]?
        public let before: String?
        public let jpeg: Data?
    }
}
