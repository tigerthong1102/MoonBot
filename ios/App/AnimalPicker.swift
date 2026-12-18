import SwiftUI

struct AnimalPicker: View {
    let selected: String?
    let pick: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""

    var body: some View {
        let locale = AppLanguage.currentLocale
        let visible = AnimalCatalog.matches(search)
        NavigationStack {
            ScrollView {
                if visible.isEmpty {
                    ContentUnavailableView.search(text: search)
                } else {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 64), spacing: 10)], spacing: 12) {
                        ForEach(visible) { animal in
                            Button { pick(animal.id) } label: {
                                Image("animals/" + animal.id + ".png")
                                    .resizable().scaledToFit().frame(width: 52, height: 52)
                                    .accessibilityLabel(Text(verbatim: animal.label(locale)))
                                .padding(6)
                                .background(selected == animal.id ? Color.accentColor.opacity(0.15) : Color.secondary.opacity(0.06),
                                            in: RoundedRectangle(cornerRadius: 16))
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(selected == animal.id ? .isSelected : [])
                        }
                    }.padding()
                }
            }
            .navigationTitle(Text(verbatim: AnimalCatalog.title(locale)))
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $search, prompt: Text(verbatim: AnimalCatalog.localized(locale, "Tìm con vật", "Find an animal", "搜索动物", "搜尋動物")))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel(Text(verbatim: AnimalCatalog.localized(locale, "Đóng", "Close", "关闭", "關閉")))
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        let others = visible.filter { $0.id != selected }
                        if let animal = (others.isEmpty ? visible : others).randomElement() { pick(animal.id) }
                    } label: { Image(systemName: "dice") }
                    .disabled(visible.isEmpty)
                    .accessibilityLabel(Text(verbatim: AnimalCatalog.localized(locale, "Chọn ngẫu nhiên", "Surprise me", "随机挑选", "隨機挑選")))
                }
            }
        }
    }
}
