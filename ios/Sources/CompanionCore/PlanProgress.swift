extension CompanionClient.PlanUsage {
    public enum Notice: Equatable, Sendable {
        case half, low, critical, full
    }

    public var committedPercent: Int {
        guard allowance > 0, (0...allowance).contains(remaining) else { return 0 }
        let committed = UInt64(allowance - remaining)
        return Int(UInt64(allowance).dividingFullWidth(committed.multipliedFullWidth(by: 100)).quotient)
    }

    public var notice: Notice? {
        switch committedPercent {
        case 100: .full
        case 95...: .critical
        case 80...: .low
        case 50...: .half
        default: nil
        }
    }
}
