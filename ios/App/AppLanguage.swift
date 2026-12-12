// Modified for StartupBot; original copyright and license retained.
import Foundation
import SwiftUI

enum AppLanguage: String, CaseIterable, Identifiable {
    case system
    case english = "en"
    case german = "de"
    case spanish = "es"
    case french = "fr"
    case hindi = "hi"
    case japanese = "ja"
    case portugueseBrazil = "pt-BR"
    case simplifiedChinese = "zh-Hans"
    case traditionalChinese = "zh-Hant"
    case ukrainian = "uk"
    case vietnamese = "vi"
    case turkish = "tr"
    case polish = "pl"
    case russian = "ru"
    case italian = "it"
    case korean = "ko"
    case indonesian = "id"
    case thai = "th"
    case persian = "fa"

    var id: String { rawValue }

    var label: LocalizedStringKey {
        switch self {
        case .system: "Follow the system"
        case .english: "English"
        case .german: "Deutsch"
        case .spanish: "Español"
        case .french: "Français"
        case .hindi: "हिन्दी"
        case .japanese: "日本語"
        case .portugueseBrazil: "Português (Brasil)"
        case .simplifiedChinese: "简体中文"
        case .traditionalChinese: "繁體中文（台灣）"
        case .ukrainian: "Українська"
        case .vietnamese: "Tiếng Việt"
        case .turkish: "Türkçe"
        case .polish: "Polski"
        case .russian: "Русский"
        case .italian: "Italiano"
        case .korean: "한국어"
        case .indonesian: "Bahasa Indonesia"
        case .thai: "ไทย"
        case .persian: "فارسی"
        }
    }

    var locale: Locale? {
        self == .system ? nil : Locale(identifier: rawValue)
    }

    func layoutDirection(preferredLanguage: String?) -> LayoutDirection {
        let tag = self == .system ? preferredLanguage : rawValue
        return tag == Self.persian.rawValue ? .rightToLeft : .leftToRight
    }

    static func message(_ resource: LocalizedStringResource) -> String {
        var localized = resource
        let preference = UserDefaults.standard.string(forKey: PrefKey.language) ?? system.rawValue
        localized.locale = resolved(preference).locale ?? .autoupdatingCurrent
        return String(localized: localized)
    }

    static func resolved(_ stored: String) -> AppLanguage {
        AppLanguage(rawValue: stored) ?? .system
    }
}
