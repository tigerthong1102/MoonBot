import XCTest
@testable import CompanionCore

final class WorkspaceManagementTests: XCTestCase {
    func testMetadataProjectionDoesNotExposeContent() throws {
        let decoder = JSONDecoder()
        let skills = try decoder.decode(WorkspaceSkills.self, from: Data(#"{"skills":[{"name":"test","enabled":true,"description":"ignored","files":["ignored"]}],"library":[]}"#.utf8))
        XCTAssertEqual(skills.skills.first?.name, "test")
        XCTAssertEqual(skills.skills.first?.enabled, true)
        let memory = try decoder.decode(WorkspaceMemoryCapacity.self, from: Data(#"{"index":{"lines":3,"bytes":90,"maxLines":100,"maxBytes":10000,"hash":"ignored"},"text":"ignored"}"#.utf8))
        XCTAssertEqual(memory.index.bytes, 90)
        let vault = try decoder.decode(WorkspaceVaultIndex.self, from: Data(#"{"secrets":[{"id":"test","name":"ignored"}],"logins":[{"id":"other","username":"ignored"}]}"#.utf8))
        XCTAssertEqual(vault.secrets.count, 1)
        XCTAssertEqual(vault.logins.count, 1)
        XCTAssertThrowsError(try decoder.decode(WorkspaceVaultIndex.self, from: Data(#"{"secrets":[]}"#.utf8)))
    }
}
