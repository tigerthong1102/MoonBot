@testable import CompanionCore
import XCTest

final class PDFHostStartupTests: XCTestCase {
    func testStalledNavigationGetsOneReplacementWithinTheOriginalDeadline() {
        let start = ContinuousClock.now
        var startup = PDFHostStartup(now: start)
        XCTAssertEqual(startup.recoveryAt, start.advanced(by: .seconds(60)))
        XCTAssertFalse(startup.claimRecovery(at: start.advanced(by: .seconds(59))))
        XCTAssertTrue(startup.claimRecovery(at: start.advanced(by: .seconds(60))))
        startup.committed(at: start.advanced(by: .seconds(61)))
        XCTAssertNil(startup.recoveryAt)
        XCTAssertFalse(startup.claimRecovery(at: start.advanced(by: .seconds(119))))
        XCTAssertEqual(startup.deadline, start.advanced(by: .seconds(120)))
    }

    func testNavigationProgressPostponesRecoveryButDoesNotExtendDeadline() {
        let start = ContinuousClock.now
        var startup = PDFHostStartup(now: start)
        startup.committed(at: start.advanced(by: .seconds(10)))
        XCTAssertFalse(startup.claimRecovery(at: start.advanced(by: .seconds(60))))
        XCTAssertTrue(startup.claimRecovery(at: start.advanced(by: .seconds(70))))
        XCTAssertEqual(startup.deadline, start.advanced(by: .seconds(120)))
    }

    func testLateCommitLeavesNoRoomForRecovery() {
        let start = ContinuousClock.now
        var startup = PDFHostStartup(now: start)
        startup.committed(at: start.advanced(by: .seconds(61)))
        XCTAssertNil(startup.recoveryAt)
        XCTAssertFalse(startup.claimRecovery(at: start.advanced(by: .seconds(119))))
    }

    func testLateWatchdogCannotExtendStartup() {
        let start = ContinuousClock.now
        var startup = PDFHostStartup(now: start)
        XCTAssertFalse(startup.claimRecovery(at: start.advanced(by: .seconds(120))))
        XCTAssertFalse(startup.claimRecovery(at: start.advanced(by: .seconds(121))))
    }
}
