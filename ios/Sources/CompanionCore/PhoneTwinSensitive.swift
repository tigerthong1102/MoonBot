import Foundation

/// A local safeguard for recognized credential formats. Never put input in an error or log.
public enum PhoneTwinSensitive {
    private static let patterns = [
        #"(?m)^\s*(?:(?:a|dap):\s*)?[0-9]{6}\s*$"#,
        #"\b(?:password|passwd|passphrase|passcode|(?:recovery|seed)[ _-]+phrase|ma[ _-]+dang[ _-]+nhap|mat\s*khau|senha|api[\s_-]*key|access[\s_-]*key|private[\s_-]*key|client[\s_-]*secret|secret[\s_-]*key|authorization|(?:refresh[\s_-]*|access[\s_-]*|auth[\s_-]*)?token|pin|otp|ma\s*(?:otp|xac\s*thuc)|(?:one[\s-]*time|verification|security)[\s-]*(?:passcode|code)|card\s*(?:number|no)|so\s*the|cvv|cvc)\b["']?\s*(?::|=|\bis\b|\bla\b|\be\b)"#,
        #"\b(?:password|passwd|passphrase|passcode|(?:recovery|seed)[ _-]+phrase|ma[ _-]+dang[ _-]+nhap|mat\s*khau|senha|api[\s_-]*key|token|pin|otp|ma\s*xac\s*thuc|verification\s*code)\b(?:[^?\n]{0,48}[?？])?[ \t]*\r?\n\s*\S"#,
        #"\bbearer\s+[a-z0-9+/_.=-]{4,}|\b(?:otp|pin|cvv|cvc|ma\s*xac\s*thuc|verification\s*code)\D{0,20}\d{3,8}\b"#,
        #"(?:\bsk-(?:proj-|ant-|live-)?[a-z0-9_-]{8,}|\b(?:gh[pousr]_|github_pat_|xox[baprs]-|akia|asia|aiza|rk_live_|sk_live_|sk_test_)[a-z0-9_-]{8,}|-----begin [a-z ]*private key-----|\beyj[a-z0-9_-]{5,}\.[a-z0-9_-]{6,}\.[a-z0-9_-]{6,})"#,
    ].map { try! NSRegularExpression(pattern: $0) }
    private static let policySentence = try! NSRegularExpression(pattern: #"(?m)^[ \t]*(?:(?:q|a|hoi|dap):[ \t]*)?(?:(?:(?:your|the|a)[ \t]+)?password[ \t]+is[ \t]+(?:case[- ](?:in)?sensitive|required|optional)|(?:the[ \t]+)?api[ _-]+key[ \t]+is[ \t]+(?:created|generated|managed|configured)[ \t]+(?:in|under)[ \t]+(?:the[ \t]+)?(?:account[ \t]+|developer[ \t]+)?settings)\.?[ \t]*$"#)
    private static let basic = try! NSRegularExpression(pattern: #"(?i)\bbasic\s+([a-z0-9+/]+={0,2})"#)
    private static let uuid = try! NSRegularExpression(pattern: #"(?<![a-z0-9])[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?![a-z0-9])"#)
    private static let card = try! NSRegularExpression(pattern: #"(?<![0-9])(?:[0-9][\s-]?){12,18}[0-9](?![0-9])"#)

    public static func blocks(_ input: String) -> Bool {
        let folded = input.decomposedStringWithCompatibilityMapping
        var text = ""
        for scalar in folded.unicodeScalars {
            if [.format, .nonspacingMark].contains(scalar.properties.generalCategory) { continue }
            if scalar.properties.numericType == .decimal, let digit = scalar.properties.numericValue {
                text += String(Int(digit))
            } else { text.unicodeScalars.append(scalar) }
        }
        for match in basic.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let span = Range(match.range(at: 1), in: text) else { continue }
            let token = String(text[span])
            let padded = token + String(repeating: "=", count: (4 - token.utf8.count % 4) % 4)
            if Data(base64Encoded: padded)?.contains(0x3a) == true { return true }
        }
        text = text.lowercased().replacingOccurrences(of: "đ", with: "d")
        let original = NSRange(text.startIndex..., in: text)
        text = policySentence.stringByReplacingMatches(in: text, range: original, withTemplate: "")
        let range = NSRange(text.startIndex..., in: text)
        if patterns.contains(where: { $0.firstMatch(in: text, range: range) != nil }) { return true }
        let cardText = uuid.stringByReplacingMatches(in: text, range: range, withTemplate: "x")
        for match in card.matches(in: cardText, range: NSRange(cardText.startIndex..., in: cardText)) {
            guard let span = Range(match.range, in: cardText) else { continue }
            let digits = cardText[span].compactMap(\.wholeNumberValue)
            guard !digits.allSatisfy({ $0 == digits.first }) else { continue }
            var sum = 0
            for (i,digit) in digits.reversed().enumerated() {
                let value = i.isMultiple(of: 2) ? digit : digit * 2
                sum += value > 9 ? value - 9 : value
            }
            if sum.isMultiple(of: 10) { return true }
        }
        return false
    }
}
