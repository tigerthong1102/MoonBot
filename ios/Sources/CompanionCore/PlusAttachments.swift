import Foundation

/// These bytes belong to one explicit send. History and preparation are always text only.
public enum PlusAttachments {
    public static let maximumItems = 10
    public static let maximumImageBytes = 637_482
    public static let maximumPixels = 1600
    public static let maximumDocumentBytes = 10_000

    // Reserve space for the system message, provider routing options and framing.
    private static let maximumContentUnits = 15_000 - 1_536

    private static func imageUnits(_ data: Data) throws -> Int {
        let invalid = URLError(.badURL)
        func byte(_ offset: Int) -> Int { Int(data[data.startIndex + offset]) }
        func word(_ offset: Int) -> Int { byte(offset) * 256 + byte(offset + 1) }
        var position = 2
        var edge = 0
        while position + 4 <= data.count {
            guard byte(position) == 0xff else { throw invalid }
            let marker = byte(position + 1)
            let size = word(position + 2)
            guard size >= 2, position + size + 2 <= data.count else { throw invalid }
            switch marker {
            case 0xc0...0xc2:
                guard edge == 0, size >= 11 else { throw invalid }
                let height = word(position + 5)
                let width = word(position + 7)
                edge = max(height, width)
                guard min(height, width) > 0, edge <= maximumPixels else { throw invalid }
            case 0xda:
                guard edge > 0 else { throw invalid }
                return edge <= 512 ? 1_200 : 4_096
            case 0xc4, 0xdb, 0xdd, 0xfe, 0xe0...0xef:
                break
            default:
                throw invalid
            }
            position += size + 2
        }
        throw invalid
    }

    private static func documents(_ files: [PendingMessageAttachment], plan: MobilePlusPlan, request: String) throws -> [String] {
        var documents: [String] = []
        var photos = 0
        var units = 0
        for file in files {
            switch file.kind {
            case .file:
                guard file.data.count <= maximumDocumentBytes else { throw URLError(.dataLengthExceedsMaximum) }
                guard plan.attachments, documents.count < maximumItems, !file.name.isEmpty,
                      file.name.rangeOfCharacter(from: CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\"))) == nil,
                      ["text/plain", "text/markdown", "text/csv"].contains(file.mime),
                      let text = String(data: file.data, encoding: .utf8), !text.contains("\0"),
                      !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw URLError(.badURL) }
                documents.append(file.name + "\n" + text)
            case .image:
                guard plan.images, photos < maximumItems, file.mime == "image/jpeg",
                      file.data.count <= maximumImageBytes, file.data.starts(with: [0xff, 0xd8, 0xff]),
                      file.data.suffix(2).elementsEqual([0xff, 0xd9]) else { throw URLError(.badURL) }
                units += try imageUnits(file.data)
                photos += 1
            }
        }
        let bytes = try JSONSerialization.data(withJSONObject: documents, options: [.withoutEscapingSlashes]).count
        guard bytes <= maximumDocumentBytes else { throw URLError(.dataLengthExceedsMaximum) }
        var content = request
        if !documents.isEmpty {
            let prompt: [String: Any] = ["request": request, "files": documents]
            let data = try JSONSerialization.data(withJSONObject: prompt, options: [.withoutEscapingSlashes])
            content = String(decoding: data, as: UTF8.self)
        }
        let serialized = try JSONSerialization.data(withJSONObject: content, options: [.fragmentsAllowed, .withoutEscapingSlashes])
        guard serialized.count + units <= maximumContentUnits else { throw URLError(.dataLengthExceedsMaximum) }
        return documents
    }

    public enum Status: Equatable { case ready, tooLarge, invalid }

    public static func status(_ files: [PendingMessageAttachment], plan: MobilePlusPlan, request: String = "") -> Status {
        if files.isEmpty { return .ready }
        do {
            _ = try documents(files, plan: plan, request: request)
            return .ready
        } catch let error as URLError where error.code == .dataLengthExceedsMaximum {
            return .tooLarge
        } catch {
            return .invalid
        }
    }

    public static func accepts(_ files: [PendingMessageAttachment], plan: MobilePlusPlan, request: String = "") -> Bool {
        status(files, plan: plan, request: request) == .ready
    }

    static func encode(_ files: [PendingMessageAttachment], plan: MobilePlusPlan, request: String) throws -> [String: [String]] {
        let documents = try documents(files, plan: plan, request: request)
        let images = files.filter { $0.kind == .image }.map { "data:image/jpeg;base64," + $0.data.base64EncodedString() }
        return ["documents": documents, "images": images]
    }
}
