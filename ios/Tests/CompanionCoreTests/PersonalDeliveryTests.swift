import XCTest
@testable import CompanionCore

final class PersonalDeliveryTests: XCTestCase {
    func testLostResponseRequiresTheExactPersonalTurnAndScope() throws {
        let id = UUID().uuidString
        let instance = UUID()
        let scope = CompanionClient.DraftScope(account: "owner", historyGeneration: 3, threadInstance: instance)
        let json = """
        {"account":"owner","historyGeneration":3,"threadInstance":"\(instance.uuidString)","messages":[
        {"id":"\(id.lowercased())","role":"user","kind":"text","text":"First",
         "provider":"openai-direct","payer":"personal","model":"gpt-4o-mini-2024-07-18"}]}
        """
        func matches(_ value: String) throws -> Bool {
            try JSONDecoder().decode(PersonalDelivery.self, from: Data(value.utf8)).matches(scope: scope, id: id, text: "First")
        }
        XCTAssertTrue(try matches(json))
        for (from, to) in [("owner","other"), ("Generation\":3","Generation\":4"),
                           (instance.uuidString,UUID().uuidString), (id.lowercased(),UUID().uuidString.lowercased()),
                           ("user","bot"), ("First","Changed"), ("personal","managed"),
                           ("openai-direct","openrouter"), ("gpt-4o-mini","other")] {
            XCTAssertFalse(try matches(json.replacingOccurrences(of: from, with: to)))
        }
    }
}
