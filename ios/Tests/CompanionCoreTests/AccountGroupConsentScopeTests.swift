import Foundation
import XCTest
@testable import CompanionCore

final class AccountGroupConsentScopeTests: XCTestCase {
    private let groupID = "33333333-3333-4333-8333-333333333333"
    private let alternate = "44444444-4444-4444-8444-444444444444"
    private let chief = "11111111-1111-4111-8111-111111111111"
    private let agent = "22222222-2222-4222-8222-222222222222"

    private func decode<T: Decodable>(_ type: T.Type, _ object: [String: Any]) throws -> T {
        try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: object))
    }

    func testEachDiscoveryLayerRequiresExplicitPerGroupConsent() throws {
        let modes = ["member"]
        var agents: [String: Any] = [
            "contractVersion": 1, "bots": [], "separateAgentCreation": true, "legacyFleetGroups": false,
            "groupConversationSupported": true, "groupResponderModes": modes, "durableGroupTurnState": true,
            "groupConsentVersion": "group-managed-ai-v2"
        ]
        var descriptor: [String: Any] = [
            "id": groupID, "name": "Fixture", "threadId": alternate, "memberIds": [chief, agent],
            "createdAt": 1, "defaultResponder": ["kind": "member", "botId": chief],
            "conversationSupported": true, "responderModes": modes, "busy": false, "durableGroupTurnState": true,
            "groupConsentVersion": "group-managed-ai-v2"
        ]
        var roster: [String: Any] = [
            "contractVersion": 1, "legacyFleetGroups": false, "groups": [], "conversationSupported": true,
            "responderModes": modes, "durableGroupTurnState": true, "groupConsentVersion": "group-managed-ai-v2"
        ]
        for scope: String? in [nil, "session", "account", "Group", "group"] {
            let allowed = scope == "group"
            agents["groupConsentScope"] = scope
            let owner = try decode(AccountAgentRoster.self, agents)
            XCTAssertTrue(owner.supported && owner.separateAgentCreation)
            XCTAssertEqual(owner.supportsGroups, allowed)
            descriptor["groupConsentScope"] = scope
            XCTAssertEqual(try decode(AccountGroupDescriptor.self, descriptor).supported, allowed)
            roster["groupConsentScope"] = "group"
            roster["groups"] = [descriptor]
            XCTAssertEqual(try decode(AccountGroupRoster.self, roster).supported, allowed)
            roster["groups"] = []
            roster["groupConsentScope"] = scope
            XCTAssertEqual(try decode(AccountGroupRoster.self, roster).supported, allowed)
        }
    }

    func testConsentReceiptRequiresExactAccountRoomGrantAndVersion() throws {
        var raw: [String: Any] = [
            "account": "fixture", "version": "group-managed-ai-v2", "revision": chief,
            "accepted": true, "grantId": agent
        ]
        XCTAssertThrowsError(try decode(AccountGroupConsentReceipt.self, raw))
        raw["groupId"] = groupID
        let grant = try decode(AccountGroupConsentReceipt.self, raw)
        XCTAssertTrue(grant.valid(for: "fixture", groupID: groupID))
        XCTAssertFalse(grant.valid(for: "different", groupID: groupID))
        XCTAssertFalse(grant.valid(for: "fixture", groupID: alternate))
        raw["groupId"] = "../consent"
        XCTAssertFalse(try decode(AccountGroupConsentReceipt.self, raw).valid(for: "fixture", groupID: "../consent"))
        raw["groupId"] = groupID
        raw["accepted"] = false
        XCTAssertFalse(try decode(AccountGroupConsentReceipt.self, raw).valid(for: "fixture", groupID: groupID))
        raw["grantId"] = nil
        XCTAssertTrue(try decode(AccountGroupConsentReceipt.self, raw).valid(for: "fixture", groupID: groupID))
        raw["version"] = "v1"
        XCTAssertFalse(try decode(AccountGroupConsentReceipt.self, raw).valid(for: "fixture", groupID: groupID))
    }
}
