import CompanionCore
import SwiftUI

struct ZaloLinkedShops: View {
    let revision: UUID
    let owner: ZaloConnection

    var body: some View {
        Section {
            if let shops = owner.accounts, owner.binding != nil {
                ForEach(shops, id: \.slot) { shop in
                    if ["active", "paused", "repair"].contains(shop.phase), shop.thread != nil {
                        NavigationLink {
                            ZaloDashboard(revision: revision, owner: owner, shop: shop)
                        } label: {
                            HStack(spacing: CompanionSpacing.row) {
                                Image("shop-zalo").resizable().scaledToFit().frame(width: 28, height: 28)
                                    .accessibilityHidden(true)
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(verbatim: owner.shopLabel(shop)).font(CompanionType.content.weight(.medium))
                                        .fixedSize(horizontal: false, vertical: true)
                                    Text(verbatim: "Zalo · " + status(shop))
                                        .font(CompanionType.detail).foregroundStyle(.secondary)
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

    private func status(_ shop: ZaloConnection.Shop) -> String {
        let vi = AppLanguage.currentLocale.language.languageCode?.identifier == "vi"
        if shop.phase != "active" { return vi ? "Chỉ xem" : "Read only" }
        return vi ? "Mở cửa hàng" : "Open shop"
    }
}
