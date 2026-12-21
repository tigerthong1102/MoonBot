import Foundation

/// Classifies only the new, acknowledged user turn. Never persists the input.
struct QuestionHints: Sendable {
    struct Rule: Decodable { let id: String; let terms: [String] }
    static let current: QuestionHints? = {
        guard let rules = Bundle.main.url(forResource: "prompts", withExtension: "json", subdirectory: "discovery"),
              let blocked = Bundle.main.url(forResource: "exclude", withExtension: "json", subdirectory: "discovery")
        else { return nil }
        return try? QuestionHints(rules: Data(contentsOf: rules), blocked: Data(contentsOf: blocked))
    }()

    private let terms: [(String, String)]
    private let excluded: [String]

    init(rules: Data, blocked: Data) throws {
        excluded = try JSONDecoder().decode([String].self, from: blocked)
        let groups = try JSONDecoder().decode([Rule].self, from: rules)
        terms = groups.flatMap { rule in rule.terms.map { (rule.id, Self.words($0)) } }
            .sorted { $0.1.utf16.count > $1.1.utf16.count }
    }

    private static func words(_ s: String) -> String {
        let value = s.replacingOccurrences(of: #"[^\p{L}\p{M}\p{N}]+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        if value.range(of: #"[\p{Han}\p{Katakana}]"#, options: .regularExpression) != nil { return value }
        return " " + value + " "
    }

    func match(_ message: String) -> String? {
        guard !message.isEmpty, !message.hasPrefix("/"), !message.hasPrefix("@"), message.utf16.count <= 480,
              message.range(of: #"[\n\r\x60]|\d{6}"#, options: .regularExpression) == nil else { return nil }
        let clean = message.precomposedStringWithCanonicalMapping.lowercased()
        guard !excluded.contains(where: { clean.contains($0) }) else { return nil }
        let padded = " " + Self.words(clean).trimmingCharacters(in: .whitespaces) + " "
        return terms.first { padded.contains($0.1) }?.0
    }
}
