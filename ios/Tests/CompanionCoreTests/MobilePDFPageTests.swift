import CompanionCore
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
}
