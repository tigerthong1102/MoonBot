import XCTest

@MainActor
extension XCUIApplication {
    // A predicate waiter can interrupt an in-flight snapshot and invalidate the frame or hit point.
    private func waitForReadiness(within timeout: Duration, _ ready: () -> Bool) async throws -> Bool {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: timeout)
        while clock.now < deadline {
            try Task.checkCancellation()
            let satisfied = ready()
            try Task.checkCancellation()
            if satisfied { return clock.now <= deadline }
            try await clock.sleep(until: min(deadline, clock.now.advanced(by: .milliseconds(200))))
        }
        return false
    }

    func waitForHitTarget(_ element: XCUIElement, within timeout: Duration = .seconds(5)) async throws -> Bool {
        try await waitForReadiness(within: timeout) { element.exists && element.isHittable }
    }

    // UIKit may publish an element while its activation point is still moving.
    func hasStableVisibleFrame(_ target: XCUIElement, requireHitTarget: Bool = false) async throws -> Bool {
        var previous: CGRect?
        return try await waitForReadiness(within: .seconds(5)) {
            guard state == .runningForeground, target.exists else {
                previous = nil
                return false
            }
            let current = target.frame
            guard !current.isEmpty, frame.contains(current) else {
                previous = nil
                return false
            }
            defer { previous = current }
            return previous == current && (!requireHitTarget || target.isHittable)
        }
    }
}
