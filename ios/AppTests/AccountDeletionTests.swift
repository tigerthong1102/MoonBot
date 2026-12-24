import CompanionCore
import XCTest
@testable import StartupBot

final class AccountDeletionTests: XCTestCase {
    func testAccountLinkRequiresTheActiveGateway() throws {
        let origin = "https://mobile.example.invalid"
        let environment = "startupbot-mobile:" + origin
        for address in [origin, origin + "/", "https://MOBILE.example.invalid/"] {
            let active = try XCTUnwrap(Connection.parse(address)?.activeEndpoint?.url)
            let destination = AccountDeletion.destination(configured: address, active: active, environment: environment)
            XCTAssertEqual(destination?.absoluteString, origin + "/native-account/")
        }
        for address in [nil, "http://mobile.example.invalid", "https://a@mobile.example.invalid/",
                        origin + "/other", origin + "?q=x", origin + "#foo", "https://unrelated.example.invalid"] {
            XCTAssertNil(AccountDeletion.destination(configured: address, active: origin, environment: environment))
        }
        XCTAssertNil(AccountDeletion.destination(configured: origin, active: origin, environment: "wrong"))
        XCTAssertNil(AccountDeletion.destination(configured: origin, active: "https://other.example.invalid", environment: environment))
    }
}
