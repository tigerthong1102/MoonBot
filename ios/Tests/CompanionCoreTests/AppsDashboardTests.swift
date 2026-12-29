import Foundation
import XCTest
@testable import CompanionCore

private final class DashboardRequestStub: URLProtocol {
    static var body = Data()
    static var requests: [URLRequest] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.requests.append(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class AppsDashboardTests: XCTestCase {
    private let page = "abcdefghijklmnopqrst"
    private func row(_ url: String, source: String = "page", access: String = "link", status: String? = nil, id: String? = nil) throws -> DashboardPublishedSite {
        var fields: [String: Any] = ["id": id ?? "page-" + page, "title": "Test site", "bot": ["id": "bot", "name": "Writer"],
                                     "url": url, "source": source, "access": access, "manageUrl": "https://manage.example.invalid/private",
                                     "canDelete": true]
        if let status { fields["status"] = status }
        return try JSONDecoder().decode(DashboardPublishedSite.self, from: JSONSerialization.data(withJSONObject: fields))
    }

    func testOpensOnlyValidatedPublicSites() throws {
        let url = "https://\(page).mausbot.page/"
        XCTAssertEqual(try row(url).safeOpenURL?.absoluteString, url)
        let netlify = "https://studio.netlify.app/"
        XCTAssertEqual(try row(netlify, source: "netlify", access: "public").safeOpenURL?.absoluteString, netlify)
        for access in ["owner", "unknown", "netlify-team", "future"] {
            XCTAssertNil(try row(url, access: access).safeOpenURL, access)
        }
        for status in ["not_live", "taken_down", "future"] {
            XCTAssertNil(try row(url, status: status).safeOpenURL, status)
        }
        XCTAssertNil(try row(url, source: "included").safeOpenURL)
        XCTAssertNil(try row(url, id: "page-zzzzzzzzzzzzzzzzzzzz").safeOpenURL)
        for candidate in ["http://\(page).mausbot.page", "https://\(page).mausbot.page.attacker.invalid",
                          "https://user@\(page).mausbot.page", "https://\(page).mausbot.page:443", "https://\(page).mausbot.page:/",
                          "https://\(page).mausbot.page/?token=example", "https://\(page).mausbot.page/#fragment",
                          "https://\(page).mausbot.page/%2F", "https://%61bcdefghijklmnopqrst.mausbot.page",
                          "https://\(page).mausbot.page\\@attacker.invalid", "file:///tmp/test", ""] {
            XCTAssertNil(try row(candidate).safeOpenURL, candidate)
        }
        XCTAssertNil(try row("https://studio.netlify.app/docs", source: "netlify", access: "public").safeOpenURL)
        XCTAssertNil(try row(netlify, source: "netlify", access: "link").safeOpenURL)
        XCTAssertNil(try row("https://netlify.app", source: "netlify", access: "public").safeOpenURL)
        XCTAssertNil(try row("https://studio.netlify.app.evil.invalid", source: "netlify", access: "public").safeOpenURL)
    }

    func testReadOnlyRoutesUsePairedCredentialAndNeverRequestDocument() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DashboardRequestStub.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        DashboardRequestStub.requests = []
        let client = CompanionClient(connection: Connection(name: "Test", host: "127.0.0.1", port: 8810, companionDeviceId: "fixture-device").forNewPairing(),
                                     token: "paired-token", session: session)

        DashboardRequestStub.body = Data(#"{"apps":[{"id":"la_abcde","name":"Saved","bot":null,"manifest":{"description":"Report"},"canChange":true}]}"#.utf8)
        let saved = try await client.dashboardSavedApps()
        XCTAssertEqual(saved.apps.first?.name, "Saved")
        DashboardRequestStub.body = Data(#"{"apps":[{"id":"page-abcdefghijklmnopqrst","title":"Public","bot":{"id":"bot","name":"Writer"},"source":"page","url":"https://abcdefghijklmnopqrst.mausbot.page/","access":"owner","manageUrl":"https://private.invalid/","canDelete":true}],"included":{"used":9,"max":20}}"#.utf8)
        let published = try await client.dashboardPublishedSites()
        XCTAssertEqual(published.apps.first?.title, "Public")
        XCTAssertNil(published.apps.first?.safeOpenURL)
        XCTAssertEqual(DashboardRequestStub.requests.map { $0.url?.path }, ["/api/local-apps", "/api/published-apps"])
        for request in DashboardRequestStub.requests {
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.cachePolicy, .reloadIgnoringLocalCacheData)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Cache-Control"), "no-store")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer paired-token")
        }
    }

    func testPrivateLinksAreNeverRetainedAsDisplayMetadata() throws {
        let saved = try JSONDecoder().decode(DashboardSavedApps.self, from: Data(#"{"apps":[{"id":"saved","name":"https://private.invalid/secret","bot":{"name":"omb_page_code=secret"},"manifest":{"description":"%2Fapi%2Fowner-page-files%2Fsecret"}}]}"#.utf8))
        XCTAssertEqual(saved.apps.first?.name, "")
        XCTAssertEqual(saved.apps.first?.bot?.name, "")
        XCTAssertEqual(saved.apps.first?.manifest.description, "")
        let sites = try JSONDecoder().decode(DashboardPublishedSites.self, from: Data(#"{"apps":[{"id":"private","title":"https%3A%2F%2Fprivate.invalid%2Fsecret","bot":{"name":"/api/published-pages/secret"},"source":"page","url":"https://private.invalid/secret","access":"owner"}]}"#.utf8))
        XCTAssertEqual(sites.apps.first?.title, "")
        XCTAssertEqual(sites.apps.first?.bot.name, "")
        XCTAssertNil(sites.apps.first?.safeOpenURL)
    }

    func testStandaloneAndNonAdminNeverRequestDashboard() async throws {
        var connection = Connection(name: "Test", host: "127.0.0.1", port: 8810)
        XCTAssertFalse(connection.mayReadAppsDashboard)
        connection.companionDeviceId = "fixture-device"
        XCTAssertFalse(connection.mayReadAppsDashboard)
        connection = connection.forNewPairing()
        XCTAssertTrue(connection.mayReadAppsDashboard)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DashboardRequestStub.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        DashboardRequestStub.requests = []
        let legacy = CompanionClient(connection: Connection(name: "Legacy", host: "127.0.0.1", port: 8810), token: "paired-token", session: session)
        do { _ = try await legacy.dashboardSavedApps(); XCTFail("Legacy unknown pairing must not load dashboard") } catch {}
        connection.serverEnvironmentId = "startupbot-mobile:account"
        connection.serverScopes = ["admin"]
        XCTAssertFalse(connection.mayReadAppsDashboard)
        let client = CompanionClient(connection: connection, token: "paired-token", session: session)
        do { _ = try await client.dashboardPublishedSites(); XCTFail("Standalone must not load dashboard") }
        catch {}
        connection.serverEnvironmentId = "cloud:workspace"
        connection.serverScopes = ["client"]
        XCTAssertFalse(connection.mayReadAppsDashboard)
        let member = CompanionClient(connection: connection, token: "member-token", session: session)
        do { _ = try await member.dashboardSavedApps(); XCTFail("Member must not load owner dashboard") }
        catch {}
        XCTAssertTrue(DashboardRequestStub.requests.isEmpty)
    }
}
