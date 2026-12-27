// Modified for StartupBot.
import Foundation
import CryptoKit

public struct FilePointedRef: Codable, Hashable, Sendable {
    public let appId: String
    public let label: String
}

public struct NativeFileReviewTarget: Hashable, Sendable {
    public let botId: String
    public let threadId: String
    public let messageId: String
    public let path: String

    public init?(botId: String, threadId: String, messageId: String, path raw: String) {
        let safeID: (String) -> Bool = { !$0.isEmpty && $0.count <= 200 && $0.utf8.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
        } }
        guard safeID(botId), safeID(threadId), safeID(messageId),
              case let .desktopFile(path) = LocalMessageLink.resolve(raw),
              path.utf16.count <= 1024, NativeFileReviewSnapshot.isPlainText(path),
              ["md", "txt"].contains(URL(fileURLWithPath: path).pathExtension.lowercased()) else { return nil }
        self.botId = botId; self.threadId = threadId; self.messageId = messageId; self.path = path
    }
}

public struct NativeFileReviewSnapshot: Sendable {
    public static let maximumBytes = 512 * 1024
    public let target: NativeFileReviewTarget
    public let source: String
    public let sha256: String

    public init?(target: NativeFileReviewTarget, data: Data, filename: String, contentType: String) {
        let mime = contentType.lowercased().split(separator: ";").first.map(String.init)
        guard ["text/plain", "text/markdown"].contains(mime ?? ""),
              ["md", "txt"].contains(URL(fileURLWithPath: filename).pathExtension.lowercased()),
              !data.isEmpty, data.count <= Self.maximumBytes, let source = String(data: data, encoding: .utf8),
              Data(source.utf8) == data, Self.isPlainText(source) else { return nil }
        self.target = target; self.source = source
        self.sha256 = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func isPlainText(_ text: String) -> Bool {
        !text.unicodeScalars.contains { scalar in
            let value = scalar.value
            return value <= 8 || value == 11 || value == 12 || (14...31).contains(value) ||
                (127...159).contains(value) || value == 0xfeff
        }
    }

    public func stage(start: Int, end: Int, note: String, nonce: String = String(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(16))) -> NativeFileReviewSend? {
        let units = Array(source.utf16)
        func boundary(_ at: Int) -> Bool {
            !(at > 0 && at < units.count && (0xd800...0xdbff).contains(units[at - 1]) && (0xdc00...0xdfff).contains(units[at]))
        }
        guard start >= 0, end > start, end <= units.count, end - start <= 1000, boundary(start), boundary(end),
              !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, note.utf16.count <= 1000,
              Self.isPlainText(note), nonce.count == 16, nonce.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
        func string(_ a: Int, _ b: Int) -> String { String(decoding: units[a..<b], as: UTF16.self) }
        func line(_ at: Int) -> Int { 1 + units.prefix(at).filter { $0 == 10 }.count }
        let quote = string(start, end)
        guard !quote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        var left = max(0, start - 32), right = min(units.count, end + 32)
        if !boundary(left) { left += 1 }; if !boundary(right) { right -= 1 }
        let before = string(left, start), after = string(end, right)
        let startLine = line(start), endLine = line(end - 1)
        let fields = [target.botId, target.threadId, target.messageId, sha256, target.path, quote, before, after,
                      String(startLine), String(endLine), String(start), String(end), note]
        var payload = Data()
        for field in fields {
            let bytes = Data(field.utf8)
            payload.append(contentsOf: "\(bytes.count):".utf8); payload.append(bytes)
        }
        let digest = Data(SHA256.hash(data: payload)).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        return NativeFileReviewSend(target: target, sha256: sha256, quote: quote, before: before, after: after,
                                    startLine: startLine, endLine: endLine, start: start, end: end, note: note,
                                    sendId: "nfc1_\(nonce)_\(digest)")
    }
}

public struct NativeFileReviewSend: Hashable, Sendable {
    public let target: NativeFileReviewTarget
    public let sha256: String
    public let quote: String
    public let before: String
    public let after: String
    public let startLine: Int
    public let endLine: Int
    public let start: Int
    public let end: Int
    public let note: String
    public let sendId: String

    public var payloadDigest: String { String(sendId.suffix(43)) }
    public func reusingSendID(_ id: String) -> Self? {
        guard id.hasPrefix("nfc1_"), id.count == sendId.count, id.hasSuffix("_" + payloadDigest) else { return nil }
        return Self(target: target, sha256: sha256, quote: quote, before: before, after: after, startLine: startLine,
                    endLine: endLine, start: start, end: end, note: note, sendId: id)
    }

    var body: [String: Any] {
        let anchor: [String: Any] = ["kind": "lines", "startLine": startLine, "endLine": endLine, "start": start, "end": end]
        let pointed: [String: Any] = ["kind": "file", "threadId": target.threadId, "path": target.path,
                                      "quote": quote, "before": before, "after": after, "note": note, "anchor": anchor]
        return ["text": "", "threadId": target.threadId, "sendId": sendId, "pointed": [pointed],
                "nativeFileComment": ["sourceMessageId": target.messageId, "sha256": sha256]]
    }
}

struct NativeFileReviewAck: Decodable {
    let ok: Bool
    let threadId: String
    let queued: Bool?
    let queueId: String?
    let transferred: Bool?
    let handled: Bool?
    let steered: Bool?
    let message: Message?

    func receipt(for send: NativeFileReviewSend) -> SendReceipt? {
        guard ok, threadId == send.target.threadId, transferred != true, handled != true else { return nil }
        if queued == true {
            guard message == nil, let queueId, !queueId.isEmpty, queueId.utf8.allSatisfy({
                (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
            }) else { return nil }
            return .queued(queueId: queueId, threadId: threadId)
        }
        guard let message, message.role == .user, message.kind == .text, message.sendId == send.sendId, message.text == "",
              let pointed = message.pointed, pointed.count == 1, pointed[0].appId == "", !pointed[0].label.isEmpty else { return nil }
        return .sent(threadId: threadId, steered: steered == true)
    }
}
