import XCTest

extension XCUIApplication {
    @MainActor
    func rosterTab(_ label: String) -> XCUIElement {
        if UIDevice.current.userInterfaceIdiom == .pad {
            return buttons.matching(identifier: label == "Connect" ? "utility-hub-tab" : label).firstMatch
        }
        return tabBars.buttons[label]
    }
}
