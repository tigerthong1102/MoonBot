import Foundation

public enum MobileExcerptSelection {
    public static func text(in content: String, range: NSRange) -> String? {
        let string = content as NSString
        guard range.location >= 0, (1...2000).contains(range.length),
              range.location <= string.length - range.length,
              string.rangeOfComposedCharacterSequences(for: range) == range else { return nil }
        let selected = string.substring(with: range)
        return selected.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : selected
    }
}
