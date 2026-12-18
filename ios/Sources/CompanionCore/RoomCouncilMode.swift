// Modified for StartupBot; original copyright and license retained.
public enum RoomCouncilMode: Sendable {
    case off
    case independent
    case critique
    case board
    case twin

    public func message(_ question: String) -> String {
        switch self {
        case .off: question
        case .independent: "/council \(question)"
        case .critique: "/council --critique \(question)"
        case .board: "/council --board \(question)"
        case .twin: "/twin \(question)"
        }
    }
}
