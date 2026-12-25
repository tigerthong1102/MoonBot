import SwiftUI
import UIKit

@MainActor
enum RegionalHomeIconRenderer {
    static let tabSize: CGFloat = 28

    static func home(_ design: RegionalHomeDesign, palette: RegionalHomePalette,
                     dark: Bool, size: CGFloat = tabSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        format.opaque = false
        let bounds = CGRect(x: 0, y: 0, width: size, height: size)
        return UIGraphicsImageRenderer(size: bounds.size, format: format).image { renderer in
            RegionalHomeVector.draw(design, colors: dark ? palette.dark : palette.light,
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

/// Icon preferences describe device appearance only. They are not account identity,
/// country of residence, nationality, billing region, or a synced profile field.
struct RegionalHomeIconSettingsRow: View {
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var scheme
    @AppStorage(RegionalHomeCatalog.regionKey) private var overrideRegion = RegionalHomeCatalog.automatic
    @AppStorage(RegionalHomeCatalog.paletteKey) private var paletteID = RegionalHomeCatalog.defaultPalette
    @State private var deviceRegion = Locale.current.region?.identifier

    private var current: RegionalHomeDesign {
        RegionalHomeCatalog.bundled.design(override: overrideRegion, deviceRegion: deviceRegion)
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
                Image(uiImage: RegionalHomeIconRenderer.home(
                    current, palette: RegionalHomeCatalog.bundled.palette(paletteID), dark: scheme == .dark, size: 28))
                    .accessibilityHidden(true)
                Text("Home icon", tableName: "RegionalHome")
                Spacer()
                Text(verbatim: currentName).font(.footnote).foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .frame(minHeight: CompanionSpacing.tapTarget)
        }
        .accessibilityValue(Text(verbatim: currentName))
        .accessibilityIdentifier("settings-home-icon")
        .onReceive(NotificationCenter.default.publisher(for: NSLocale.currentLocaleDidChangeNotification)) { _ in
            deviceRegion = Locale.current.region?.identifier
        }
    }
}

struct RegionalHomeIconPicker: View {
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var scheme
    @AppStorage(RegionalHomeCatalog.regionKey) private var overrideRegion = RegionalHomeCatalog.automatic
    @AppStorage(RegionalHomeCatalog.paletteKey) private var paletteID = RegionalHomeCatalog.defaultPalette
    @State private var deviceRegion = Locale.current.region?.identifier
    @State private var search = ""

    private let catalog = RegionalHomeCatalog.bundled
    private var current: RegionalHomeDesign { catalog.design(override: overrideRegion, deviceRegion: deviceRegion) }
    private var palette: RegionalHomePalette { catalog.palette(paletteID) }

    private func name(_ design: RegionalHomeDesign) -> String {
        locale.localizedString(forRegionCode: design.region) ?? design.region
    }

    private var matches: [RegionalHomeDesign] {
        let term = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return catalog.designs.filter {
            $0.region != RegionalHomeCatalog.neutralRegion &&
            (term.isEmpty || name($0).localizedCaseInsensitiveContains(term) ||
             $0.region.localizedCaseInsensitiveContains(term))
        }.sorted { name($0).localizedStandardCompare(name($1)) == .orderedAscending }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: CompanionSpacing.section) {
                Text("Color palette", tableName: "RegionalHome")
                    .font(.headline)
                HStack(spacing: CompanionSpacing.small) {
                    ForEach(catalog.paletteTokens) { candidate in
                        Button { paletteID = candidate.id } label: {
                            VStack(spacing: CompanionSpacing.tight) {
                                Image(uiImage: RegionalHomeIconRenderer.home(current, palette: candidate,
                                                                             dark: scheme == .dark, size: 48))
                                    .accessibilityHidden(true)
                                Text(LocalizedStringKey(candidate.id), tableName: "RegionalHome")
                                    .font(.caption)
                            }
                            .frame(maxWidth: .infinity, minHeight: 76)
                            .background(palette.id == candidate.id ? Color.accentColor.opacity(0.12) : Color.secondary.opacity(0.07),
                                        in: RoundedRectangle(cornerRadius: 13))
                            .overlay {
                                RoundedRectangle(cornerRadius: 13).strokeBorder(palette.id == candidate.id ? Color.accentColor : .clear)
                                    .allowsHitTesting(false)
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(palette.id == candidate.id ? .isSelected : [])
                        .accessibilityIdentifier("home-palette-" + candidate.id)
                    }
                }

                Text("Choose a region", tableName: "RegionalHome")
                    .font(.headline)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: CompanionSpacing.small)],
                          spacing: CompanionSpacing.small) {
                    if search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        choice(catalog.design(override: RegionalHomeCatalog.automatic, deviceRegion: deviceRegion),
                               value: RegionalHomeCatalog.automatic,
                               label: Text("Automatic (device region)"))
                        choice(catalog.design(override: RegionalHomeCatalog.neutralRegion, deviceRegion: nil),
                               value: RegionalHomeCatalog.neutralRegion,
                               label: Text("Neutral", tableName: "RegionalHome"))
                    }
                    ForEach(matches) { design in
                        choice(design, value: design.region, label: Text(verbatim: name(design)))
                    }
                }
                Text("Home icon appearance stays on this device.", tableName: "RegionalHome")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .padding(CompanionLayout.listInset)
        }
        .searchable(text: $search, prompt: Text("Choose a region", tableName: "RegionalHome"))
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(Text("Home icon", tableName: "RegionalHome"))
        .navigationBarTitleDisplayMode(.inline)
        .onReceive(NotificationCenter.default.publisher(for: NSLocale.currentLocaleDidChangeNotification)) { _ in
            deviceRegion = Locale.current.region?.identifier
        }
    }

    private func choice(_ design: RegionalHomeDesign, value: String, label: Text) -> some View {
        Button { overrideRegion = value } label: {
            VStack(spacing: CompanionSpacing.small) {
                Image(uiImage: RegionalHomeIconRenderer.home(design, palette: palette,
                                                             dark: scheme == .dark, size: 44))
                    .accessibilityHidden(true)
                label.font(.caption).multilineTextAlignment(.center).lineLimit(2)
            }
            .frame(maxWidth: .infinity, minHeight: 90)
            .padding(.horizontal, CompanionSpacing.tight)
            .background(overrideRegion == value ? Color.accentColor.opacity(0.12) : Color.secondary.opacity(0.07),
                        in: RoundedRectangle(cornerRadius: 13))
            .overlay {
                RoundedRectangle(cornerRadius: 13).strokeBorder(overrideRegion == value ? Color.accentColor : .clear)
                    .allowsHitTesting(false)
            }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(overrideRegion == value ? .isSelected : [])
        .accessibilityIdentifier("home-region-" + (value.isEmpty ? "auto" : value))
    }
}
