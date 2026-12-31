import XCTest

@MainActor
extension XCUIApplication {
    // UIKit may publish an element while its activation point is still moving.
    func hasStableVisibleFrame(_ target: XCUIElement) -> Bool {
        let deadline = ProcessInfo.processInfo.systemUptime + 5
        func visibleFrame() -> CGRect {
            guard state == .runningForeground, target.exists else { return .null }
            let current = target.frame
            return !current.isEmpty && frame.contains(current) ? current : .null
        }
        var previous = visibleFrame()
        let remaining = deadline - ProcessInfo.processInfo.systemUptime
        guard remaining > 0 else { return false }
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let current = visibleFrame()
            defer { previous = current }
            return !current.isNull && previous == current
        }, object: nil)
        return XCTWaiter.wait(for: [ready], timeout: remaining) == .completed
    }
}
