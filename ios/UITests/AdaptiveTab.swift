import XCTest

extension XCUIApplication {
    @MainActor
    func rosterTab(_ label: String) -> XCUIElement {
        // iPad exposes its floating tab buttons outside the iPhone tab bar.
        if UIDevice.current.userInterfaceIdiom == .pad {
            // A page heading can have the same label. Only a button can change tabs.
            return buttons.matching(identifier: label == "Connect" ? "utility-hub-tab" : label).firstMatch
        }
        return tabBars.buttons[label]
    }
}
