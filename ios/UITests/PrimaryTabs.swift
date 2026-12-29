import UIKit
import XCTest

@MainActor
extension XCUIApplication {
    var primaryTabs: XCUIElement {
        let bar = tabBars.firstMatch
        guard UIDevice.current.userInterfaceIdiom == .pad, !bar.exists else { return bar }
        guard buttons.matching(identifier: "home-tab").firstMatch.waitForExistence(timeout: 8) else { return bar }
        return otherElements.containing(.button, identifier: "home-tab")
            .containing(.button, identifier: "utility-hub-tab")
            .allElementsBoundByIndex.last ?? bar
    }

    func primaryTab(_ name: String) -> XCUIElement {
        let identifier = UIDevice.current.userInterfaceIdiom == .pad && name == "Connect" ? "utility-hub-tab" : name
        return primaryTabs.buttons.matching(identifier: identifier).firstMatch
    }

    var rosterLeading: CGFloat {
        frame.minX + max(0, (frame.width - 680) / 2)
    }

    var contentBottom: CGFloat {
        let tabs = primaryTabs
        return tabs.frame.midY < frame.midY ? frame.maxY : tabs.frame.minY
    }
}
