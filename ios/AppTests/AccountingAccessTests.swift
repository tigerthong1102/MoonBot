import XCTest
@testable import StartupBot

final class AccountingAccessTests: XCTestCase {
    func testPasteAcceptsOnlyThreeValidCodesInDisplayOrder() throws {
        for text in ["sample\ndemo\nsynthetic+/=", " sample \r\ndemo\r\nsynthetic+/=\r\n", "sample\tdemo\tsynthetic+/="] {
            let parsed = try XCTUnwrap(AccountingAccess.pastedCodes(text))
            XCTAssertEqual(parsed.appID, "sample")
            XCTAssertEqual(parsed.company, "demo")
            XCTAssertEqual(parsed.code, "synthetic+/=")
        }
        for text in ["single", "a\n\nb", "a\nb\nc\nd", "a\nb\nbad value", "a\nb\n" + String(repeating: "x", count: 8193)] {
            XCTAssertNil(AccountingAccess.pastedCodes(text))
        }
    }

    func testOnlyFixedEndpointAndNoSessionData() throws {
        let req = try AccountingAccess.request(appID: "test-app", company: "example", code: "example-only+/=")
        XCTAssertEqual(req.url?.absoluteString, "https://actapp.misa.vn/api/oauth/actopen/connect")
        XCTAssertEqual(req.httpMethod, "POST")
        XCTAssertFalse(req.httpShouldHandleCookies)
        XCTAssertNil(req.value(forHTTPHeaderField: "Authorization"))
        XCTAssertEqual(req.value(forHTTPHeaderField: "Cache-Control"), "no-store")
        let data = try XCTUnwrap(req.httpBody)
        XCTAssertEqual(try JSONDecoder().decode([String:String].self, from: data),
                       ["app_id":"test-app","org_company_code":"example","access_code":"example-only+/="])
        for bad in ["", "bad value", "new\nline", String(repeating: "x", count: 8193)] {
            XCTAssertThrowsError(try AccountingAccess.request(appID: "app", company: "org", code: bad))
        }
    }

    func testTickPrecisionAtExpiry() throws {
        let now = Date(timeIntervalSince1970: 1_700_000_000)
        for delta: Int64 in [-1, 0, 1] {
            let ticks: Int64 = 638_355_968_000_000_000 + delta
            let token = #"{"access_token":"test-only","expired_time_ticks":\#(ticks)}"#
            let response = try JSONSerialization.data(withJSONObject: ["Success":true,"Data":token])
            XCTAssertEqual(AccountingAccess.accepted(response, status: 200, now: now), delta > 0)
        }
    }

    func testSuccessRequiresUnexpiredTokenAndValidEnvelope() throws {
        let now = Date(timeIntervalSince1970: 20)
        let token = #"{"access_token":"test-only","expired_time_ticks":621355968300000000}"#
        let valid = try JSONSerialization.data(withJSONObject: ["Success":true,"Data":token])
        XCTAssertTrue(AccountingAccess.accepted(valid, status: 200, now: now))
        XCTAssertFalse(AccountingAccess.accepted(valid, status: 200, now: now.addingTimeInterval(10)))
        XCTAssertFalse(AccountingAccess.accepted(valid, status: 302, now: now))
        for bad in [["Success":false,"Data":token] as [String:Any], ["Success":true,"Data":"{}"],
                    ["Success":true,"Data":token.replacingOccurrences(of: "test-only", with: "")]] {
            XCTAssertFalse(try AccountingAccess.accepted(JSONSerialization.data(withJSONObject: bad), status: 200, now: now))
        }
    }
}
