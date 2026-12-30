import XCTest

@MainActor
extension XCUIApplication {
    // UIKit may publish an element while its activation point is still moving.
    // Observe layout before requesting a hit point. Never replay a tap or text entry.
    func hasStableVisibleFrame(_ target: XCUIElement) -> Bool {
        var previous = CGRect.null
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard self.state == .runningForeground, target.exists else {
                previous = .null
                return false
            }
            let current = target.frame
            guard !current.isEmpty, self.frame.contains(current) else {
                previous = .null
                return false
            }
            defer { previous = current }
            return previous == current
        }, object: nil)
        return XCTWaiter.wait(for: [ready], timeout: 5) == .completed
    }
}
