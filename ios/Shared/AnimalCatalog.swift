import Foundation

struct AnimalIcon: Decodable, Identifiable {
    let id: String
    let key: String
    let vi: String
    let en: String
    let zh: String
    let tw: String
    let aliases: String

    func label(_ locale: Locale) -> String {
        let suffix = id.hasSuffix("-2") ? " 2" : id.hasSuffix("-3") ? " 3" : ""
        return AnimalCatalog.localized(locale, vi, en, zh, tw) + suffix
    }

    var keywords: String { AnimalCatalog.clean([vi, en, zh, tw, key, aliases].joined(separator: " ")) }
}

enum AnimalCatalog {
    private struct Manifest: Decodable { let animals: [AnimalIcon] }

    static func localized(_ locale: Locale, _ vi: String, _ en: String, _ zh: String, _ tw: String) -> String {
        switch locale.language.languageCode?.identifier {
        case "vi": return vi
        case "zh": return locale.language.script?.identifier == "Hant" ? tw : zh
        default: return en
        }
    }
    static func title(_ locale: Locale) -> String {
        localized(locale, "Kho linh vật", "Animal gallery", "吉祥物", "吉祥物")
    }
    static let items: [AnimalIcon] = {
        guard let url = Bundle.main.url(forResource: "catalog", withExtension: "json", subdirectory: "animals"),
              let bytes = try? Data(contentsOf: url),
              let catalog = try? JSONDecoder().decode(Manifest.self, from: bytes) else { return [] }
        return catalog.animals
    }()
    static let ids = Set(items.map(\.id))

    static func clean(_ s: String) -> String {
        s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            .folding(options: .diacriticInsensitive, locale: Locale(identifier: "vi"))
            .replacingOccurrences(of: "đ", with: "d")
    }
    static func matches(_ q: String) -> [AnimalIcon] {
        let term = clean(q)
        if term.isEmpty { return items }
        let names = items.filter { [$0.vi, $0.en, $0.zh, $0.tw, $0.key].map(clean).contains(term) }
        if !names.isEmpty { return names }
        let exact = items.filter { (" " + $0.keywords + " ").contains(" " + term + " ") }
        return exact.isEmpty ? items.filter { $0.keywords.contains(term) } : exact
    }
}
