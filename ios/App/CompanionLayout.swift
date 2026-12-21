// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import UIKit

enum CompanionLayout {
    static let defaultWindowSize = CGSize(width: 1_366, height: 1_024)

    static let listInset: CGFloat = 21
    static let rowGap: CGFloat = 13
    static let bubbleInset = EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16)

    static let rosterWidth: CGFloat = 680
    static let chatWidth: CGFloat = 760
    static let headerWidth: CGFloat = 900

    static var supportsIslandPresentation: Bool {
        UIDevice.current.userInterfaceIdiom == .phone
    }
}
