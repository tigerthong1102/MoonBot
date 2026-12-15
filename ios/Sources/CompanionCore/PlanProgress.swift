extension CompanionClient.PlanUsage {
    public enum Notice: Equatable, Sendable {
        case half, low, critical, full, custom(Int)
    }

    public var committedPercent: Int {
        guard allowance > 0, (0...allowance).contains(remaining) else { return 0 }
        let committed = UInt64(allowance - remaining)
        return Int(UInt64(allowance).dividingFullWidth(committed.multipliedFullWidth(by: 100)).quotient)
    }

    public var notice: Notice? {
        let percent = committedPercent
        if percent < 100, let noticeAt, (0...percent).contains(noticeAt) {
            return noticeAt == 0 ? nil : .custom(noticeAt)
        }
        return switch percent {
        case 100: .full
        case 95...: .critical
        case 80...: .low
        case 50...: .half
        default: nil
        }
    }
}
