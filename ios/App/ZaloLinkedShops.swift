import CompanionCore
import SwiftUI

extension ZaloConnection {
    func shopLabel(_ shop: Shop) -> String {
        zaloShopLabel(name: shop.name, thread: shop.thread, choices: (accounts ?? []).map { ($0.name, $0.thread) })
    }
}

struct ZaloLinkedShops: View {
    let revision: UUID
    let owner: ZaloConnection

    var body: some View {
        Section {
            if let shops = owner.accounts, owner.binding != nil {
                ForEach(shops, id: \.slot) { shop in
                    if shop.canOpenDesk {
                        NavigationLink {
                            ZaloDashboard(revision: revision, owner: owner, shop: shop)
                        } label: {
                            HStack(spacing: CompanionSpacing.row) {
                                Image("shop-zalo").resizable().scaledToFit().frame(width: 28, height: 28)
                                    .accessibilityHidden(true)
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(verbatim: owner.shopLabel(shop)).font(CompanionType.content.weight(.medium))
                                        .fixedSize(horizontal: false, vertical: true)
                                    if let notice = status(shop) {
                                        Text(verbatim: notice)
                                            .font(CompanionType.detail).foregroundStyle(.secondary)
                                    }
                                }
                            }
                            .frame(minHeight: CompanionSpacing.tapTarget)
                        }
                        .accessibilityIdentifier("hub-zalo-" + shop.slot)
                        .listRowInsets(ConnectorListStyle.rowInsets)
                    }
                }
            }
        }
    }

    private func status(_ shop: ZaloConnection.Shop) -> String? {
        let vi = AppLanguage.currentLocale.language.languageCode?.identifier == "vi"
        if shop.phase == "paused" { return vi ? "Đã tạm dừng" : "Paused" }
        if shop.phase == "disconnecting" { return vi ? "Chưa xác nhận ngắt kết nối" : "Disconnection unconfirmed" }
        if shop.phase != "active" { return vi ? "Chỉ xem" : "Read only" }
        return nil
    }
}
