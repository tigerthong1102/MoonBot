import Foundation

public struct KenFormula {
    private static let operand = #"[\u061c\u200e\u200f]*(?:[+−-]?\(+)?[+−-]?\p{Nd}(?:[.,٫٬\u00a0\u202f]?\p{Nd})*+(?:[ \t\u00a0\u202f]*[%٪])?[\u061c\u200e\u200f]*\)*"#
    private static let operation = #"[ \t\u00a0\u202f]*[×÷+−=<>≤≥≠*/-][ \t\u00a0\u202f]*"#
    private static let connector = try! NSRegularExpression(pattern: operation)
    private static let expression = try! NSRegularExpression(
        pattern: #"(?<![^\s\p{Z}\p{Pi}\[\{“‘"'\u2066-\u2068])\#(operand)(?:\#(operation)\#(operand))++(?!(?<=\p{Nd})[.,\u00a0\u202f]\p{Nd})(?![^\s\p{Z}\p{Pf}\]\}.,?!:;…。，、！？؟،؛"'’”\u2069])"#
    )
    private static let operators = try! NSRegularExpression(pattern: #"(?<=[\p{Nd}%٪)])[\u061c\u200e\u200f]*([ \t\u00a0\u202f]*)([×÷+−=<>≤≥≠*/-])([ \t\u00a0\u202f]*)"#)

    private static func calculations(_ source: String, raw: NSString) -> [NSRange] {
        var spans: [NSRange] = []
        for match in expression.matches(in: source, range: NSRange(location: 0, length: raw.length)) {
            var start = match.range.location
            var depth = 0
            func include(_ end: Int) {
                let part = NSRange(location: start, length: end - start)
                let fragment = raw.substring(with: part)
                for piece in expression.matches(in: fragment, range: NSRange(location: 0, length: part.length)) {
                    spans.append(NSRange(location: start + piece.range.location, length: piece.range.length))
                }
            }
            for i in start..<NSMaxRange(match.range) {
                let unit = raw.character(at: i)
                if unit == 40 { depth += 1 }
                if unit != 41 { continue }
                if depth > 0 { depth -= 1 } else {
                    let count = spans.count
                    include(i)
                    start = i + 1
                    let rest = NSRange(location: start, length: NSMaxRange(match.range) - start)
                    if let op = connector.firstMatch(in: source, options: .anchored, range: rest) {
                        let symbol = raw.substring(with: op.range).trimmingCharacters(in: .whitespaces)
                        if spans.count > count || !"+−-".contains(symbol) { start = NSMaxRange(op.range) }
                    }
                }
            }
            if start == match.range.location { spans.append(match.range) }
            else { include(NSMaxRange(match.range)) }
        }
        return spans
    }

    public let source: String
    public let display: String
    private let inserted: IndexSet

    public init(_ source: String, isolate: Bool = true) {
        self.source = source
        let raw = source as NSString
        var output = ""
        var start = 0
        var inserted = IndexSet()
        func insert(_ character: String, at offset: Int) {
            output += raw.substring(with: NSRange(location: start, length: offset - start))
            inserted.insert(offset + inserted.count)
            output += character
            start = offset
        }
        for range in Self.calculations(source, raw: raw) {
            let ops = Self.operators.matches(in: source, range: range)
            guard !ops.isEmpty else { continue }
            if !raw.substring(with: range).contains("=") && ops.contains(where: {
                "-*/".contains(raw.substring(with: $0.range(at: 2)))
            }) { continue }
            if isolate {
                insert("\u{2066}", at: range.location)
                insert("\u{202d}", at: range.location)
            }
            for op in ops {
                if op.range(at: 1).length == 0 { insert(" ", at: op.range(at: 2).location) }
                if op.range(at: 3).length == 0 { insert(" ", at: NSMaxRange(op.range)) }
            }
            if isolate {
                insert("\u{202c}", at: NSMaxRange(range))
                insert("\u{2069}", at: NSMaxRange(range))
            }
        }
        self.display = start == 0 ? source : output + raw.substring(from: start)
        self.inserted = inserted
    }

    public func appending(_ other: KenFormula) -> KenFormula {
        var offsets = other.inserted
        offsets.shift(startingAt: 0, by: display.utf16.count)
        return KenFormula(source: source + other.source, display: display + other.display, inserted: inserted.union(offsets))
    }

    private init(source: String, display: String, inserted: IndexSet) {
        self.source = source
        self.display = display
        self.inserted = inserted
    }

    public func original(in range: NSRange) -> String? {
        guard range.location >= 0, range.length >= 0, range.location <= display.utf16.count,
              range.length <= display.utf16.count - range.location else { return nil }
        let start = range.location - inserted.count(in: 0..<range.location)
        let end = NSMaxRange(range) - inserted.count(in: 0..<NSMaxRange(range))
        return (source as NSString).substring(with: NSRange(location: start, length: end - start))
    }
}

extension KenParagraph {
    static func readableFormula(_ text: String) -> String {
        KenFormula(text, isolate: false).display
    }
}
