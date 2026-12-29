import Foundation
import UIKit

struct AnimalIcon: Decodable, Identifiable {
    let id: String
    let key: String

    func label(_ locale: Locale) -> String {
        let name = AnimalCatalog.name(key, locale)
        return name + (id.hasSuffix("-2") ? " 2" : id.hasSuffix("-3") ? " 3" : "")
    }
}

enum AnimalCatalog {
    private struct Manifest: Decodable { let animals: [AnimalIcon] }
    private struct Words: Decodable {
        let names: [String: [String: String]]
        let aliases: [String: [String: [String]]]
        let ui: [String: [String: String]]
    }
    private static func read<T: Decodable>(_ type: T.Type, _ file: String, in folder: String) -> T? {
        guard let url = Bundle.main.url(forResource: file, withExtension: "json", subdirectory: folder),
              let bytes = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(type, from: bytes)
    }

    private static let words = read(Words.self, "words", in: "animal-library") ?? Words(names: [:], aliases: [:], ui: [:])
    static var languages: Set<String> { Set(words.names.keys) }
    static func code(_ locale: Locale) -> String {
        let tag = locale.language.languageCode?.identifier ?? "en"
        if tag == "zh", locale.language.script?.identifier == "Hant" { return "zh-tw" }
        return ["pt": "pt-br", "in": "id", "iw": "he", "tl": "fil", "no": "nb"][tag] ?? tag
    }
    static func name(_ key: String, _ locale: Locale) -> String {
        words.names[code(locale)]?[key] ?? words.names["en"]?[key] ?? key
    }
    static func text(_ key: String, _ locale: Locale) -> String {
        words.ui[code(locale)]?[key] ?? words.ui["en"]?[key] ?? key
    }
    static func title(_ locale: Locale) -> String { text("title", locale) }

    private static let originals = read(Manifest.self, "catalog", in: "animals")?.animals ?? []
    private static let files = Set(originals.map(\.id))
    private static let base = originals.filter { $0.id == "animal-" + $0.key }
    static let items = base.flatMap { item in
        ["", "-2", "-3"].map { AnimalIcon(id: item.id + $0, key: item.key) }
    }
    private static let byID = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
    static let ids = Set(byID.keys)
    static func variants(of id: String) -> [AnimalIcon] {
        guard let key = byID[id]?.key else { return [] }
        return items.filter { $0.key == key }
    }

    // Prefer an independently illustrated pose. For single-pose art use a display-only colour rotation.
    static func hue(_ id: String) -> Double {
        guard ids.contains(id), !files.contains(id) else { return 0 }
        return id.hasSuffix("-2") ? 110 : -110
    }
    private static let cache: NSCache<NSString, UIImage> = {
        let images = NSCache<NSString, UIImage>()
        images.countLimit = 32
        return images
    }()
    static func image(for id: String) -> UIImage? {
        guard let item = byID[id] else { return nil }
        let file = files.contains(id) ? id : "animal-" + item.key
        if let cached = cache.object(forKey: file as NSString) { return cached }
        guard let url = Bundle.main.url(forResource: file, withExtension: "png", subdirectory: "animals"),
              let image = UIImage(contentsOfFile: url.path) else { return nil }
        cache.setObject(image, forKey: file as NSString)
        return image
    }

    static func clean(_ value: String) -> String {
        // Strip only the combining accents shared with Android and web. Preserve vowel signs in other scripts.
        let folded = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().decomposedStringWithCanonicalMapping
        let scalars = folded.unicodeScalars.filter { !(0x300...0x36f).contains($0.value) }
        return String(scalars).precomposedStringWithCanonicalMapping
            .replacingOccurrences(of: "đ", with: "d").replacingOccurrences(of: "ı", with: "i")
            .replacingOccurrences(of: "’", with: "'").replacingOccurrences(of: "‘", with: "'")
    }
    private typealias Index = [String: Set<String>]
    private struct Search {
        var literal: [String: Index] = [:]
        var folded: [String: Index] = [:]
        var all: Index = [:]

        init() {
            for (lang, names) in words.names {
                for (key, name) in names {
                    for value in [name] + (words.aliases[lang]?[key] ?? []) {
                        let term = clean(value)
                        literal[lang, default: [:]][value.lowercased(), default: []].insert(key)
                        folded[lang, default: [:]][term, default: []].insert(key)
                        all[term, default: []].insert(key)
                    }
                }
            }
        }
    }
    private static let search = Search()
    static func batchMascot(_ name: String) -> String? {
        let term = clean(name)
        let keys = (search.folded["vi"]?[term] ?? []).union(search.folded["en"]?[term] ?? [])
        guard keys.count == 1, let key = keys.first, ids.contains("animal-" + key) else { return nil }
        return "animal-" + key
    }

    static func matches(_ query: String, locale: Locale = .current) -> [AnimalIcon] {
        let term = clean(query)
        if term.isEmpty { return items }
        let lang = code(locale)
        let literal = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let local = search.folded[lang] ?? search.folded["en"] ?? [:]
        var matches = search.literal[lang]?[literal] ?? local[term] ?? search.all[term] ?? []
        if matches.isEmpty {
            for (word, keys) in local where word.contains(term) { matches.formUnion(keys) }
        }
        if matches.isEmpty {
            for (word, keys) in search.all where word.contains(term) { matches.formUnion(keys) }
        }
        return items.filter { matches.contains($0.key) }
    }
}
