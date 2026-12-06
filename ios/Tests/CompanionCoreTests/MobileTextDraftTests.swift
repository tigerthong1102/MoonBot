import XCTest
import CompanionCore

final class MobileTextDraftTests: XCTestCase {
    func testReadsUTF8AndAppendsOnlyWhenRequested() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".MD")
        defer { try? FileManager.default.removeItem(at: url) }
        try Data("\u{feff}Xin chào\r\n".utf8).write(to: url)
        let text = try await MobileTextDraft.read(url)
        XCTAssertEqual(text, "Xin chào\r\n")
        XCTAssertEqual(try MobileTextDraft.appending(text, to: "Cũ"), "Cũ\nXin chào\r\n")
        XCTAssertEqual(try MobileTextDraft.appending(text, to: "Cũ\n"), "Cũ\nXin chào\r\n")
    }

    func testPreservesCsvAsLiteralDraftText() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".CSV")
        defer { try? FileManager.default.removeItem(at: url) }
        let csv = "Mã;Tiền;Ghi chú\r\n0012;-12,50;\"dòng 1\r\ndòng 2\"\r\n0013;=1+2;\"a,b\""
        try Data(("\u{feff}" + csv).utf8).write(to: url)
        let preview = try await MobileTextDraft.read(url)
        XCTAssertEqual(preview, csv)
        XCTAssertEqual(try MobileTextDraft.appending(preview, to: "Sổ"), "Sổ\n" + csv)
    }

    func testCancelsReadWhileWriterHoldsFile() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".txt")
        defer { try? FileManager.default.removeItem(at: url) }
        try Data("preview".utf8).write(to: url)
        let locked = expectation(description: "Writer acquired file")
        let released = expectation(description: "Writer released file")
        let release = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            NSFileCoordinator().coordinate(writingItemAt: url, options: [], error: nil) { _ in
                locked.fulfill()
                if release.wait(timeout: .now() + 10) == .timedOut { XCTFail("Read failed to cancel") }
            }
            released.fulfill()
        }
        await fulfillment(of: [locked], timeout: 5)
        let task = Task { try await MobileTextDraft.read(url) }
        try await Task.sleep(nanoseconds: 100_000_000)
        task.cancel()
        do { _ = try await task.value; XCTFail("Returned a preview after cancellation") }
        catch is CancellationError {}
        release.signal()
        await fulfillment(of: [released], timeout: 5)
    }

    func testMultibyteBoundary() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".txt")
        defer { try? FileManager.default.removeItem(at: url) }
        let exact = String(repeating: "á", count: 4096)
        try Data(exact.utf8).write(to: url)
        let loaded = try await MobileTextDraft.read(url)
        XCTAssertEqual(try MobileTextDraft.appending(loaded, to: ""), exact)
        XCTAssertThrowsError(try MobileTextDraft.appending(loaded, to: "a"))
        try Data((exact + "a").utf8).write(to: url)
        do { _ = try await MobileTextDraft.read(url); XCTFail("Accepted oversized file") }
        catch MobileTextDraft.Problem.tooLarge {}
    }

    func testRejectsBinaryWhitespaceAndOtherExtensions() async throws {
        for (suffix, bytes) in [("txt", [0xff]), ("md", [0, 65]), ("txt", [9, 32]), ("pdf", [65])] {
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "." + suffix)
            defer { try? FileManager.default.removeItem(at: url) }
            try Data(bytes.map(UInt8.init)).write(to: url)
            do { _ = try await MobileTextDraft.read(url); XCTFail("Accepted invalid file") }
            catch MobileTextDraft.Problem.invalidFile {}
        }
    }
}
