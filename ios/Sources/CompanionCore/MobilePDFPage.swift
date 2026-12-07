import CoreGraphics
import Foundation

@globalActor public actor MobilePDFProcessing {
    public static let shared = MobilePDFProcessing()
}

@MobilePDFProcessing public final class MobilePDFPage {
    public enum Problem: Error { case invalid, limit, unsupportedPage }
    public struct Preview: Sendable {
        public let text: String
        public let image: CGImage
    }

    private let bytes: Data
    public nonisolated let pageCount: Int
    private static let maximumBytes = 4 * 1024 * 1024

    private init(bytes: Data, count: Int) { self.bytes = bytes; self.pageCount = count }

    public static func open(_ url: URL) async throws -> MobilePDFPage {
        guard url.isFileURL, url.pathExtension.lowercased() == "pdf" else { throw Problem.invalid }
        let data: Data
        do { data = try await MobileTextDraft.readData(url, maximumBytes: maximumBytes) }
        catch MobileTextDraft.Problem.tooLarge { throw Problem.limit }
        try Task.checkCancellation()
        guard data.starts(with: Data("%PDF-".utf8)) else { throw Problem.invalid }
        let result = try await PDFSandboxRunner.execute(data: data, page: nil)
        try Task.checkCancellation()
        return MobilePDFPage(bytes: data, count: result.count)
    }

    public func preview(index: Int) async throws -> Preview {
        try Task.checkCancellation()
        guard (0..<pageCount).contains(index) else { throw Problem.invalid }
        let result = try await PDFSandboxRunner.execute(data: bytes, page: index)
        try Task.checkCancellation()
        guard result.count == pageCount, let text = result.text, let image = result.image else { throw Problem.invalid }
        return Preview(text: text, image: image)
    }
}
