import Foundation

public struct InvestmentBrief: Sendable {
    public static let fields = ["market", "goal", "assets", "style", "risk"]
    public var enabled = false
    public var answers: [String: String] = [:]
    public init() {}

    public func composed(_ input: String, region: String?, label: (String) -> String) -> String {
        guard enabled else { return input }
        var lines = [input.trimmingCharacters(in: .whitespacesAndNewlines), label("title")].filter { !$0.isEmpty }
        if let region, !region.isEmpty, (answers["market"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            lines.append(label("region") + " · " + region)
        }
        for key in Self.fields {
            let value = (answers[key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !value.isEmpty { lines.append(label(key) + " · " + value) }
        }
        return lines.joined(separator: "\n")
    }

    public static func previous(_ question: String?, translations: [[String: String]] = [],
                                label: (String) -> String) -> [String: String] {
        guard let question else { return [:] }
        let lines = question.components(separatedBy: "\n")
        let current = Dictionary(uniqueKeysWithValues: (fields + ["title", "region"]).map { ($0, label($0)) })
        let all = [current] + translations
        guard let start = lines.lastIndex(where: { line in all.contains { $0["title"] == line } }) else { return [:] }
        let possible = all.filter { $0["title"] == lines[start] }
        var saved: [String: String] = [:]
        for line in lines.dropFirst(start + 1) {
            guard let split = line.range(of: " · ") else { break }
            let name = String(line[..<split.lowerBound])
            if possible.contains(where: { $0["region"] == name }) { continue }
            guard let key = fields.first(where: { key in possible.contains { $0[key] == name } }) else { break }
            saved[key] = String(line[split.upperBound...])
        }
        return saved
    }
}
