// Modified for StartupBot; original copyright and license retained.

import Foundation

public enum Dictation {
    private static let maximumPreferredLanguages = 3

    public static func draft(base: String, transcript: String) -> String {
        let typed = base.trimmingCharacters(in: .whitespacesAndNewlines)
        let spoken = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        if spoken.isEmpty { return typed }
        if typed.isEmpty { return spoken }
        return "\(typed) \(spoken)"
    }

    public static func updateTranscript(_ current: String, new: String) -> String {
        let current = current.trimmingCharacters(in: .whitespacesAndNewlines)
        let new = new.trimmingCharacters(in: .whitespacesAndNewlines)
        if new.isEmpty { return current }
        if current.isEmpty { return new }

        if new.hasPrefix(current) { return new }

        if current.hasPrefix(new) { return current }

        let currentWords = current.split(separator: " ")
        let newWords = new.split(separator: " ")
        let commonWordCount = zip(currentWords, newWords)
            .prefix(while: { $0.lowercased() == $1.lowercased() })
            .count
        if commonWordCount >= 2, commonWordCount * 2 >= currentWords.count {
            return new
        }

        return draft(base: current, transcript: new)
    }

    public static func speechLocales(
        device: String?, app: Locale, supported: Set<Locale>
    ) -> [Locale] {
        var ordered: [Locale] = []
        for preference in [device.map(Locale.init(identifier:)), app].compactMap({ $0 }) {
            let language = preference.language
            guard let code = language.languageCode else { continue }
            let region = preference.region ?? Locale(identifier: language.maximalIdentifier).region
            let matching = supported.filter { candidate in
                candidate.language.languageCode == code && candidate.language.script == language.script
            }.sorted { a, b in
                if (a.region == region) != (b.region == region) { return a.region == region }
                return canonicalIdentifier(a) < canonicalIdentifier(b)
            }
            for candidate in matching where !ordered.contains(candidate) { ordered.append(candidate) }
        }
        return ordered
    }

    public static func revisedTranscript(_ previous: String, hypothesis: String) -> String {
        let next = hypothesis.trimmingCharacters(in: .whitespacesAndNewlines)
        return next.isEmpty ? previous : next
    }

    public static func localeCandidates(
        preferredLanguages: [String] = Locale.preferredLanguages,
        current: Locale = .current
    ) -> [Locale] {
        var seen = Set<String>()
        var result: [Locale] = []
        func add(_ locale: Locale) {
            let key = canonicalIdentifier(locale)
            guard seen.insert(key).inserted else { return }
            result.append(locale)
        }
        for language in preferredLanguages.prefix(maximumPreferredLanguages) {
            add(Locale(identifier: language))
        }
        add(current)
        add(Locale(identifier: "en-US"))
        return result
    }

    public static func canonicalIdentifier(_ locale: Locale) -> String {
        locale.identifier.lowercased().replacingOccurrences(of: "-", with: "_")
    }
}
