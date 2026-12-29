import XCTest
@testable import CompanionCore

final class DepartmentOrderTests: XCTestCase {
    private func roster(_ json: String) throws -> Fleet {
        var fleet = try JSONDecoder().decode(Fleet.self, from: Data(json.utf8))
        fleet.bots = (0..<100).map { index in
            var bot = Bot(id: "bot-\(index)", threadId: "thread-\(index)", name: "Agent \(index)",
                          title: "", description: "", notifications: false, color: "green", unread: false,
                          modelSelection: ModelSelection(instanceId: "fixture", model: "mock"), createdAt: 1)
            bot.section = "D\(index % 5)"
            switch index {
            case 95: bot.chiefOfStaff = true; bot.section = "Leadership"
            case 96: bot.pinned = true; bot.section = "Pinned only"
            case 97: bot.hidden = true; bot.section = "Hidden"
            case 98: bot.pinned = true
            case 99: bot.chiefOfStaff = true; bot.section = " D2 "
            default: break
            }
            return bot
        }
        let room = Room(id: "group", threadId: "room", name: "Team", memberIds: [],
                        defaultResponder: GroupResponder(kind: "all"), bulletin: "", unread: false,
                        createdAt: 1, section: "Rooms")
        var dm = room
        dm.id = "dm"
        dm.threadId = "direct"
        dm.dm = true
        dm.section = "Private"
        fleet.groups = [room, dm]
        return fleet
    }

    private func frame(_ json: String) throws -> StreamFrame {
        try JSONDecoder().decode(StreamFrame.self, from: Data(json.utf8))
    }

    func testOnlyPopulatedDepartmentsTakeTheirSavedSlotsAcrossOneHundredAgents() throws {
        let snapshot = try roster(#"{"sections":["Rooms","Empty","Hidden","Private","Pinned only","Leadership","D4","D2","D0"]}"#)
        var state = CompanionState()
        state.hydrate(snapshot)
        XCTAssertTrue(state.hasSameSectionOrder(as: snapshot))
        let sections = state.sidebarSections
        XCTAssertEqual(sections.map(\.name), ["Rooms", "D1", "Leadership", "D3", "D4", "D2", "D0"])
        XCTAssertEqual(sections.flatMap(\.channels).map(\.id), ["group"])
        XCTAssertEqual(sections.flatMap(\.chiefs).map(\.id), ["bot-95", "bot-99"])
        XCTAssertEqual(sections.flatMap(\.bots).count, 95)
        XCTAssertEqual(sections.last?.bots.map(\.id), stride(from: 0, to: 95, by: 5).map { "bot-\($0)" })
        XCTAssertEqual(state.pinnedBots.map(\.id), ["bot-96", "bot-98"])
        let reorder = try frame(#"{"kind":"sections","sections":[" D4 ","","D4","D0","Missing"],"seq":8}"#)
        XCTAssertEqual(reorder.seq, 8)
        state.apply(reorder)
        XCTAssertFalse(state.hasSameSectionOrder(as: snapshot))
        let expected = ["D4", "D1", "D2", "D3", "D0", "Leadership", "Rooms"]
        XCTAssertEqual(state.sidebarSections.map(\.name), expected)
        state.apply(try frame(#"{"kind":"sections","sections":["D2",false]}"#))
        XCTAssertEqual(state.sidebarSections.map(\.name), expected)
        state.apply(try frame(#"{"kind":"sections","sections":[]}"#))
        XCTAssertEqual(state.sidebarSections.map(\.name), ["D0", "D1", "D2", "D3", "D4", "Leadership", "Rooms"])
    }

    func testOrderCannotExposeRemovedDepartmentsOrSurviveAnOlderHostSnapshot() throws {
        var state = CompanionState()
        state.hydrate(try roster(#"{"sections":["Rooms","Leadership","D4","D0"]}"#))
        state.apply(.botDeleted(botId: "bot-95"))
        state.apply(.roomDeleted(groupId: "group"))
        XCTAssertEqual(state.sidebarSections.map(\.name), ["D4", "D1", "D2", "D3", "D0"])
        state.apply(.sections(["Leadership", "D3", "Rooms", "D1"]))
        XCTAssertEqual(state.sidebarSections.map(\.name), ["D0", "D3", "D2", "D1", "D4"])
        for source in ["{}", #"{"sections":["D3",null,"D1"]}"#] {
            state.apply(.sections(["D4", "D0"]))
            state.hydrate(try roster(source))
            XCTAssertEqual(state.sidebarSections.map(\.name), ["D0", "D1", "D2", "D3", "D4", "Leadership", "Rooms"])
        }
        state.hydrate(Fleet(bots: [], groups: [], sections: ["D0"]))
        XCTAssertTrue(state.sidebarSections.isEmpty)
    }
}
