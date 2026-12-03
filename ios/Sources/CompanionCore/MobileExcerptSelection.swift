import Foundation

public enum MobileExcerptSelection {
    public static func citationRange(in content: String, start: Int, end: Int, quote: String) -> NSRange? {
        let string = content as NSString
        guard start >= 0, end > start, end <= string.length, end - start <= 2000,
              !(0xdc00...0xdfff).contains(string.character(at: start)),
              !(0xd800...0xdbff).contains(string.character(at: end - 1)) else { return nil }
        let range = NSRange(location: start, length: end - start)
        return string.substring(with: range).utf16.elementsEqual(quote.utf16) ? range : nil
    }

    public static func text(in content: String, range: NSRange) -> String? {
        let string = content as NSString
        guard range.location >= 0, (1...2000).contains(range.length),
              range.location <= string.length - range.length,
              string.rangeOfComposedCharacterSequences(for: range) == range else { return nil }
        let selected = string.substring(with: range)
        return selected.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : selected
    }
}
