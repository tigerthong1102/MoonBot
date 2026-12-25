import CoreGraphics
import Foundation

struct RegionalHomeDesign: Decodable, Identifiable, Hashable {
    struct Layer: Decodable, Hashable {
        let role: String
        let path: String
    }

    let region: String
    let name: String
    let paths: [Layer]
    let reference: String
    let inspiration: String

    var id: String { region }
}

struct RegionalHomePalette: Decodable, Identifiable, Hashable {
    struct Colors: Decodable, Hashable {
        let stroke: String
        let roof: String
        let wall: String
    }
    let id: String
    let light: Colors
    let dark: Colors
}

struct RegionalHomeCatalog: Decodable {
    let version: Int
    let viewBox: Int
    let defaultRegion: String
    let designs: [RegionalHomeDesign]
    let paletteTokens: [RegionalHomePalette]

    static let automatic = ""
    static let neutralRegion = "001"
    static let defaultPalette = "ocean"
    static let regionKey = "companion.prefs.homeIconRegion"
    static let paletteKey = "companion.prefs.homeIconPalette"

    static let fallbackDesign = RegionalHomeDesign(
        region: neutralRegion, name: "Classic home",
        paths: [
            .init(role: "wall", path: "M 7 14 L 25 14 L 25 27 L 7 27 Z"),
            .init(role: "roof", path: "M 3 15 L 16 4 L 29 15 Z"),
            .init(role: "door", path: "M 13 27 L 13 19 L 19 19 L 19 27 Z")
        ], reference: "", inspiration: "Neutral dwelling")
    static let fallbackPalette = RegionalHomePalette(id: defaultPalette,
        light: .init(stroke: "243D54", roof: "5197E6", wall: "E6F0FC"),
        dark: .init(stroke: "D5E4F5", roof: "367ABC", wall: "294258"))

    static func decode(_ data: Data) -> Self? {
        guard let catalog = try? JSONDecoder().decode(Self.self, from: data),
              catalog.version == 1, catalog.viewBox == 32,
              catalog.defaultRegion == neutralRegion,
              catalog.designs.count == 70, catalog.paletteTokens.count == 3,
              Set(catalog.designs.map(\.region)).count == 70,
              Set(catalog.designs.map(\.paths)).count == 70,
              catalog.designs.contains(where: { $0.region == neutralRegion }),
              Set(catalog.paletteTokens.map(\.id)) == ["ocean", "clay", "jade"],
              catalog.designs.allSatisfy({ design in
                  (design.region == neutralRegion ||
                   (design.region.count == 2 && design.region.utf8.allSatisfy { (65...90).contains($0) })) &&
                  design.paths.count <= 12 && !design.paths.isEmpty &&
                  design.paths.allSatisfy { ["wall", "roof", "door", "line", "highlight"].contains($0.role) &&
                      RegionalHomeVector.path($0.path) != nil }
              }),
              catalog.paletteTokens.allSatisfy({ palette in
                  [palette.light, palette.dark].allSatisfy { colors in
                      [colors.stroke, colors.roof, colors.wall].allSatisfy { RegionalHomeVector.color($0) != nil }
                  }
              }) else { return nil }
        return catalog
    }

    static let bundled: Self = {
        guard let url = Bundle.main.url(forResource: "RegionalHomeCatalog", withExtension: "json"),
              let data = try? Data(contentsOf: url), let catalog = decode(data) else {
            return Self(version: 1, viewBox: 32, defaultRegion: neutralRegion,
                        designs: [fallbackDesign], paletteTokens: [fallbackPalette])
        }
        return catalog
    }()

    func design(override: String, deviceRegion: String?) -> RegionalHomeDesign {
        let requested = override.isEmpty ? deviceRegion : override
        // Device region is a locale formatting preference, never a language,
        // inferred nationality, GPS position, IP address or account attribute.
        let region = requested?.uppercased() ?? Self.neutralRegion
        return designs.first { $0.region == region } ??
               designs.first { $0.region == Self.neutralRegion } ?? Self.fallbackDesign
    }

    func palette(_ id: String) -> RegionalHomePalette {
        paletteTokens.first { $0.id == id } ??
        paletteTokens.first { $0.id == Self.defaultPalette } ?? Self.fallbackPalette
    }
}

enum RegionalHomeVector {
    static let size: CGFloat = 32

    static func color(_ hex: String) -> CGColor? {
        guard hex.utf8.count == 6, let value = UInt32(hex, radix: 16) else { return nil }
        return CGColor(red: CGFloat((value >> 16) & 255) / 255,
                       green: CGFloat((value >> 8) & 255) / 255,
                       blue: CGFloat(value & 255) / 255, alpha: 1)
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
    static func draw(_ design: RegionalHomeDesign, colors: RegionalHomePalette.Colors,
                     in rect: CGRect, context: CGContext) {
        guard let stroke = color(colors.stroke), let roof = color(colors.roof), let wall = color(colors.wall) else { return }
        context.saveGState()
        defer { context.restoreGState() }
        let scale = min(rect.width, rect.height) / size
        context.translateBy(x: rect.midX - size * scale / 2, y: rect.midY - size * scale / 2)
        context.scaleBy(x: scale, y: scale)
        context.setLineJoin(.round)
        context.setLineCap(.round)
        context.setLineWidth(1.9)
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
            case "door":
                context.setFillColor(stroke)
                context.drawPath(using: .fillStroke)
            case "highlight":
                context.setStrokeColor(wall)
                context.setLineWidth(1)
                context.strokePath()
                context.setStrokeColor(stroke)
                context.setLineWidth(1.9)
            default:
                context.setLineWidth(1.5)
                context.strokePath()
                context.setLineWidth(1.9)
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
