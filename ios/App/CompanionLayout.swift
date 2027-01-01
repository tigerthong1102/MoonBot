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

/// Three steps per golden ratio interval, rounded to the nearest native
/// Dynamic Type roles. At the default text size these are 13, 15 and 17 pt.
/// Reading preferences and accessibility sizes continue to scale the text.
enum CompanionType {
    static let documentTitle = Font.title3.weight(.semibold)
    static let title = Font.headline
    static let content = Font.subheadline
    static let detail = Font.footnote
    static let detailColor = Color.primary.opacity(0.72)
}

/// Fibonacci steps approximate the golden ratio. Keep Dynamic Type and
/// minimum tap areas independent of the visible size of a control.
enum CompanionSpacing {
    static let tight: CGFloat = 5
    static let small: CGFloat = 8
    static let row: CGFloat = 13
    static let section: CGFloat = 21
    static let compactControl: CGFloat = 34
    // Give compact controls a margin above 44 pt even at fractional screen coordinates.
    static let tapTarget: CGFloat = 48
    static let primaryControl: CGFloat = 55
}
