// Modified for StartupBot; original copyright and license retained.
import Foundation
import XCTest
@testable import CompanionCore

private final class OverviewRequestStub: URLProtocol {
    static var responseBody = Data()
    static var statusCode = 200
    static var capturedRequest: URLRequest?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.capturedRequest = request
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: Self.statusCode,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

final class OverviewClientTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        OverviewRequestStub.responseBody = Data()
        OverviewRequestStub.statusCode = 200
        OverviewRequestStub.capturedRequest = nil
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [OverviewRequestStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(
            connection: Connection(name: "Test", host: "127.0.0.1", port: 8810),
            token: "paired-token",
            session: session
        )
    }

    override func tearDown() {
        session?.invalidateAndCancel()
        session = nil
        client = nil
        super.tearDown()
    }

    func testAccountIconUsesDiscoveryAndKeepsRevisionsIndependent() async throws {
        OverviewRequestStub.responseBody = Data(#"{"owner":"one","home":"JP:gassho","mascot":"animal-cat","homeRevision":"h1","mascotRevision":"m1"}"#.utf8)
        let snapshot = try await client.readAppearance()
        XCTAssertEqual(snapshot.home, "JP:gassho")
        let read = try XCTUnwrap(OverviewRequestStub.capturedRequest)
        XCTAssertEqual(read.url?.path, "/api/discovery")
        XCTAssertEqual(read.httpMethod, "POST")
        OverviewRequestStub.responseBody = Data(#"{"owner":"one","home":"JP:gassho","mascot":"animal-dog","homeRevision":"h1","mascotRevision":"m2"}"#.utf8)
        let saved = try await client.saveAppearance(snapshot, home: false, value: "animal-dog")
        XCTAssertEqual(saved.owner, snapshot.owner)
        XCTAssertEqual(saved.homeRevision, snapshot.homeRevision)
        XCTAssertEqual(saved.mascot, "animal-dog")
        XCTAssertEqual(saved.mascotRevision, "m2")
        XCTAssertEqual(OverviewRequestStub.capturedRequest?.url?.path, "/api/discovery")
    }

    func testQuestionOptInSyncsWithoutAlertSubscription() async throws {
        OverviewRequestStub.responseBody = Data(#"{"subscribed":false,"profile":{"owner":"acct","revision":"v1","settings":{"questions":true,"enabled":true,"follow":[],"mute":[],"learn":false,"measure":false,"alerts":false}}}"#.utf8)
        let alert = try await client.nextArticle(language: "vi")
        let profile = try XCTUnwrap(alert.profile)
        XCTAssertEqual(profile.settings.questions, true)
        XCTAssertNil(alert.story)
        OverviewRequestStub.responseBody = Data(#"{"ok":true}"#.utf8)
        try await client.recordQuestion("margin", profile: profile)
        XCTAssertEqual(OverviewRequestStub.capturedRequest?.url?.path, "/api/discovery")
    }

    func testFollowedArticlesAndAlertsUseTheAccountConnection() async throws {
        OverviewRequestStub.responseBody = Data(#"{"owner":"account-1","revision":"version-1","settings":{"follow":["coding"],"mute":["marketing"],"learn":false,"measure":false,"enabled":true,"alerts":true,"dismissed":true},"edition":"en","stories":[{"title":"Meet the new feature","href":"https://blog.startupbot.ai/en/blog/release/","topic":"coding","pinned":true},{"title":"New coding article","href":"https://news.startupbot.ai/en/news/code/","topic":"coding"}],"news":[{"title":"New coding article","href":"https://news.startupbot.ai/en/news/code/","topic":"coding","reason":"follow"}],"blog":[],"topics":{"coding":"Coding"},"tip":"Test the change."}"#.utf8)
        let snapshot = try await client.updates(language: "en-US")
        XCTAssertEqual(snapshot.edition, "en")
        XCTAssertEqual(snapshot.headlines.count, 2)
        XCTAssertEqual(snapshot.headlines.first?.pinned, true)
        XCTAssertEqual(snapshot.headlines.first?.title, "Meet the new feature")
        XCTAssertEqual(snapshot.news.first?.href, snapshot.headlines.last?.href)
        XCTAssertEqual(snapshot.news.first?.topic, "coding")
        XCTAssertEqual(snapshot.tip, "Test the change.")
        XCTAssertTrue(snapshot.settings.alerts)
        XCTAssertFalse(snapshot.settings.measure)
        let request = try XCTUnwrap(OverviewRequestStub.capturedRequest)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/api/discovery")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer paired-token")
        OverviewRequestStub.responseBody = Data(#"{"ok":true}"#.utf8)
        try await client.changeUpdates(snapshot, action: "save", choices: snapshot.settings)
        OverviewRequestStub.responseBody = Data(#"{"subscribed":true,"story":{"title":"New coding article","href":"https://news.startupbot.ai/en/news/code/","topic":"coding","reason":"follow"}}"#.utf8)
        let next = try await client.nextArticle(language: "en-US")
        XCTAssertEqual(next.story?.href, snapshot.news.first?.href)
        OverviewRequestStub.responseBody = Data(#"{"subscribed":false}"#.utf8)
        let disabled = try await client.nextArticle(language: "en-US")
        XCTAssertNil(disabled.story)
    }

    func testFetchesABotOverview() async throws {
        OverviewRequestStub.responseBody = Data(#"""
        {
          "who": {"name": "Kiwi", "title": "Tracker", "blurb": "Files bugs.", "soulLead": "File bugs."},
          "does": ["Every 5 minutes: Triage Discord."],
          "reaches": ["Picks a computer automatically."],
          "wont": ["Won't run commands without asking you first."],
          "recent": [{"at": 1788603055630, "summary": "soul: 0 → 29 bytes"}]
        }
        """#.utf8)

        let overview = try await client.overview(botId: "bot-1")

        XCTAssertEqual(OverviewRequestStub.capturedRequest?.url?.path, "/api/bots/bot-1/overview")
        XCTAssertEqual(OverviewRequestStub.capturedRequest?.httpMethod, "GET")
        XCTAssertEqual(
            OverviewRequestStub.capturedRequest?.value(forHTTPHeaderField: "Authorization"),
            "Bearer paired-token"
        )
        XCTAssertEqual(overview.who.name, "Kiwi")
    }

    func testRejectsAnUnsafeBotID() async {
        do {
            _ = try await client.overview(botId: "bad/slash")
            XCTFail("expected badURL")
        } catch APIError.badURL {
        } catch {
            XCTFail("unexpected error: \(error)")
        }
        XCTAssertNil(OverviewRequestStub.capturedRequest)
    }
}

extension OverviewClientTests {
    func testDeletionPreflightValidatesServerAndOnlyRequestsAvailability() async throws {
        let connection = try XCTUnwrap(Connection.parse("https://gateway.example.invalid"))
        let gateway = CompanionClient(connection: connection, token: "fixture", session: session)
        let contract = #"{"version":1,"acceptanceState":"external_review_required","maskedEmail":"a***@b***"}"#
        for (code, value, available) in [
            (200, contract, true),
            (202, contract, false),
            (200, contract.replacingOccurrences(of: "a***@b***", with: "a@invalid"), false),
            (200, contract.replacingOccurrences(of: "external_review_required", with: "unknown"), false),
            (200, contract.replacingOccurrences(of: "1", with: "2"), false),
            (200, "{}", false)
        ] {
            OverviewRequestStub.statusCode = code
            OverviewRequestStub.responseBody = Data(value.utf8)
            let allowed = try await gateway.supportsDeletionReview(account: "sample")
            XCTAssertEqual(allowed, available)
            let request = try XCTUnwrap(OverviewRequestStub.capturedRequest)
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.absoluteString, "https://gateway.example.invalid/api/account-deletion/preflight")
        }
        OverviewRequestStub.capturedRequest = nil
        let empty = try await gateway.supportsDeletionReview(account: "")
        let cleartext = try await client.supportsDeletionReview(account: "sample")
        XCTAssertFalse(empty || cleartext)
        XCTAssertNil(OverviewRequestStub.capturedRequest)
    }
}
