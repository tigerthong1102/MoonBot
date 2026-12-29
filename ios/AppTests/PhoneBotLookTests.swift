import CompanionCore
import UIKit
import XCTest
@testable import StartupBot

final class PhoneBotLookTests: XCTestCase {
    @MainActor func testSeparateBotLooksSurviveReloadAndReset() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        func file(_ account: String, _ bot: String) -> BotLookFile {
            let connection = Connection(id: account, name: "Test", host: "127.0.0.1", port: 443)
            return BotLookFile(ChiefAvatarIdentity(connection: connection, botID: bot), revision: UUID(), root: root)
        }
        let target = file("alpha", "one")
        let image = UIGraphicsImageRenderer(size: CGSize(width: 600, height: 450)).image { c in
            UIColor.green.setFill()
            c.fill(CGRect(x: 0, y: 0, width: 600, height: 450))
        }
        let portrait = try PhoneBotLook.portrait(XCTUnwrap(image.pngData()))
        try target.save(PhoneBotLook(mascot: "animal-cat"))
        XCTAssertEqual(target.read()?.mascot, "animal-cat")
        try target.save(portrait)
        XCTAssertEqual(file("alpha", "one").read(), portrait)
        XCTAssertNil(file("alpha", "two").read())
        XCTAssertNil(file("beta", "one").read())
        let photo = try XCTUnwrap(UIImage(data: XCTUnwrap(target.read()?.photo)))
        XCTAssertLessThanOrEqual(max(photo.size.width, photo.size.height), 384)
        XCTAssertThrowsError(try PhoneBotLook.portrait(Data([0, 1])))
        XCTAssertThrowsError(try PhoneBotLook.portrait(Data(count: PhoneBotLook.limit + 1)))
        XCTAssertEqual(target.read(), portrait)
        try target.save(PhoneBotLook(mascot: "animal-dog"))
        try file("alpha", "two").save(PhoneBotLook(mascot: "animal-dog"))
        XCTAssertEqual(target.read()?.mascot, "animal-dog")
        XCTAssertEqual(file("alpha", "two").read()?.mascot, "animal-dog")
        XCTAssertNil(target.read()?.photo)
        try target.save(nil)
        XCTAssertNil(target.read())
        XCTAssertEqual(file("alpha", "two").read()?.mascot, "animal-dog")
    }
}
