import CoreGraphics
import Foundation
import PDFKit

// System PDF parsing and drawing are synchronous. Serialize across selections so a
// cancelled native call cannot overlap the next import while it finishes.
@globalActor public actor MobilePDFProcessing {
    public static let shared = MobilePDFProcessing()
}

@MobilePDFProcessing public final class MobilePDFPage {
    public enum Problem: Error { case invalid, limit, unsupportedPage }
    public struct Preview: Sendable {
        public let text: String
        public let image: CGImage
    }

    private let document: PDFDocument
    public nonisolated let pageCount: Int
    private static let maximumBytes = 4 * 1024 * 1024

    public static func open(_ url: URL) async throws -> MobilePDFPage {
        guard url.isFileURL, url.pathExtension.lowercased() == "pdf" else { throw Problem.invalid }
        let data: Data
        do { data = try await MobileTextDraft.readData(url, maximumBytes: maximumBytes) }
        catch MobileTextDraft.Problem.tooLarge { throw Problem.limit }
        try Task.checkCancellation()
        return try MobilePDFPage(data)
    }

    private init(_ data: Data) throws {
        guard data.starts(with: Data("%PDF-".utf8)), let document = PDFDocument(data: data),
              !document.isEncrypted, document.allowsCopying, document.pageCount > 0 else { throw Problem.invalid }
        guard document.pageCount <= 50 else { throw Problem.limit }
        self.document = document
        self.pageCount = document.pageCount
    }

    public func preview(index: Int) throws -> Preview {
        try Task.checkCancellation()
        guard (0..<pageCount).contains(index), let page = document.page(at: index), let ref = page.pageRef else { throw Problem.invalid }
        let bounds = ref.getBoxRect(.cropBox)
        guard !bounds.isNull, bounds.width.isFinite, bounds.height.isFinite,
              (1...4096).contains(bounds.width), (1...4096).contains(bounds.height) else { throw Problem.limit }
        guard page.annotations.isEmpty, Self.hasSimpleContent(ref) else { throw Problem.unsupportedPage }
        try Task.checkCancellation()
        guard page.numberOfCharacters <= MobileTextDraft.maximumBytes else { throw Problem.limit }
        guard let text = page.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !text.contains("\u{fffd}"), text.unicodeScalars.allSatisfy({
                  !CharacterSet.controlCharacters.contains($0) || [9, 10, 13].contains($0.value)
              }) else { throw Problem.unsupportedPage }
        guard text.utf8.count <= MobileTextDraft.maximumBytes else { throw Problem.limit }
        try Task.checkCancellation()
        let rotated = abs(ref.rotationAngle % 180) == 90
        let width = rotated ? bounds.height : bounds.width
        let height = rotated ? bounds.width : bounds.height
        let scale = min(2, 1024 / max(width, height))
        let w = max(1, Int(width * scale)), h = max(1, Int(height * scale))
        guard let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { throw Problem.invalid }
        let rect = CGRect(x: 0, y: 0, width: w, height: h)
        context.setFillColor(gray: 1, alpha: 1)
        context.fill(rect)
        context.concatenate(ref.getDrawingTransform(.cropBox, rect: rect, rotate: 0, preserveAspectRatio: true))
        context.drawPDFPage(ref)
        try Task.checkCancellation()
        guard let image = context.makeImage() else { throw Problem.invalid }
        return Preview(text: text, image: image)
    }

    // Treat image/form XObjects, inline images, painted paths, shadings and altered
    // rendering state as unsupported. They can carry information absent from page.string.
    private static func hasSimpleContent(_ page: CGPDFPage) -> Bool {
        guard let table = CGPDFOperatorTableCreate() else { return false }
        defer { CGPDFOperatorTableRelease(table) }
        for op in ["Do", "BI", "ID", "EI", "sh", "S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "gs", "Tr", "W", "W*"] {
            CGPDFOperatorTableSetCallback(table, op) { _, state in
                state?.assumingMemoryBound(to: Bool.self).pointee = false
            }
        }
        let stream = CGPDFContentStreamCreateWithPage(page)
        defer { CGPDFContentStreamRelease(stream) }
        guard let streams = CGPDFContentStreamGetStreams(stream), (1...32).contains(CFArrayGetCount(streams)) else { return false }
        CGPDFOperatorTableSetCallback(table, "Tf") { scanner, state in
            var size: CGPDFReal = 0
            var fontName: UnsafePointer<CChar>?
            var font: CGPDFDictionaryRef?
            var subtype: UnsafePointer<CChar>?
            guard CGPDFScannerPopNumber(scanner, &size), size.isFinite,
                  CGPDFScannerPopName(scanner, &fontName), let fontName,
                  let object = CGPDFContentStreamGetResource(CGPDFScannerGetContentStream(scanner), "Font", fontName),
                  CGPDFObjectGetValue(object, .dictionary, &font), let font,
                  CGPDFDictionaryGetName(font, "Subtype", &subtype), let subtype,
                  ["Type0", "Type1", "TrueType", "MMType1"].contains(String(cString: subtype)) else {
                state?.assumingMemoryBound(to: Bool.self).pointee = false
                return
            }
        }
        var supported = true
        return withUnsafeMutablePointer(to: &supported) { pointer in
            let scanner = CGPDFScannerCreate(stream, table, pointer)
            defer { CGPDFScannerRelease(scanner) }
            return CGPDFScannerScan(scanner) && pointer.pointee
        }
    }
}
