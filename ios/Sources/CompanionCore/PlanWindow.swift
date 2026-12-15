public struct PlanWindow: Decodable, Sendable {
    public let hours: Int
    public let limit, remaining: Int64
    public let nextAt: Int64?

    static func valid(_ windows: [Self], available: Int64, end: Int64 = .max) -> Bool {
        Set(windows.map(\.hours)).count == windows.count && windows.allSatisfy { window in
            window.hours > 0 && window.limit > 0 && available >= 0
                && window.remaining >= available && window.remaining <= window.limit
                && (window.nextAt.map { $0 > 0 && $0 < end } ?? true)
        }
    }
}
