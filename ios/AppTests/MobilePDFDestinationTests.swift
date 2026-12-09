import XCTest
import CompanionCore
@testable import StartupBot

final class MobilePDFDestinationTests: XCTestCase {
    @MainActor func testPreparedPageCanOnlyBeAddedToItsOriginalPresentationAndAccount() {
        let revision = UUID()
        let target = ChatView.TextImportTarget(connectionID: "alice", revision: revision, threadID: "thread")
        XCTAssertTrue(target.matches(presentation: target.id, connection: "alice", revision: revision, thread: "thread"))
        XCTAssertFalse(target.matches(presentation: target.id, connection: "bob", revision: revision, thread: "thread"))
        XCTAssertFalse(target.matches(presentation: target.id, connection: "alice", revision: UUID(), thread: "thread"))
        XCTAssertFalse(target.matches(presentation: target.id, connection: "alice", revision: revision, thread: "other"))
        XCTAssertFalse(target.matches(presentation: nil, connection: "alice", revision: revision, thread: "thread"))
        XCTAssertFalse(target.matches(presentation: UUID(), connection: "alice", revision: revision, thread: "thread"))
    }

    func testIsolatedPDFImportRunsInsideTheIOSApp() async throws {
        let content = "BT /F1 14 Tf 15 80 Td (Invoice 0012: -12.50) Tj ET"
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Count 1 /Kids [4 0 R] >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 220 100] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
            "<< /Length \(content.utf8.count) >>\nstream\n\(content)\nendstream",
        ]
        var bytes = Data("%PDF-1.4\n".utf8), offsets = [0]
        for (index, object) in objects.enumerated() {
            offsets.append(bytes.count)
            bytes.append(contentsOf: "\(index + 1) 0 obj\n\(object)\nendobj\n".utf8)
        }
        let xref = bytes.count
        bytes.append(contentsOf: "xref\n0 \(offsets.count)\n0000000000 65535 f \n".utf8)
        for offset in offsets.dropFirst() { bytes.append(contentsOf: String(format: "%010d 00000 n \n", offset).utf8) }
        bytes.append(contentsOf: "trailer\n<< /Size \(offsets.count) /Root 1 0 R >>\nstartxref\n\(xref)\n%%EOF\n".utf8)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".pdf")
        defer { try? FileManager.default.removeItem(at: url) }
        try bytes.write(to: url)
        let document = try await MobilePDFPage.open(url)
        XCTAssertEqual(document.pageCount, 1)
        let preview = try await document.preview(index: 0)
        XCTAssertEqual(preview.text, "Invoice 0012: -12.50")
        XCTAssertGreaterThan(preview.image.width, 0)
        XCTAssertLessThanOrEqual(preview.image.width, 3072)
    }
}
