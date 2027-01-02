@testable import CompanionCore
import XCTest

final class PDFHostStartupTests: XCTestCase {
    func testHostWatchReplacesAnInertPageAt45SecondsAndRespectsNavigationProgress() {
        let start = ContinuousClock.now
        var stalled = PDFHostStartup.loadingHost(at: start)
        XCTAssertFalse(stalled.claimRecovery(at: start.advanced(by: .seconds(44))))
        XCTAssertTrue(stalled.claimRecovery(at: start.advanced(by: .seconds(45))))
        stalled.committed(at: start.advanced(by: .seconds(49)))
        XCTAssertNil(stalled.recoveryAt)
        XCTAssertFalse(stalled.claimRecovery(at: start.advanced(by: .seconds(110))))
        XCTAssertEqual(stalled.deadline, start.advanced(by: .seconds(120)))

        var progressing = PDFHostStartup.loadingHost(at: start)
        progressing.committed(at: start.advanced(by: .seconds(12)))
        XCTAssertFalse(progressing.claimRecovery(at: start.advanced(by: .seconds(45))))
        XCTAssertTrue(progressing.claimRecovery(at: start.advanced(by: .seconds(72))))
        XCTAssertEqual(progressing.deadline, stalled.deadline)
    }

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
