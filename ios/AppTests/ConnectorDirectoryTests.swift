import XCTest
import UIKit
@testable import StartupBot
import CompanionCore

final class ConnectorDirectoryTests: XCTestCase {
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
