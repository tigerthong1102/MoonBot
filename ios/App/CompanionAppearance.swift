import SwiftUI

/// A device-only preference, deliberately independent of account credentials.
enum CompanionAppearance: String, CaseIterable, Identifiable {
    case system, light, dark
    var id: String { rawValue }
    static func resolved(_ value: String) -> Self { Self(rawValue: value) ?? .system }
    var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
    static func inboxSkin(for scheme: ColorScheme) -> String { scheme == .dark ? "midnight" : "daylight" }
}

struct AppearanceSettingsRow: View {
    @AppStorage(PrefKey.appearance) private var saved = CompanionAppearance.system.rawValue

    var body: some View {
        Picker(selection: Binding(
            get: { CompanionAppearance.resolved(saved) },
            set: { saved = $0.rawValue }
        )) {
            ForEach(CompanionAppearance.allCases) { choice in
                Text(LocalizedStringKey("appearance_" + choice.rawValue), tableName: "Appearance").tag(choice)
            }
        } label: {
            Label { Text("appearance_title", tableName: "Appearance") } icon: { Image(systemName: "circle.lefthalf.filled") }
        }
        .accessibilityValue(Text(LocalizedStringKey("appearance_" + CompanionAppearance.resolved(saved).rawValue), tableName: "Appearance"))
        .accessibilityIdentifier("settings-appearance-theme")
    }
}
