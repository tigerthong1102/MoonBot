import CoreGraphics
import Foundation

struct RegionalHomeDesign: Decodable, Identifiable, Hashable {
    struct Layer: Decodable, Hashable {
        let role: String
        let path: String
    }
    struct Colors: Decodable, Hashable {
        let stroke: String
        let roof: String
        let wall: String
        let accent: String
    }
    struct Appearance: Decodable, Hashable {
        let light: Colors
        let dark: Colors
    }

    let region: String
    let variant: String
    let name: String
    let paths: [Layer]
    let reference: String
    let inspiration: String
    let colors: Appearance

    var id: String { region + ":" + variant }
}

struct RegionalHomeCatalog: Decodable {
    let version: Int
    let viewBox: Int
    let defaultRegion: String
    let designs: [RegionalHomeDesign]

    static let automatic = ""
    static let neutralRegion = "001"
    static let regionKey = "companion.prefs.homeIconRegion"
    static let variantKey = "companion.prefs.homeIconVariant"
    static let seedKey = "companion.prefs.homeIconSeed.v2"

    static let fallbackDesign = RegionalHomeDesign(
        region: neutralRegion, variant: "classic", name: "Classic home",
        paths: [
            .init(role: "wall", path: "M 7 14 L 25 14 L 25 27 L 7 27 Z"),
            .init(role: "roof", path: "M 3 15 L 16 4 L 29 15 Z"),
            .init(role: "accent", path: "M 13 27 L 13 19 L 19 19 L 19 27 Z")
        ], reference: "", inspiration: "Neutral dwelling",
        colors: .init(light: .init(stroke: "243D54", roof: "5197E6", wall: "E6F0FC", accent: "7295B7"),
                      dark: .init(stroke: "D5E4F5", roof: "367ABC", wall: "294258", accent: "345D7B")))

    static func decode(_ data: Data) -> Self? {
        guard let catalog = try? JSONDecoder().decode(Self.self, from: data),
              catalog.version == 2, catalog.viewBox == 32,
              catalog.defaultRegion == neutralRegion, catalog.designs.count == 208,
              Set(catalog.designs.map(\.id)).count == 208,
              Set(catalog.designs.map(\.paths)).count == 208 else { return nil }
        let groups = Dictionary(grouping: catalog.designs, by: \.region)
        guard groups.count == 70, groups[neutralRegion]?.count == 1,
              groups.allSatisfy({ region, choices in
                  region == neutralRegion || (choices.count == 3 &&
                    region.utf8.count == 2 && region.utf8.allSatisfy { (65...90).contains($0) })
              }),
              catalog.designs.allSatisfy({ design in
                  !design.variant.isEmpty && design.variant.utf8.count <= 40 &&
                  design.variant.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 } &&
                  !design.name.isEmpty && !design.inspiration.isEmpty &&
                  (design.region == neutralRegion || design.reference.hasPrefix("https://")) &&
                  design.paths.count <= 16 && !design.paths.isEmpty &&
                  design.paths.allSatisfy { ["wall", "roof", "accent", "line", "trim"].contains($0.role) &&
                      RegionalHomeVector.path($0.path) != nil } &&
                  [design.colors.light, design.colors.dark].allSatisfy { colors in
                      [colors.stroke, colors.roof, colors.wall, colors.accent].allSatisfy { RegionalHomeVector.color($0) != nil }
                  }
              }) else { return nil }
        return catalog
    }

    static let bundled: Self = {
        guard let url = Bundle.main.url(forResource: "RegionalHomeCatalog", withExtension: "json"),
              let data = try? Data(contentsOf: url), let catalog = decode(data) else {
            return Self(version: 2, viewBox: 32, defaultRegion: neutralRegion,
                        designs: [fallbackDesign])
        }
        return catalog
    }()

    // One random installation-local seed. Persist it before using, so re-render,
    // relaunch, logout and locale changes do not reshuffle a region’s default.
    // Neither location nor user/account identifiers are used or transmitted.
    static func stableSeed(defaults: UserDefaults) -> String {
        if let existing = defaults.string(forKey: seedKey), UUID(uuidString: existing) != nil { return existing }
        let seed = UUID().uuidString
        defaults.set(seed, forKey: seedKey)
        return seed
    }

    static let installationSeed = stableSeed(defaults: .standard)

    var regions: [String] {
        // Preserve deterministic catalog ordering independent of dictionary order.
        var seen = Set<String>()
        return designs.map(\.region).filter { seen.insert($0).inserted }
    }

    func resolvedRegion(override: String, deviceRegion: String?) -> String {
        let requested = override.isEmpty ? deviceRegion : override
        let normalized = requested?.uppercased() ?? Self.neutralRegion
        return designs.contains { $0.region == normalized } ? normalized : Self.neutralRegion
    }

    func choices(for region: String) -> [RegionalHomeDesign] {
        designs.filter { $0.region == region }
    }

    func design(override: String, deviceRegion: String?, variant: String = "",
                seed: String = installationSeed) -> RegionalHomeDesign {
        let region = resolvedRegion(override: override, deviceRegion: deviceRegion)
        let options = choices(for: region)
        if let exact = options.first(where: { $0.id == variant }) { return exact }
        guard !options.isEmpty else { return Self.fallbackDesign }
        // FNV-1a over the seed and resolved region; unlike Swift Hasher this is
        // stable across process launches. It is not used as a security primitive.
        let index = (seed + ":" + region).utf8.reduce(UInt64(14695981039346656037)) {
            ($0 ^ UInt64($1)) &* 1099511628211
        } % UInt64(options.count)
        return options[Int(index)]
    }
}

enum RegionalHomeVector {
    static let size: CGFloat = 32

    private static let paletteColorSpace = CGColorSpace(name: CGColorSpace.sRGB)

    static func color(_ hex: String) -> CGColor? {
        // Catalog hex values are sRGB, not Core Graphics' Generic RGB profile.
        guard hex.utf8.count == 6, let value = UInt32(hex, radix: 16),
              let space = paletteColorSpace else { return nil }
        return CGColor(colorSpace: space, components: [
            CGFloat((value >> 16) & 255) / 255, CGFloat((value >> 8) & 255) / 255,
            CGFloat(value & 255) / 255, 1
        ])
    }

    /// The catalog uses a small bounded path grammar: no scripts, remote URLs,
    /// fonts or arbitrary SVG parsing. Coordinates are absolute in a 32-unit box.
    static func path(_ encoded: String) -> CGPath? {
        let tokens = encoded.split(whereSeparator: { $0.isWhitespace })
        guard !tokens.isEmpty, tokens.count <= 250 else { return nil }
        let result = CGMutablePath()
        var i = 0
        var started = false
        func number() -> CGFloat? {
            guard i < tokens.count, let n = Double(tokens[i]), n.isFinite, (0...32).contains(n) else { return nil }
            i += 1
            return CGFloat(n)
        }
        func point() -> CGPoint? {
            guard let x = number(), let y = number() else { return nil }
            return CGPoint(x: x, y: y)
        }
        while i < tokens.count {
            let command = tokens[i]
            i += 1
            switch command {
            case "M":
                guard let p = point() else { return nil }
                result.move(to: p)
                started = true
            case "L":
                guard started, let p = point() else { return nil }
                result.addLine(to: p)
            case "Q":
                guard started, let control = point(), let end = point() else { return nil }
                result.addQuadCurve(to: end, control: control)
            case "C":
                guard started, let a = point(), let b = point(), let end = point() else { return nil }
                result.addCurve(to: end, control1: a, control2: b)
            case "Z":
                guard started else { return nil }
                result.closeSubpath()
            default: return nil
            }
        }
        return started && !result.isEmpty ? result : nil
    }

    /// Context has a top-left origin and positive y down, as in UIKit.
    static func draw(_ design: RegionalHomeDesign, colors: RegionalHomeDesign.Colors,
                     in rect: CGRect, context: CGContext) {
        guard let stroke = color(colors.stroke), let roof = color(colors.roof), let wall = color(colors.wall), let accent = color(colors.accent) else { return }
        context.saveGState()
        defer { context.restoreGState() }
        let scale = min(rect.width, rect.height) / size
        context.translateBy(x: rect.midX - size * scale / 2, y: rect.midY - size * scale / 2)
        context.scaleBy(x: scale, y: scale)
        context.setLineJoin(.round)
        context.setLineCap(.round)
        context.setLineWidth(1.65)
        context.setStrokeColor(stroke)
        for layer in design.paths {
            guard let shape = path(layer.path) else { continue }
            context.addPath(shape)
            switch layer.role {
            case "wall":
                context.setFillColor(wall)
                context.drawPath(using: .fillStroke)
            case "roof":
                context.setFillColor(roof)
                context.drawPath(using: .fillStroke)
            case "accent":
                context.setFillColor(accent)
                context.drawPath(using: .fillStroke)
            case "trim":
                context.setFillColor(wall)
                context.setLineWidth(1.3)
                context.drawPath(using: .fillStroke)
                context.setLineWidth(1.65)
            default:
                context.setLineWidth(1.2)
                context.strokePath()
                context.setLineWidth(1.65)
            }
        }
    }

    static func drawLink(in rect: CGRect, context: CGContext, stroke: CGColor) {
        let encoded = "M 13 22 L 10 25 Q 6 29 3 25 Q 0 22 4 18 L 10 12 Q 14 8 18 12 M 19 10 L 22 7 Q 26 3 29 7 Q 32 10 28 14 L 22 20 Q 18 24 14 20 M 11 21 L 21 11"
        guard let link = path(encoded) else { return }
        context.saveGState()
        defer { context.restoreGState() }
        let scale = min(rect.width, rect.height) / size
        context.translateBy(x: rect.midX - size * scale / 2, y: rect.midY - size * scale / 2)
        context.scaleBy(x: scale, y: scale)
        context.setStrokeColor(stroke)
        context.setLineWidth(2.6)
        context.setLineJoin(.round)
        context.setLineCap(.round)
        context.addPath(link)
        context.strokePath()
    }
}
