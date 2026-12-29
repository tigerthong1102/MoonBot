import XCTest
import UIKit
@testable import StartupBot
import CompanionCore

final class ConnectorDirectoryTests: XCTestCase {
    func testAirPrintSubmissionIsDistinctFromCancellationAndFailure() {
        XCTAssertEqual(AirPrintOutcome(completed: true, error: nil), .submitted)
        XCTAssertEqual(AirPrintOutcome(completed: false, error: nil), .cancelled)
        XCTAssertEqual(AirPrintOutcome(completed: false, error: URLError(.cannotConnectToHost)), .failed)
    }

    func testRetailLinksOnlySelectAnApp() {
        for id in ["printer", "pos", "kiotviet", "sapo"] {
            XCTAssertEqual(ConnectorDirectory.retailURL(for: id)?.absoluteString, "https://app.startupbot.ai/#counter-" + id)
        }
        for value in ["", "sapo?order=DH001", "zalo", "pos/transfer"] {
            XCTAssertNil(ConnectorDirectory.retailURL(for: value))
        }
    }

    func testSharedPrinterSeparatesStoresWithoutPrintingPrivateThread() {
        let label = zaloPaperLabel(name: "Bếp", thread: "counter-test-001")
        XCTAssertEqual(label, "Bếp · B14765C09B")
        XCTAssertNotEqual(label, zaloPaperLabel(name: "Bếp", thread: "counter-test-002"))
        XCTAssertEqual(zaloPaperLabel(name: nil, thread: "counter-test-001"), "B14765C09B")
    }

    func testRetailReconciliationUsesPaperCodesAcrossInboxFilteringAndReordering() throws {
        let records = """
        [
            {"name":"Bếp Mây","thread":"counter-test-001","slot":"main","inboxOnly":true},
            {"name":"Bếp Mây","thread":"counter-test-002","slot":"shop2"},
            {"name":"Bếp Mây","thread":"counter-test-003","slot":"shop3"},
            {"name":"Bếp Nắng","thread":"counter-test-004","slot":"shop4"}
        ]
        """
        let sources = try JSONDecoder().decode([RetailConnection.Source].self, from: Data(records.utf8))
        let shops = sources.filter { $0.inboxOnly != true }
        XCTAssertEqual(shops[0].counterLabel(in: sources), "Bếp Mây · D8464BE576")
        XCTAssertEqual(shops[1].counterLabel(in: Array(sources.reversed())), "Bếp Mây · 0328878596")
        XCTAssertEqual(shops[1].counterLabel(in: [sources[0], shops[1]]), "Bếp Mây · 0328878596")
        XCTAssertEqual(shops[2].counterLabel(in: sources), "Bếp Nắng")
    }

    @MainActor
    func testStaleTransferPropagatesForFreshPreviewWithoutAnUncertainReceiptRead() async throws {
        var sends = 0
        do {
            _ = try await retailTransferReceipt(send: {
                sends += 1
                throw RetailRequest.TransferError.previewRequired
            }, recover: { XCTFail("The sheet reloads the inventory for a fresh preview") })
            XCTFail("A refused transfer has no receipt")
        } catch RetailRequest.TransferError.previewRequired {
            XCTAssertEqual(sends, 1)
        }
    }

    @MainActor
    func testUnconfirmedRetailTransferReadsDetailsOnceWithoutResubmitting() async throws {
        let replies: [String?] = [
            #"{"result":"unknown"}"#, #"{"result":"unknown","remote":"42"}"#,
            #"{"result":"submitted"}"#, #"{"result":"changed","remote":""}"#,
            #"{"result":"submitted","remote":" "}"#, #"{"remote":"42"}"#, nil
        ]
        for reply in replies {
            var requests: [String] = []
            do {
                _ = try await retailTransferReceipt(send: {
                    requests.append("transfer")
                    guard let reply else { throw URLError(.timedOut) }
                    return try JSONDecoder().decode(RetailConnection.self, from: Data(reply.utf8))
                }, recover: { requests.append("details") })
                XCTFail("An unconfirmed transfer must stay locked")
            } catch {
                XCTAssertEqual(requests, ["transfer", "details"])
            }
        }
        for state in ["submitted", "changed"] {
            let reply = #"{"result":"\#(state)","remote":"42"}"#
            let receipt = try await retailTransferReceipt(send: {
                try JSONDecoder().decode(RetailConnection.self, from: Data(reply.utf8))
            }, recover: { XCTFail("Confirmed receipt") })
            XCTAssertEqual(receipt.remote, "42")
            XCTAssertEqual(receipt.changed, state == "changed")
        }
    }

    func testConfirmationReadExcludesManualRefreshAndOtherOperations() {
        let operation = UUID()
        XCTAssertTrue(ConnectorAuthorizationPolicy.canRefresh(active: nil, refreshing: false))
        XCTAssertFalse(ConnectorAuthorizationPolicy.canRefresh(active: operation, refreshing: false))
        XCTAssertFalse(ConnectorAuthorizationPolicy.canRefresh(active: operation, confirming: UUID(), refreshing: false))
        XCTAssertTrue(ConnectorAuthorizationPolicy.canRefresh(active: operation, confirming: operation, refreshing: false))
        XCTAssertFalse(ConnectorAuthorizationPolicy.canRefresh(active: nil, confirming: operation, refreshing: false))
        XCTAssertFalse(ConnectorAuthorizationPolicy.canRefresh(active: nil, refreshing: true))
    }

    func testResumingDuringRemovalWaitsForCompletionEvenWhenTheReceiptWasLost() {
        var pending = ConnectorRemovalReadback(slug: "gmail", accountID: "ca_test")
        let nonce = pending.nonce
        XCTAssertFalse(ConnectorAuthorizationPolicy.canRefresh(active: nonce, confirming: pending.confirming, refreshing: false))
        pending.acknowledged = false
        XCTAssertTrue(ConnectorAuthorizationPolicy.canRefresh(active: nonce, confirming: pending.confirming, refreshing: false))
        XCTAssertFalse(pending.confirmed(by: nil))
        pending.acknowledged = true
        XCTAssertFalse(pending.confirmed(by: nil))
    }

    func testBrowserConnectorRetainsOnlyTheSameAuthorizedClient() {
        let revision = UUID()
        let owner = ConnectorChatOwner(connectionID: "test", revision: revision, status: .live)
        XCTAssertNotNil(owner)
        XCTAssertEqual(owner, ConnectorChatOwner(connectionID: "test", revision: revision, status: .connecting))
        XCTAssertNotEqual(owner, ConnectorChatOwner(connectionID: "test", revision: UUID(), status: .live))
        XCTAssertNotEqual(owner, ConnectorChatOwner(connectionID: "other", revision: revision, status: .live))
        XCTAssertNil(ConnectorChatOwner(connectionID: "test", revision: revision, status: .unauthorized))
        XCTAssertNil(ConnectorChatOwner(connectionID: nil, revision: revision, status: .unpaired))
    }

    func testOnlyAccountingMovesWithinFinanceInVietnam() {
        let cards = ConnectorDirectory.featured
        let regular = ConnectorDirectory.groups(cards, query: "")
        let available = ConnectorDirectory.groups(cards, query: "", includeAccounting: true)
        XCTAssertEqual(regular.map(\.name), available.map(\.name))
        XCTAssertEqual(regular.flatMap { $0.cards.map(\.slug) }, available.flatMap { $0.cards.map(\.slug) })
        XCTAssertTrue(ConnectorDirectory.accountingFirst(region: "VN"))
        XCTAssertFalse(ConnectorDirectory.accountingFirst(region: "US"))
        XCTAssertFalse(ConnectorDirectory.accountingFirst(region: nil))
        XCTAssertTrue(ConnectorDirectory.groups([], query: "").isEmpty)
        XCTAssertEqual(ConnectorDirectory.groups([], query: "MISA", includeAccounting: true).map(\.name), ["Finance"])
        XCTAssertTrue(ConnectorAPIMatches("Finance").accounting)
        XCTAssertTrue(ConnectorAPIMatches("Tài chính", locale: Locale(identifier: "vi")).accounting)
    }

    func testAppSearchKeepsAccountingSeparateFromAIProviders() {
        XCTAssertTrue(ConnectorAPIMatches("api").accounting)
        XCTAssertTrue(ConnectorAPIMatches("misa ke toan").accounting)
        XCTAssertFalse(ConnectorAPIMatches("notion").accounting)
        for provider in DirectProvider.allCases {
            XCTAssertFalse(ConnectorAPIMatches(provider.rawValue).accounting)
            XCTAssertTrue(AIProviderCatalog.current.keys.contains { $0.api == provider && $0.matches(provider.rawValue) })
        }
    }

    func testBrowserSetupOnlyOpensReviewedAppsWithoutAccountOrActionParameters() throws {
        for card in ConnectorDirectory.featured {
            let url = try XCTUnwrap(ConnectorDirectory.browserURL(for: card.slug))
            XCTAssertEqual(url.absoluteString, "https://app.startupbot.ai/#connect-" + card.slug)
        }
        for slug in ["", "Gmail", "gmail\n", "gmail?code=1", "gmail/authorize", "gmail#slack", "gmail%2F", "unknown", "zalo", "pos"] {
            XCTAssertNil(ConnectorDirectory.browserURL(for: slug))
        }
    }

    func testDirectoryUsesBuiltInReviewedCatalogAndLocalMarks() {
        let cards = ConnectorDirectory.featured
        XCTAssertEqual(cards.count, Set(cards.map(\.slug)).count)
        XCTAssertGreaterThanOrEqual(cards.count, 23)
        for service in ["googlecalendar", "googlesheets", "googledocs", "notion", "github", "linear", "sentry", "jira", "gmail"] {
            XCTAssertTrue(cards.contains(where: { $0.slug == service }))
            XCTAssertNotNil(UIImage(named: "connector-" + service))
        }
        XCTAssertTrue(cards.contains(where: { $0.slug == "slack" }))
    }

    func testAuthorizationRequiresCurrentUniqueOfferAndEligibleAccountCount() throws {
        let catalog = try JSONDecoder().decode(ConnectorCatalog.self, from: Data(
            #"{"configured":true,"cards":[{"slug":"gmail","label":"Gmail","blurb":"Mail"}]}"#.utf8))
        let card = try XCTUnwrap(catalog.cards.first)
        func allowed(_ count: Int, additional: Bool, pending: Bool = false, connected: Bool = false) throws -> Bool {
            let accounts = (0..<count).map { ["id": String($0), "status": "ACTIVE"] }
            let data = try JSONSerialization.data(withJSONObject: ["connected": connected, "pending": pending, "accounts": accounts])
            let status = try JSONDecoder().decode(ConnectorStatus.self, from: data)
            return ConnectorAuthorizationPolicy.permits(card, additional: additional, catalog: catalog, statuses: [card.slug: status])
        }
        XCTAssertTrue(try allowed(0, additional: false))
        XCTAssertFalse(try allowed(0, additional: false, connected: true))
        XCTAssertFalse(try allowed(0, additional: false, pending: true))
        XCTAssertFalse(try allowed(0, additional: true))
        XCTAssertFalse(try allowed(1, additional: false))
        XCTAssertTrue(try allowed(4, additional: true))
        XCTAssertFalse(try allowed(4, additional: true, pending: true))
        XCTAssertFalse(try allowed(5, additional: true))
        var duplicate = catalog
        duplicate.cards.append(card)
        XCTAssertFalse(ConnectorAuthorizationPolicy.permits(card, additional: false, catalog: duplicate, statuses: [:]))
        XCTAssertFalse(ConnectorAuthorizationPolicy.permits(card, additional: false, catalog: catalog, statuses: nil))
    }

    func testDirectorySearchFindsTranslatedCategoryOnACurrentHostCard() throws {
        let locale = Locale(identifier: "vi")
        let cards = try JSONDecoder().decode([ConnectorCard].self, from: Data(
            #"[{"slug":"github","label":"GitHub","blurb":"Issues","categories":[]}]"#.utf8))
        let query = "Công cụ nhà phát triển GitHub"
        let found = ConnectorDirectory.groups(cards, query: query, locale: locale)
        XCTAssertEqual(found.map(\.name), ["Developer tools"])
        XCTAssertEqual(found.flatMap { $0.cards }.map(\.slug), ["github"])
        XCTAssertTrue(ConnectorDirectory.groups([], query: query, locale: locale).isEmpty)
    }

    func testDirectorySearchUsesActualGroupsWithoutDuplicatingCards() throws {
        let data = Data("""
        [{"slug":"new-service","label":"A new integration","blurb":"Read records","categories":["Unusual category"]},
         {"slug":"github","label":"GitHub","blurb":"Issues"},
         {"slug":"github","label":"Duplicate title","blurb":"Duplicate"}]
        """.utf8)
        let cards = try JSONDecoder().decode([ConnectorCard].self, from: data)
        let all = ConnectorDirectory.groups(cards, query: "")
        XCTAssertEqual(all.flatMap { $0.cards }.count, 2)
        XCTAssertTrue(all.contains { $0.name == "Developer tools" && $0.cards.map(\.slug) == ["github"] })
        XCTAssertEqual(ConnectorDirectory.groups(cards, query: "READ records").flatMap { $0.cards }.map(\.slug), ["new-service"])
        XCTAssertTrue(ConnectorDirectory.groups(cards, query: "nonsense").isEmpty)
    }
}
