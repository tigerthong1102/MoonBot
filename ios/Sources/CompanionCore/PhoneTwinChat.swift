import Foundation

/// Messages entered in the local phone chat. Learned answers always resolve through their source.
public struct PhoneTwinChat: Codable, Equatable {
    public struct Entry: Codable, Equatable, Identifiable {
        public let id: UUID
        public let text: String
        public let replyTo: UUID?
        public fileprivate(set) var approved: Bool

        fileprivate var inlineLesson: (question: String, answer: String)? {
            let lines = text.components(separatedBy: "\n")
            guard lines.count == 2, lines[0].hasPrefix("Q:"), lines[1].hasPrefix("A:") else { return nil }
            let question = lines[0].dropFirst(2).trimmingCharacters(in: .whitespaces)
            let answer = lines[1].dropFirst(2).trimmingCharacters(in: .whitespaces)
            return question.isEmpty || answer.isEmpty ? nil : (question, answer)
        }
    }
    public private(set) var entries: [Entry] = []
    public init() {}

    public mutating func send(_ text: String, replyingTo: UUID? = nil) -> Bool {
        let content = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard entries.count < 100, !content.isEmpty, content.utf16.count <= 2000 else { return false }
        if let replyingTo, !entries.contains(where: { $0.id == replyingTo && Self.isQuestion($0) }) { return false }
        entries.append(Entry(id: UUID(), text: content, replyTo: replyingTo, approved: false))
        return true
    }
    public mutating func approve(_ id: UUID, enabled: Bool) {
        guard let index = entries.firstIndex(where: { $0.id == id }), lesson(for: entries[index]) != nil else { return }
        entries[index].approved = enabled
    }
    public mutating func remove(_ id: UUID) { entries.removeAll { $0.id == id } }

    public static func isQuestion(_ entry: Entry) -> Bool {
        entry.replyTo == nil && !entry.text.contains("\n") && entry.text.hasSuffix("?")
    }

    public func lesson(for entry: Entry) -> (question: String, answer: String)? {
        if let id = entry.replyTo {
            guard let question = entries.first(where: { $0.id == id && Self.isQuestion($0) }) else { return nil }
            return (question.text, entry.text)
        }
        return entry.inlineLesson
    }

    public func reply(to message: Entry) -> String? {
        guard let index = entries.firstIndex(where: { $0.id == message.id }) else { return nil }
        let matches = entries.filter { lesson(for: $0)?.question == message.text }
        guard let source = matches.first, matches.count == 1, source.approved,
              entries[..<index].contains(where: { $0.id == source.id }) else { return nil }
        return lesson(for: source)?.answer
    }
}
