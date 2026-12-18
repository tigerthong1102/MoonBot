import SwiftUI

struct AnimalPicker: View {
    let selected: String?
    let pick: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""
    @FocusState private var editing: Bool

    private var locale: Locale { AppLanguage.currentLocale }

    // Keep the dice button available while the keyboard is open, including on iOS
    // versions that hide the navigation bar during a system search.
    private var filter: some View {
        let title = Text(verbatim: AnimalCatalog.localized(locale, "Tìm con vật", "Find an animal", "搜索动物", "搜尋動物"))
        return HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
            TextField("", text: $search, prompt: title)
                .accessibilityLabel(title)
                .accessibilityIdentifier("animal-filter")
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .focused($editing)
                .onSubmit { editing = false }
            if !search.isEmpty {
                Button { search = "" } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary).frame(width: 44, height: 44)
                }
                .accessibilityLabel(Text(verbatim: AnimalCatalog.localized(locale, "Xóa tìm kiếm", "Clear search", "清除搜索", "清除搜尋")))
            }
        }
        .padding(.leading, 14).padding(.trailing, 4).frame(minHeight: 44)
        .background(Color.secondary.opacity(0.1), in: Capsule())
        .padding(.horizontal).padding(.vertical, 6)
    }

    var body: some View {
        let visible = AnimalCatalog.matches(search)
        NavigationStack {
            VStack(spacing: 0) {
                filter
                ScrollView {
                    if visible.isEmpty {
                        ContentUnavailableView.search(text: search)
                    } else {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 64), spacing: 10)], spacing: 12) {
                            ForEach(visible) { animal in
                                if let image = AnimalCatalog.image(for: animal.id) {
                                    Button { pick(animal.id) } label: {
                                        Image(uiImage: image)
                                            .resizable().scaledToFit().frame(width: 52, height: 52)
                                            .padding(6)
                                            .background(selected == animal.id ? Color.accentColor.opacity(0.15) : Color.secondary.opacity(0.06),
                                                        in: RoundedRectangle(cornerRadius: 16))
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel(Text(verbatim: animal.label(locale)))
                                    .accessibilityAddTraits(selected == animal.id ? .isSelected : [])
                                }
                            }
                        }.padding()
                    }
                }
                .id(search)
                .scrollDismissesKeyboard(.interactively)
            }
            .navigationTitle(Text(verbatim: AnimalCatalog.title(locale)))
            .navigationBarTitleDisplayMode(.inline)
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
