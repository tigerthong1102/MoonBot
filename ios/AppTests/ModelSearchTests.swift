import XCTest
import CompanionCore
@testable import StartupBot

final class ModelSearchTests: XCTestCase {
    func testProviderChangeNeedsAnOfferedChatModel() throws {
        let data = Data(#"{"default":"","options":[{"id":"chat","label":"Chat"}],"otherModels":[{"id":"vector","label":"Vector"}]}"#.utf8)
        var models = try JSONDecoder().decode(ModelCatalog.self, from: data)
        for id in ["", "  ", "vector"] {
            models.default = id
            XCTAssertEqual(models.chatChoices(includeDefault: true), ["chat"])
        }
        models.default = "external"
        XCTAssertEqual(models.chatChoices(includeDefault: false), ["chat"])
        XCTAssertEqual(models.chatChoices(includeDefault: true), ["chat", "external"])
    }

    func testFullProviderCatalogSearch() {
        let models = (1...512).map { ModelChoice(id: "provider/route-\($0)", label: "Model \($0)") }
        XCTAssertEqual(models.filter { $0.matches(" ") }.count, 512)
        XCTAssertEqual(models.filter { $0.matches(" ROUTE-512 ") }.map(\.id), ["provider/route-512"])
        XCTAssertEqual(models.filter { $0.matches("model 512") }.map(\.id), ["provider/route-512"])
        XCTAssertTrue(models.filter { $0.matches("unlisted") }.isEmpty)
    }
}
