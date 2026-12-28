import SwiftUI
import UIKit

@MainActor
enum RegionalHomeIconRenderer {
    nonisolated static let tabSize: CGFloat = 28

    static func home(_ design: RegionalHomeDesign, dark: Bool, size: CGFloat = tabSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        format.opaque = false
        let bounds = CGRect(x: 0, y: 0, width: size, height: size)
        return UIGraphicsImageRenderer(size: bounds.size, format: format).image { renderer in
            RegionalHomeVector.draw(design, colors: dark ? design.colors.dark : design.colors.light,
                                    in: bounds, context: renderer.cgContext)
        }.withRenderingMode(.alwaysOriginal)
    }

    static let link: UIImage = {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        format.opaque = false
        let bounds = CGRect(x: 0, y: 0, width: tabSize, height: tabSize)
        return UIGraphicsImageRenderer(size: bounds.size, format: format).image { renderer in
            RegionalHomeVector.drawLink(in: bounds, context: renderer.cgContext, stroke: UIColor.black.cgColor)
        }.withRenderingMode(.alwaysTemplate)
    }()
}

struct RegionalHomeIconSettingsRow: View {
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var scheme
    @EnvironmentObject private var session: Session
    @AppStorage(RegionalHomeCatalog.regionKey) private var localRegion = RegionalHomeCatalog.automatic
    @AppStorage(RegionalHomeCatalog.variantKey) private var localVariant = RegionalHomeCatalog.automatic
    private var variantID: String { session.accountHome ?? localVariant }
    private var overrideRegion: String { session.accountHomeRegion ?? localRegion }
    @State private var deviceRegion = Locale.current.region?.identifier

    private var current: RegionalHomeDesign {
        RegionalHomeCatalog.bundled.design(override: overrideRegion, deviceRegion: deviceRegion, variant: variantID)
    }
    private var currentName: String {
        if current.region == RegionalHomeCatalog.neutralRegion {
            return AppLanguage.message(LocalizedStringResource("Neutral", table: "RegionalHome"))
        }
        return locale.localizedString(forRegionCode: current.region) ?? current.region
    }

    var body: some View {
        NavigationLink {
            RegionalHomeIconPicker()
        } label: {
            HStack(spacing: CompanionSpacing.small) {
                Image(uiImage: RegionalHomeIconRenderer.home(current, dark: scheme == .dark))
                    .accessibilityHidden(true)
                Text("Home icon", tableName: "RegionalHome")
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text(verbatim: currentName).font(.footnote).lineLimit(1)
                    if current.region != RegionalHomeCatalog.neutralRegion {
                        Text(verbatim: current.name).font(.caption2).lineLimit(1)
                    }
                }
                .foregroundStyle(.secondary)
            }
            .frame(minHeight: CompanionSpacing.tapTarget)
        }
        .accessibilityValue(Text(verbatim: currentName + (current.region == RegionalHomeCatalog.neutralRegion ? "" : ", " + current.name)))
        .accessibilityIdentifier("settings-home-icon")
        .onReceive(NotificationCenter.default.publisher(for: NSLocale.currentLocaleDidChangeNotification)) { _ in
            deviceRegion = Locale.current.region?.identifier
        }
    }
}

struct RegionalHomeIconPicker: View {
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var scheme
    @EnvironmentObject private var session: Session
    @AppStorage(RegionalHomeCatalog.regionKey) private var localRegion = RegionalHomeCatalog.automatic
    @AppStorage(RegionalHomeCatalog.variantKey) private var localVariant = RegionalHomeCatalog.automatic
    private var variantID: String { session.accountHome ?? localVariant }
    private var overrideRegion: String { session.accountHomeRegion ?? localRegion }
    @State private var deviceRegion = Locale.current.region?.identifier
    @State private var search = ""
    @State private var searchPresented = false

    private func select(_ region: String, _ variant: String = "") {
        if session.isMobileAccount {
            let id = variant.isEmpty && !region.isEmpty ? catalog.design(override: region, deviceRegion: nil).id : variant
            session.saveIcon(home: true, value: id)
        } else {
            localRegion = region
            localVariant = variant
        }
    }
    private let catalog = RegionalHomeCatalog.bundled
    private var current: RegionalHomeDesign {
        catalog.design(override: overrideRegion, deviceRegion: deviceRegion, variant: variantID)
    }
    private var choices: [RegionalHomeDesign] { catalog.choices(for: current.region) }
    private var automaticStyle: RegionalHomeDesign {
        catalog.design(override: overrideRegion, deviceRegion: deviceRegion)
    }
    private var suggestsPreset: Bool { session.isMobileAccount && !overrideRegion.isEmpty }
    private func name(_ region: String) -> String {
        locale.localizedString(forRegionCode: region) ?? region
    }

    private var matches: [String] {
        let term = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let featured = catalog.featuredByLanguage?[locale.language.languageCode?.identifier ?? ""] ?? []
        let ordered = catalog.regions.filter {
            $0 != RegionalHomeCatalog.neutralRegion &&
            (term.isEmpty || name($0).localizedCaseInsensitiveContains(term) ||
             ($0 == "GB" && term.lowercased() == "uk") ||
             catalog.choices(for: $0).contains { $0.name.localizedCaseInsensitiveContains(term) } ||
             $0.localizedCaseInsensitiveContains(term))
        }.sorted { name($0).localizedStandardCompare(name($1)) == .orderedAscending }
        return featured.filter(ordered.contains) + ordered.filter { !featured.contains($0) }
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: CompanionSpacing.section) {
                    VStack(alignment: .leading, spacing: CompanionSpacing.small) {
                        Text("Architecture style", tableName: "RegionalHome")
                            .font(.headline)
                        if choices.count > 1 {
                            Button {
                                select(overrideRegion, suggestsPreset ? automaticStyle.id : "")
                            } label: {
                                HStack {
                                    Image(uiImage: RegionalHomeIconRenderer.home(automaticStyle, dark: scheme == .dark))
                                        .accessibilityHidden(true)
                                    Text("Automatic style", tableName: "RegionalHome")
                                    if suggestsPreset {
                                        Text(verbatim: automaticStyle.name).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if !suggestsPreset && variantID != current.id {
                                        Image(systemName: "checkmark").foregroundStyle(Color.accentColor)
                                            .accessibilityHidden(true)
                                    }
                                }
                                .frame(minHeight: CompanionSpacing.tapTarget)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(!suggestsPreset && variantID != current.id ? .isSelected : [])
                            .accessibilityIdentifier("home-style-auto")
                        }
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: CompanionSpacing.small)],
                                  spacing: CompanionSpacing.small) {
                            ForEach(choices) { design in
                                styleChoice(design)
                            }
                        }
                    }
                    .id("regional-home-styles")

                    Text("Choose a region", tableName: "RegionalHome")
                        .font(.headline)
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: CompanionSpacing.small)],
                              spacing: CompanionSpacing.small) {
                        if search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            regionChoice(catalog.design(override: RegionalHomeCatalog.automatic, deviceRegion: deviceRegion),
                                         value: RegionalHomeCatalog.automatic,
                                         label: Text("Automatic (device region)"))
                            regionChoice(catalog.design(override: RegionalHomeCatalog.neutralRegion, deviceRegion: nil),
                                         value: RegionalHomeCatalog.neutralRegion,
                                         label: Text("Neutral", tableName: "RegionalHome"))
                        }
                        ForEach(matches, id: \.self) { region in
                            regionChoice(region == current.region ? current : catalog.design(override: region, deviceRegion: nil),
                                         value: region, label: Text(verbatim: name(region)))
                        }
                    }
                    if session.isMobileAccount {
                        if session.iconSync.failed { AccountIconSaveWarning() }
                    } else {
                        Text("Home icon appearance stays on this device.", tableName: "RegionalHome")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .padding(CompanionLayout.listInset)
            }
            .searchable(text: $search, isPresented: $searchPresented,
                        prompt: Text("Choose a region", tableName: "RegionalHome"))
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: overrideRegion) { _, _ in
                withAnimation { proxy.scrollTo("regional-home-styles", anchor: .top) }
            }
        }
        .disabled(session.isMobileAccount && session.iconSync.saving)
        .navigationTitle(Text("Home icon", tableName: "RegionalHome"))
        .navigationBarTitleDisplayMode(.inline)
        .onReceive(NotificationCenter.default.publisher(for: NSLocale.currentLocaleDidChangeNotification)) { _ in
            deviceRegion = Locale.current.region?.identifier
        }
    }

    private func tile(_ design: RegionalHomeDesign, label: Text, selected: Bool, size: CGFloat, minHeight: CGFloat) -> some View {
        VStack(spacing: CompanionSpacing.small) {
            Image(uiImage: RegionalHomeIconRenderer.home(design, dark: scheme == .dark, size: size))
                .accessibilityHidden(true)
            label.font(.caption).multilineTextAlignment(.center).lineLimit(3)
            if selected {
                Image(systemName: "checkmark.circle.fill").font(.caption)
                    .foregroundStyle(Color.accentColor).accessibilityHidden(true)
            }
        }
        .frame(maxWidth: .infinity, minHeight: minHeight)
        .padding(.horizontal, CompanionSpacing.tight)
        .background(selected ? Color.accentColor.opacity(0.12) : Color.secondary.opacity(0.07),
                    in: RoundedRectangle(cornerRadius: 13))
        .overlay {
            RoundedRectangle(cornerRadius: 13).strokeBorder(selected ? Color.accentColor : .clear)
                .allowsHitTesting(false)
        }
    }

    private func styleChoice(_ design: RegionalHomeDesign) -> some View {
        let isNeutral = design.region == RegionalHomeCatalog.neutralRegion
        return Button {
            select(session.isMobileAccount ? design.region : overrideRegion, design.id)
        } label: {
            tile(design, label: isNeutral ? Text("Neutral", tableName: "RegionalHome") : Text(verbatim: design.name),
                 selected: current.id == design.id, size: 48, minHeight: 120)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(current.id == design.id ? .isSelected : [])
        .accessibilityIdentifier("home-style-" + design.id)
    }

    private func regionChoice(_ design: RegionalHomeDesign, value: String, label: Text) -> some View {
        Button {
            if overrideRegion != value {
                select(value)
            }
            searchPresented = false
            search = ""
        } label: {
            tile(design, label: label, selected: overrideRegion == value, size: 40, minHeight: 92)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(overrideRegion == value ? .isSelected : [])
        .accessibilityIdentifier("home-region-" + (value.isEmpty ? "auto" : value))
    }
}
