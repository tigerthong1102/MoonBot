import Foundation

/// A revision belongs to one authenticated workspace. Only explicit selections are shared.
public struct WorkspaceReview: Codable, Equatable, Sendable {
    public struct Pin: Codable, Identifiable, Equatable, Sendable {
        public let key: String
        public let label: String
        public var id: String { key }
        public init(_ key: String, _ label: String) { self.key = key; self.label = label }
    }
    public struct Note: Codable, Identifiable, Equatable, Sendable {
        public let id: String
        public var text: String
        public var done: Bool
        public init(text: String) { self.id = UUID().uuidString; self.text = text; done = false }
    }
    public let revision: String
    public var pins: [Pin]
    public var folded: Bool
    public var notes: [Note]

    public func moving(_ pin: Pin, by offset: Int) -> Self {
        guard let i = pins.firstIndex(of: pin), offset == 1 || offset == -1,
              pins.indices.contains(i + offset) else { return self }
        var copy = self
        copy.pins.swapAt(i, i + offset)
        return copy
    }

    public static func choices(_ state: CompanionState) -> [Pin] {
        let bots = state.bots.filter { $0.hidden != true }.map { Pin("bot:" + $0.id, $0.name) }
        let rooms = state.rooms.map { Pin("group:" + $0.id, $0.name) }
        return bots + rooms + state.sidebarSections.map { Pin("folder:" + $0.name, $0.name) }
    }
}

/// The roster keeps one background conversation per bot or room, in display order.
/// A nil group represents a request that must always be shown individually.
public func reviewOverview<Row>(_ rows: [Row], group: (Row) -> String?) -> [Row] {
    var seen = Set<String>()
    return rows.filter { row in
        guard let key = group(row) else { return true }
        return seen.insert(key).inserted
    }
}
