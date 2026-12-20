// Modified for StartupBot; original copyright and license retained.
public enum RoomCouncilMode: Sendable {
    case off
    case independent
    case critique
    case board
    case twin
    case combined

    public var hasBoard: Bool { self == .board || self == .combined }
    public var hasTwin: Bool { self == .twin || self == .combined }

    public static func question(_ text: String) -> String {
        for mode in [Self.board, Self.twin, Self.combined] {
            let prefix = mode.message("")
            if text.hasPrefix(prefix), text.count > prefix.count {
                return String(text.dropFirst(prefix.count))
            }
        }
        return text
    }

    public func message(_ question: String) -> String {
        switch self {
        case .off: question
        case .independent: "/council \(question)"
        case .critique: "/council --critique \(question)"
        case .board: "/council --board \(question)"
        case .combined: "/council --board-twin \(question)"
        case .twin: "/twin \(question)"
        }
    }
}
