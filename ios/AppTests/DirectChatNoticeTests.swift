import SwiftUI
import XCTest
@testable import StartupBot

final class DirectChatNoticeTests: XCTestCase {
    @MainActor
    func testShortWarningsFitContentAndLongWarningsLeaveRoomForEditing() {
        func measure(_ text: String, _ size: DynamicTypeSize, height: CGFloat) -> CGSize {
            let notice = DirectChatNotice(text: Text(verbatim: text))
                .environment(\.dynamicTypeSize, size)
            return UIHostingController(rootView: notice).sizeThatFits(in: CGSize(width: 320, height: height))
        }
        let short = measure("Cancelled", .large, height: 460)
        XCTAssertGreaterThan(short.height, 20)
        XCTAssertLessThan(short.height, 64)
        let warning = "Không nhận được phản hồi. Hãy kiểm tra kết nối và tài khoản nhà cung cấp trước khi thử lại."
        for height: CGFloat in [210, 460] {
            let large = measure(warning, .accessibility5, height: height)
            XCTAssertEqual(large.width, 320, accuracy: 1)
            XCTAssertGreaterThan(large.height, short.height)
            XCTAssertLessThanOrEqual(large.height, 128)
        }
    }
}
