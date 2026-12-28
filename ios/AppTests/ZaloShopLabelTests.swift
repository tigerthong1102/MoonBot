import CompanionCore
import XCTest
@testable import StartupBot

final class ZaloShopLabelTests: XCTestCase {
    func testLinkedShopsUsePaperCodesOnlyForAmbiguousNames() throws {
        let source = """
        {"phase":"overview","accounts":[
            {"name":" BẾP   MAI ","thread":"counter-test-002","slot":"shop2","phase":"active"},
            {"name":"Quán","thread":"counter-test-003","slot":"shop3","phase":"active"},
            {"name":"Bếp Mai","thread":"counter-test-001","slot":"main","phase":"active"}
        ]}
        """
        let owner = try JSONDecoder().decode(ZaloConnection.self, from: Data(source.utf8))
        let accounts = try XCTUnwrap(owner.accounts)
        XCTAssertEqual(accounts.map { owner.shopLabel($0) }, ["BẾP MAI · D8464BE576", "Quán", "Bếp Mai · B14765C09B"])
        for name in [nil, "  ", "12345678"] {
            XCTAssertEqual(zaloShopLabel(name: name, thread: "counter-test-001", choices: []), "Zalo · B14765C09B")
        }
    }
}
