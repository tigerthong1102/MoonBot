import XCTest
@testable import StartupBot

final class ModelSearchTests: XCTestCase {
    func testFullProviderCatalogSearch() {
        let models = (1...512).map { ModelChoice(id: "provider/route-\($0)", label: "Model \($0)") }
        XCTAssertEqual(models.filter { $0.matches(" ") }.count, 512)
        XCTAssertEqual(models.filter { $0.matches(" ROUTE-512 ") }.map(\.id), ["provider/route-512"])
        XCTAssertEqual(models.filter { $0.matches("model 512") }.map(\.id), ["provider/route-512"])
        XCTAssertTrue(models.filter { $0.matches("unlisted") }.isEmpty)
    }
}
