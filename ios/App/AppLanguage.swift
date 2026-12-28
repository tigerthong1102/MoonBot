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

    static let companyChoices = allCases.filter { $0 != .system }

    var companyCode: String {
        switch self {
        case .traditionalChinese: "zh-tw"
        case .simplifiedChinese: "zh"
        case .system: Self.english.rawValue
        default: rawValue.lowercased()
        }
    }

    static func companyDefault(for locale: Locale) -> AppLanguage {
        let tag = locale.identifier.replacingOccurrences(of: "_", with: "-").lowercased()
        if let exact = companyChoices.first(where: { $0.rawValue.lowercased() == tag || $0.companyCode == tag }) {
            return exact
        }
        let language = locale.language.languageCode?.identifier
        if language == "zh" {
            return locale.language.script?.identifier == "Hant" ? .traditionalChinese : .simplifiedChinese
        }
        return companyChoices.first { $0.locale?.language.languageCode?.identifier == language } ?? .english
    }

    var label: LocalizedStringKey {
        switch self {
        case .system: "Automatic (device region)"
        case .english: "English"
        case .german: "Deutsch"
        case .spanish: "Español"
        case .french: "Français"
        case .hindi: "हिन्दी"
        case .japanese: "日本語"
        case .portugueseBrazil: "Português (Brasil)"
        case .simplifiedChinese: "简体中文"
        case .traditionalChinese: "繁體中文"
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
        guard let tag else { return .leftToRight }
        let language = Locale.Language(identifier: tag)
        return language.characterDirection == .rightToLeft ? .rightToLeft : .leftToRight
    }

    static var currentLocale: Locale {
        let preference = UserDefaults.standard.string(forKey: PrefKey.language) ?? system.rawValue
        return resolved(preference).displayLocale()
    }

    static func message(_ resource: LocalizedStringResource) -> String {
        var localized = resource
        localized.locale = currentLocale
        return String(localized: localized)
    }

    func displayLocale(region: String? = Locale.current.region?.identifier) -> Locale {
        if let locale { return locale }
        let released = Self.allCases.filter { $0 != .system }.map(\.rawValue)
        return Locale(identifier: Self.automaticTag(region: region, supported: Bundle.main.localizations.filter(released.contains)))
    }

    static func automaticTag(region: String?, supported: [String]) -> String {
        guard let region, region.count == 2 else { return english.rawValue }
        let likely = Locale.Language(identifier: "und-\(region)").maximalIdentifier
        let language = Locale.Language(identifier: likely)
        let candidates = supported.filter {
            let pack = Locale.Language(identifier: $0)
            return pack.languageCode == language.languageCode && pack.script == language.script
        }
        return candidates.first { Locale.Language(identifier: $0).region == language.region }
            ?? candidates.first ?? english.rawValue
    }

    static func resolved(_ stored: String) -> AppLanguage {
        AppLanguage(rawValue: stored) ?? .system
    }
}
