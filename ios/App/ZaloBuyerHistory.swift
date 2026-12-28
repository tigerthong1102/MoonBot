import CompanionCore
import SwiftUI

/// Private operator view. Never append a buyer's other orders to a slip.
struct ZaloBuyerHistory: View {
    let orders: [ZaloConnection.Order]
    let vi: Bool
    private func tr(_ a: String, _ b: String) -> String { vi ? a : b }
    private func money(_ amount: Int) -> String {
        amount.formatted(.number.locale(Locale(identifier: vi ? "vi_VN" : "en_US"))) + " ₫"
    }

    var body: some View {
        let done = orders.filter { $0.phase == "done" }
        let open = orders.filter { !["cancelled", "done"].contains($0.phase) }.count
        let due = done.reduce(0) { $0 + max(0, $1.total - $1.paid) }
        let refund = orders.filter { $0.phase == "cancelled" && $0.refunded != true }.reduce(0) { $0 + $1.paid }
        if orders.count > 1 || due > 0 || refund > 0 {
            DisclosureGroup {
                LabeledContent(tr("Đã xong", "Completed"), value: String(done.count))
                LabeledContent(tr("Đang xử lý", "In progress"), value: String(open))
                if due > 0 { LabeledContent(tr("Còn thu", "Due"), value: money(due)) }
                if refund > 0 { LabeledContent(tr("Cần hoàn", "To refund"), value: money(refund)) }
                ForEach(orders.sorted { $0.at > $1.at }) { item in
                    VStack(alignment: .leading) {
                        Text(verbatim: item.id + " · " + money(item.total))
                        if item.phase == "cancelled" { Text(tr("Đã hủy", "Cancelled")) }
                        Text(verbatim: item.items.map(\.name).joined(separator: ", ")).foregroundStyle(.secondary)
                    }
                }
            } label: {
                Label(tr("Lịch sử khách", "Customer history") + " · " + String(orders.count), systemImage: "person.clock")
                    .frame(minHeight: 44)
            }
        }
    }
}
