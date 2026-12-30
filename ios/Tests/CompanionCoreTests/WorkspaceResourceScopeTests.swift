import Foundation
import XCTest
@testable import CompanionCore

final class WorkspaceResourceScopeTests: XCTestCase {
    func testSameConnectionIDDoesNotAuthorizeReplacedClientOrReconnectedSession() {
        let scope = WorkspaceResourceScope(connectionID: "same", clientRevision: UUID(), liveRevision: UUID())
        XCTAssertTrue(scope.permits(current: scope))
        XCTAssertFalse(scope.permits(current: nil))
        XCTAssertFalse(scope.permits(current: .init(connectionID: "same", clientRevision: UUID(), liveRevision: scope.liveRevision)))
        XCTAssertFalse(scope.permits(current: .init(connectionID: "same", clientRevision: scope.clientRevision, liveRevision: UUID())))
        XCTAssertFalse(scope.permits(current: .init(connectionID: "different", clientRevision: scope.clientRevision, liveRevision: scope.liveRevision)))
    }

    func testBotVisibilityAndPathValidationAreRequired() {
        let scope = WorkspaceResourceScope(connectionID: "same", clientRevision: UUID(), liveRevision: UUID())
        XCTAssertTrue(scope.permits(current: scope, botID: "bot_1", visibleBotIDs: ["bot_1"]))
        XCTAssertFalse(scope.permits(current: scope, botID: "bot_1", visibleBotIDs: []))
        XCTAssertFalse(scope.permits(current: scope, botID: "../secret", visibleBotIDs: ["../secret"]))
    }
}
