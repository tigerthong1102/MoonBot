import SwiftUI
import XCTest
@testable import StartupBot

final class TransferOptionsTests: XCTestCase {
    @MainActor
    func testNarrowChooserGrowsForEveryLongListenerLabel() {
        let names = ["aaaaaaaa", "bbbbbbbb", "cccccccc"].map {
            "Accounting workstation in the shared meeting room · " + $0
        }
        func size(_ labels: [String], width: CGFloat) -> CGSize {
            let host = UIHostingController(rootView: TransferOptions(options: labels, tint: .blue) { _ in }
                .environment(\.dynamicTypeSize, .xLarge))
            return host.sizeThatFits(in: CGSize(width: width, height: 3000))
        }
        let narrow = size(names, width: 220)
        let rows = names.map { size([$0], width: 220) }
        XCTAssertEqual(narrow.width, 220, accuracy: 1)
        XCTAssertGreaterThan(narrow.height, size(names, width: 600).height)
        XCTAssertTrue(rows.allSatisfy { $0.height > 44 && abs($0.width - 220) < 1 })
        XCTAssertEqual(narrow.height, rows.reduce(CGFloat(16)) { $0 + $1.height }, accuracy: 2)
    }
}
