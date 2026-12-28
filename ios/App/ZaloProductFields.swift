import CompanionCore
import SwiftUI

struct ZaloNewProduct {
    var name = ""
    var price = ""
    var stock = ""
    var unit = ""
}

struct ZaloProductFields: View {
    @Binding var item: ZaloNewProduct
    let vi: Bool
    let save: (ZaloConnection.Change) -> Void

    private let units = ["", "cái", "suất", "phần", "hộp", "kg", "lít", "m", "ly", "chai", "bộ", "gói", "cuốn", "quyển", "lần", "túi", "vé", "cành", "bó"]
    private let titles = ["Default", "Item", "Portion", "Serving", "Box", "kg", "Liter", "m", "Glass", "Bottle", "Set", "Pack", "Roll", "Book", "Session", "Bag", "Ticket", "Stem", "Bunch"]
    private var product: ZaloConnection.Change? {
        let name = item.name.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        let quantity = item.stock.replacingOccurrences(of: ",", with: ".")
        let measured = ["kg", "lít", "m"].contains(item.unit)
        guard name.range(of: #"^[\p{L}0-9][\p{L}0-9 .'-]{0,47}\z"#, options: .regularExpression) != nil,
              let price = Int(item.price), (1...1_000_000_000).contains(price),
              quantity.range(of: measured ? #"^[0-9]+(?:\.[0-9]{1,3})?\z"# : #"^[0-9]+\z"#, options: .regularExpression) != nil,
              let limit = Double(quantity), limit > 0, limit <= 100_000 else { return nil }
        return .product(name: name, price: price, limit: limit, unit: item.unit)
    }

    var body: some View {
        TextField(vi ? "Tên mặt hàng" : "Item name", text: $item.name)
        Picker(vi ? "Đơn vị" : "Unit", selection: $item.unit) {
            ForEach(units.indices, id: \.self) { i in
                Text(verbatim: vi ? (i == 0 ? "Mặc định" : units[i]) : titles[i]).tag(units[i])
            }
        }
        TextField(vi ? "Đơn giá (₫)" : "Unit price (₫)", text: $item.price).keyboardType(.numberPad)
        TextField(vi ? "Số lượng có thể bán" : "Available quantity", text: $item.stock).keyboardType(.decimalPad)
        Button(vi ? "Lưu mặt hàng" : "Save item", systemImage: "checkmark") {
            if let product { save(product) }
        }.disabled(product == nil)
    }
}
