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
        let title = Text(verbatim: AnimalCatalog.text("search", locale))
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
                .accessibilityLabel(Text(verbatim: AnimalCatalog.text("clear", locale)))
            }
        }
        .padding(.leading, 14).padding(.trailing, 4).frame(minHeight: 44)
        .background(Color.secondary.opacity(0.1), in: Capsule())
        .padding(.horizontal).padding(.vertical, 6)
    }

    var body: some View {
        let visible = AnimalCatalog.matches(search, locale: locale)
        NavigationStack {
            VStack(spacing: 0) {
                filter
                ScrollView {
                    if visible.isEmpty {
                        Text(verbatim: AnimalCatalog.text("empty", locale)).foregroundStyle(.secondary).padding()
                    } else {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 64), spacing: 10)], spacing: 12) {
                            ForEach(visible) { animal in
                                AnimalChoice(animal: animal, selected: selected == animal.id, pick: pick)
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
                        .accessibilityLabel(Text(verbatim: AnimalCatalog.text("close", locale)))
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        let others = visible.filter { $0.id != selected }
                        if let animal = (others.isEmpty ? visible : others).randomElement() { pick(animal.id) }
                    } label: { Image(systemName: "dice") }
                    .disabled(visible.isEmpty)
                    .accessibilityLabel(Text(verbatim: AnimalCatalog.text("random", locale)))
                }
            }
        }
    }
}

struct AnimalVariants: View {
    let selected: String
    let pick: (String) -> Void

    var body: some View {
        HStack(spacing: 12) {
            ForEach(AnimalCatalog.variants(of: selected)) { animal in
                AnimalChoice(animal: animal, selected: animal.id == selected, pick: pick)
            }
        }.frame(maxWidth: .infinity)
    }
}

private struct AnimalChoice: View {
    let animal: AnimalIcon
    let selected: Bool
    let pick: (String) -> Void

    var body: some View {
        if let image = AnimalCatalog.image(for: animal.id) {
            Button { pick(animal.id) } label: {
                Image(uiImage: image).resizable().scaledToFit()
                    .hueRotation(.degrees(AnimalCatalog.hue(animal.id)))
                    .frame(width: 52, height: 52).padding(6)
                    .background(selected ? Color.accentColor.opacity(0.12) : Color.secondary.opacity(0.06),
                                in: RoundedRectangle(cornerRadius: 16))
                    .overlay { if selected { RoundedRectangle(cornerRadius: 16).stroke(Color.accentColor, lineWidth: 2) } }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: animal.label(AppLanguage.currentLocale)))
            .accessibilityIdentifier("animal-choice-" + animal.id)
            .accessibilityAddTraits(selected ? .isSelected : [])
        }
    }
}
