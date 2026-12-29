import Foundation
import UserNotifications
import XCTest
import CompanionCore
@testable import StartupBot

final class NotificationPayloadTests: XCTestCase {
    func testOrdinaryMessagesRespectSoundWithoutSilencingApproval() throws {
        var frame = try JSONDecoder().decode(NotificationFrame.self, from: Data("""
        {"kind":"done","botId":"bot","botName":"QA","threadId":"thread","title":"Ready","body":"Done"}
        """.utf8))
        XCTAssertNil(NotificationCoordinator.request(frame, sequence: 2, connectionID: "qa").content.sound)
        XCTAssertNotNil(NotificationCoordinator.request(frame, sequence: 2, connectionID: "qa", audible: true).content.sound)
        let reply = NotificationCoordinator.request(frame, sequence: 2, connectionID: "qa", audible: true).content
        XCTAssertFalse(NotificationCoordinator.presentation(reply, messageSound: false).contains(.sound))
        XCTAssertTrue(NotificationCoordinator.presentation(reply, messageSound: true).contains(.sound))
        frame.kind = "routine-failed"
        let failure = NotificationCoordinator.request(frame, sequence: 3, connectionID: "qa").content
        XCTAssertNotNil(failure.sound)
        XCTAssertTrue(NotificationCoordinator.presentation(failure, messageSound: false).contains(.sound))
        let replay = NotificationCoordinator.request(frame, sequence: 3, connectionID: "qa", audible: true, live: false).content
        XCTAssertNil(replay.sound)
        XCTAssertFalse(NotificationCoordinator.presentation(replay, messageSound: true).contains(.sound))
        frame.kind = "approval"
        XCTAssertNotNil(NotificationCoordinator.request(frame, sequence: 3, connectionID: "qa").content.sound)
    }

    func testNotificationKeepsItsOriginAndDoesNotReplaceAnotherComputersAlert() throws {
        let frame = try JSONDecoder().decode(NotificationFrame.self, from: Data("""
        {"kind":"question","botId":"bot","botName":"Fixture","threadId":"thread","title":"Question","body":"Choose a plan"}
        """.utf8))
        let first = NotificationCoordinator.request(frame, sequence: 12, connectionID: "computer-a", computerName: " Studio Mac ")
        XCTAssertEqual(first.content.subtitle, "Studio Mac")
        let replay = NotificationCoordinator.request(frame, sequence: 12, connectionID: "computer-a")
        let other = NotificationCoordinator.request(frame, sequence: 12, connectionID: "computer-b")
        let payload = first.content.userInfo.reduce(into: [String: String]()) { result, entry in
            if let key = entry.key as? String, let value = entry.value as? String { result[key] = value }
        }
        XCTAssertEqual(NotificationTarget(payload: payload), NotificationTarget(botId: "bot", threadId: "thread", connectionID: "computer-a"))
        XCTAssertEqual(Set(payload.keys), Set(["botId", "threadId", "kind", "connectionId"]))
        XCTAssertEqual(first.identifier, replay.identifier)
        XCTAssertNotEqual(first.identifier, other.identifier)
        XCTAssertNotEqual(first.content.threadIdentifier, other.content.threadIdentifier)
    }
}
