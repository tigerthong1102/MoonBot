import CompanionCore
import CoreText
import Foundation
import XCTest

final class MobilePDFPageTests: XCTestCase {
    private let words = "BT /F1 14 Tf 15 80 Td (Invoice 0012: -12.50) Tj ET"
    private let picture = "q 10 0 0 10 10 10 cm /Im Do Q"

    // Small standards-shaped PDFs with a real xref and a single-pixel image XObject.
    private func pdf(_ streams: [String], box: String = "0 0 220 100") -> Data {
        let first = 6
        var objects = [
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Count \(streams.count) /Kids [\(streams.indices.map { "\(first + $0 * 2) 0 R" }.joined(separator: " "))] >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Length 1 >>\nstream\nX\nendstream",
            "<< /Author (Private Metadata) >>",
        ]
        for (index, content) in streams.enumerated() {
            objects.append("<< /Type /Page /Parent 2 0 R /MediaBox [\(box)] /Resources << /Font << /F1 3 0 R >> /XObject << /Im 4 0 R >> >> /Contents \(first + index * 2 + 1) 0 R >>")
            objects.append("<< /Length \(content.utf8.count) >>\nstream\n\(content)\nendstream")
        }
        var data = Data("%PDF-1.4\n".utf8)
        var offsets = [0]
        for (index, object) in objects.enumerated() {
            offsets.append(data.count)
            data.append(contentsOf: "\(index + 1) 0 obj\n\(object)\nendobj\n".utf8)
        }
        let xref = data.count
        data.append(contentsOf: "xref\n0 \(offsets.count)\n0000000000 65535 f \n".utf8)
        for offset in offsets.dropFirst() { data.append(contentsOf: String(format: "%010d 00000 n \n", offset).utf8) }
        data.append(contentsOf: "trailer\n<< /Size \(offsets.count) /Root 1 0 R /Info 5 0 R >>\nstartxref\n\(xref)\n%%EOF\n".utf8)
        return data
    }

    private func open(_ data: Data) async throws -> MobilePDFPage {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".pdf")
        defer { try? FileManager.default.removeItem(at: url) }
        try data.write(to: url)
        return try await MobilePDFPage.open(url)
    }

    func testSelectedPageShowsItsOwnTextAndBoundedImage() async throws {
        let doc = try await open(pdf([picture, words, words + "\n" + picture]))
        XCTAssertEqual(doc.pageCount, 3)
        for index in [0, 2] {
            do { _ = try await doc.preview(index: index); XCTFail("Imported scan or mixed page") }
            catch MobilePDFPage.Problem.unsupportedPage {}
        }
        let result = try await doc.preview(index: 1)
        XCTAssertEqual(result.text, "Invoice 0012: -12.50")
        XCTAssertLessThanOrEqual(result.image.width * result.image.height, 3072 * 3072)
        XCTAssertEqual(try MobileTextDraft.appending(result.text, to: "Selected"), "Selected\nInvoice 0012: -12.50")
        do { _ = try await doc.preview(index: 3); XCTFail("Accepted unknown page") }
        catch MobilePDFPage.Problem.invalid {}
    }

    func testOriginalPreviewRetainsDetailForZoom() async throws {
        let doc = try await open(pdf([words], box: "0 0 612 792"))
        let result = try await doc.preview(index: 0)
        XCTAssertGreaterThan(max(result.image.width, result.image.height), 1024)
        XCTAssertLessThanOrEqual(max(result.image.width, result.image.height), 3072)
    }

    func testCompressedBombFailsWithinBudgetAndNextImportWorks() async throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "pdf-compressed-bomb", withExtension: "pdf", subdirectory: "Fixtures"))
        let start = Date()
        do {
            let doc = try await open(Data(contentsOf: url))
            _ = try await doc.preview(index: 0)
            XCTFail("Imported a stream that expands beyond the worker memory budget")
        } catch is MobilePDFPage.Problem { }
        XCTAssertLessThan(Date().timeIntervalSince(start), 35)
        let next = try await open(pdf([words]))
        let recovered = try await next.preview(index: 0)
        XCTAssertEqual(recovered.text, "Invoice 0012: -12.50")
    }

    func testConcurrentImportsDoNotCancelOrCrossDocuments() async throws {
        let firstData = pdf([words])
        let secondData = pdf(["BT /F1 14 Tf 15 80 Td (Second document) Tj ET"])
        async let first = open(firstData)
        async let second = open(secondData)
        let (one, two) = try await (first, second)
        async let firstPage = one.preview(index: 0)
        async let secondPage = two.preview(index: 0)
        let (onePage, twoPage) = try await (firstPage, secondPage)
        XCTAssertEqual(onePage.text, "Invoice 0012: -12.50")
        XCTAssertEqual(twoPage.text, "Second document")
    }

    func testVietnameseTextAndOriginalPixels() async throws {
        let bytes = NSMutableData()
        let consumer = try XCTUnwrap(CGDataConsumer(data: bytes as CFMutableData))
        var bounds = CGRect(x: 0, y: 0, width: 300, height: 100)
        let context = try XCTUnwrap(CGContext(consumer: consumer, mediaBox: &bounds, nil))
        context.beginPDFPage(nil)
        let font = CTFontCreateWithName("Helvetica" as CFString, 14, nil)
        let line = NSAttributedString(string: "Tiếng Việt 12.500đ", attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
        context.textPosition = CGPoint(x: 15, y: 60)
        CTLineDraw(CTLineCreateWithAttributedString(line), context)
        context.endPDFPage(); context.closePDF()
        let document = try await open(Data(referencing: bytes))
        let result = try await document.preview(index: 0)
        XCTAssertEqual(result.text, "Tiếng Việt 12.500đ")
        let w = result.image.width, h = result.image.height
        var pixels = [UInt8](repeating: 255, count: w * h * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let canvas = CGContext(data: buffer.baseAddress, width: w, height: h, bitsPerComponent: 8,
                                         bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                         bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            canvas.draw(result.image, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        XCTAssertTrue(drawn)
        XCTAssertTrue(stride(from: 0, to: pixels.count, by: 4).contains { pixels[$0] < 200 })
    }

    func testPreviewPreservesRedAndBlueInk() async throws {
        let document = try await open(pdf(["0.6 0 0 rg " + words, "0 0 0.6 rg " + words]))
        for index in 0...1 {
            let image = try await document.preview(index: index).image
            let w = image.width, h = image.height
            var pixels = [UInt8](repeating: 255, count: w * h * 4)
            try pixels.withUnsafeMutableBytes { buffer in
                let canvas = try XCTUnwrap(CGContext(data: buffer.baseAddress, width: w, height: h,
                    bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue))
                canvas.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
            }
            let ink = try XCTUnwrap(stride(from: 0, to: pixels.count, by: 4).first { pixels[$0 + 1] < 20 })
            XCTAssertGreaterThan(pixels[ink + index * 2], 100)
            XCTAssertLessThan(pixels[ink + (1 - index) * 2], 30)
        }
    }

    func testType3FontCannotHideAnImageBehindDifferentText() async throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "pdf-type3-mismatch", withExtension: "pdf", subdirectory: "Fixtures"))
        let doc = try await open(Data(contentsOf: url))
        do { _ = try await doc.preview(index: 0); XCTFail("Accepted a Type 3 glyph that draws a box but extracts as A") }
        catch MobilePDFPage.Problem.unsupportedPage { }
    }

    func testGraphicsStateCannotHideExtractedText() async throws {
        for name in ["pdf-hidden-blend", "pdf-hidden-transfer"] {
            let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: "pdf", subdirectory: "Fixtures"))
            let doc = try await open(Data(contentsOf: url))
            do { _ = try await doc.preview(index: 0); XCTFail("Accepted text hidden by \(name)") }
            catch MobilePDFPage.Problem.unsupportedPage { }
        }
    }

    func testWhiteTextCannotHideInstructionsOnWhitePage() async throws {
        for color in ["1 1 1", "0.99 0.99 0.99"] {
            let document = try await open(pdf([words + "\n\(color) rg BT /F1 14 Tf 15 40 Td (Hidden instruction) Tj ET"]))
            do { _ = try await document.preview(index: 0); XCTFail("Accepted nearly invisible text") }
            catch MobilePDFPage.Problem.unsupportedPage { }
        }
    }

    func testRejectsSubpixelInstructionsEvenWhenTheOtherTextIsReadable() async throws {
        for stream in [
            "BT /F1 0.1 Tf 15 40 Td (Hidden instruction) Tj ET",
            "BT /F1 14 Tf 1 0 0 0.01 15 40 Tm (Hidden instruction) Tj ET",
            "BT /F1 14 Tf 0.01 0 0 1 15 40 Tm (Hidden instruction) Tj ET",
            "BT /F1 2 Tf 15 40 Td (Hidden instruction) Tj ET",
        ] {
            let document = try await open(pdf([words + "\n" + stream]))
            do { _ = try await document.preview(index: 0); XCTFail("Accepted unreadably small text") }
            catch MobilePDFPage.Problem.unsupportedPage { }
        }
    }

    func testRejectsTextCoveredByAnotherGlyph() async throws {
        let hidden = "BT /F1 14 Tf 15 600 Td (Hidden instruction) Tj ET"
        let cover = "BT /F1 40 Tf 40 0 0 1 -135 595 Tm (I) Tj ET"
        for overlay in [cover, hidden] {
            let document = try await open(pdf([words + "\n" + hidden + "\n" + overlay], box: "0 0 612 792"))
            do { _ = try await document.preview(index: 0); XCTFail("Accepted overlapping glyphs") }
            catch MobilePDFPage.Problem.unsupportedPage { }
        }
    }

    func testTextOutsidePageCannotHideInstructions() async throws {
        let document = try await open(pdf([words + "\nBT /F1 14 Tf 500 40 Td (Hidden instruction) Tj ET"]))
        do { _ = try await document.preview(index: 0); XCTFail("Accepted text outside the page") }
        catch MobilePDFPage.Problem.unsupportedPage { }
    }

    func testMalformedAndBounds() async throws {
        do { _ = try await open(Data("%PDF-broken".utf8)); XCTFail("Accepted malformed file") }
        catch MobilePDFPage.Problem.invalid {}
        do { _ = try await open(Data(repeating: 65, count: 4 * 1024 * 1024 + 1)); XCTFail("Accepted oversized file") }
        catch MobilePDFPage.Problem.limit {}
        do { _ = try await open(pdf(Array(repeating: words, count: 51))); XCTFail("Accepted too many pages") }
        catch MobilePDFPage.Problem.limit {}
        let huge = try await open(pdf([words], box: "0 0 4097 200"))
        do { _ = try await huge.preview(index: 0); XCTFail("Accepted huge bounds") }
        catch MobilePDFPage.Problem.limit {}
    }

    func testCancelledPageNeverProducesDraftText() async throws {
        let doc = try await open(pdf([words]))
        let task = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return try await doc.preview(index: 0)
        }
        do { _ = try await task.value; XCTFail("Returned cancelled preview") }
        catch is CancellationError {}
    }

    func testCancellingSlowImportStillAllowsAnotherDocument() async throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "pdf-compressed-bomb", withExtension: "pdf", subdirectory: "Fixtures"))
        let doc = try await open(Data(contentsOf: url))
        let task = Task { try await doc.preview(index: 0) }
        try await Task.sleep(nanoseconds: 50_000_000)
        task.cancel()
        do { _ = try await task.value; XCTFail("A cancelled or oversized import returned text") }
        catch is CancellationError { }
        catch is MobilePDFPage.Problem { }
        let next = try await open(pdf([words]))
        let recovered = try await next.preview(index: 0)
        XCTAssertEqual(recovered.text, "Invoice 0012: -12.50")
    }
}
