import XCTest
import UIKit
@testable import StartupBot

final class RegionalHomeIconTests: XCTestCase {
    func testCatalogHasThreeIndependentArchitecturesForEachOf69Regions() {
        let catalog = RegionalHomeCatalog.bundled
        XCTAssertEqual(catalog.version, 2)
        XCTAssertEqual(catalog.featuredByLanguage?["en"]?.prefix(3), ["GB", "AU", "NZ"])
        XCTAssertEqual(catalog.featuredByLanguage?["en"]?.flatMap { catalog.choices(for: $0) }.count, 36)
        XCTAssertEqual(catalog.designs.count, 208)
        XCTAssertEqual(Set(catalog.designs.map(\.region)).count, 70)
        XCTAssertEqual(Set(catalog.designs.map(\.id)).count, 208)
        XCTAssertEqual(Set(catalog.designs.map(\.paths)).count, 208)
        XCTAssertEqual(catalog.choices(for: "001").count, 1)
        for region in catalog.regions where region != "001" {
            XCTAssertEqual(catalog.choices(for: region).count, 3, region)
        }
        XCTAssertEqual(catalog.designs.filter { $0.region != "001" && $0.reference.hasPrefix("https://") }.count, 207)
        XCTAssertEqual(Set(catalog.choices(for: "CN").map(\.variant)), ["forbidden-city", "siheyuan", "tulou"])
        XCTAssertEqual(Set(catalog.choices(for: "LA").map(\.variant)), ["classic", "haw-kham", "colonial"])
        XCTAssertEqual(Set(catalog.choices(for: "VN").map(\.variant)), ["indochine", "hoian", "maichau"])
    }

    func testRegionFallbackManualVariantAndStableRandomDefault() throws {
        let catalog = RegionalHomeCatalog.bundled
        let suite = "regional-home-test-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let seed = RegionalHomeCatalog.stableSeed(defaults: defaults)
        XCTAssertNotNil(UUID(uuidString: seed))
        XCTAssertEqual(RegionalHomeCatalog.stableSeed(defaults: defaults), seed)
        XCTAssertEqual(RegionalHomeCatalog.stableSeed(defaults: try XCTUnwrap(UserDefaults(suiteName: suite))), seed,
                       "a new defaults instance sees the persistent seed")
        let auto = catalog.design(override: "", deviceRegion: "JP", seed: seed)
        XCTAssertEqual(auto, catalog.design(override: "", deviceRegion: "JP", seed: seed))
        XCTAssertEqual(auto.region, "JP")
        XCTAssertEqual(catalog.design(override: "", deviceRegion: "th", seed: seed).region, "TH")
        XCTAssertEqual(catalog.design(override: "VN", deviceRegion: "JP", variant: "VN:hoian", seed: seed).id, "VN:hoian")
        XCTAssertEqual(catalog.design(override: "JP", deviceRegion: "VN", variant: "VN:hoian", seed: seed), auto)
        XCTAssertEqual(catalog.design(override: "001", deviceRegion: "JP", seed: seed).region, "001")
        XCTAssertEqual(catalog.design(override: "", deviceRegion: nil, seed: seed).region, "001")
        XCTAssertEqual(catalog.design(override: "", deviceRegion: "ja-JP", seed: seed).region, "001",
                       "Language tags are never treated as device regions")
        XCTAssertEqual(catalog.design(override: "../outside", deviceRegion: "JP", seed: seed).region, "001")
        let choices = Set((0..<60).map { catalog.design(override: "", deviceRegion: "JP", seed: "fixture-\($0)").id })
        XCTAssertEqual(choices.count, 3, "different installations can receive each style")
    }

    func testVectorGrammarIsBoundedAndAllPathsRender() {
        for design in RegionalHomeCatalog.bundled.designs {
            for layer in design.paths { XCTAssertNotNil(RegionalHomeVector.path(layer.path), design.id) }
        }
        XCTAssertNil(RegionalHomeVector.path("M 1 1 L 33 2"))
        XCTAssertNil(RegionalHomeVector.path("M 1 1 A 5 5 0 0 0 9 9"))
        XCTAssertNil(RegionalHomeVector.path("M 1 1 L nan 2"))
        XCTAssertNil(RegionalHomeVector.path("L 1 1"))
    }

    @MainActor
    func testNativePixelsDifferEvenWithIdenticalColors() throws {
        let catalog = RegionalHomeCatalog.bundled
        var light = Set<Data>(), dark = Set<Data>(), identicalPalette = Set<Data>()
        let colors = RegionalHomeDesign.Colors(stroke: "1C2432", roof: "B7B7B7", wall: "E1E1E1", accent: "808080")
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        format.opaque = false
        let size = CGSize(width: 28, height: 28)
        for design in catalog.designs where design.region != "001" {
            for darkMode in [false, true] {
                let image = RegionalHomeIconRenderer.home(design, dark: darkMode)
                XCTAssertEqual(image.size, size)
                XCTAssertEqual(image.renderingMode, .alwaysOriginal)
                let rendered = try XCTUnwrap(image.cgImage)
                let pixels = try XCTUnwrap(rendered.dataProvider?.data) as Data
                if darkMode { dark.insert(pixels) } else { light.insert(pixels) }
            }
            let image = UIGraphicsImageRenderer(size: size, format: format).image {
                RegionalHomeVector.draw(design, colors: colors, in: CGRect(origin: .zero, size: size), context: $0.cgContext)
            }
            let pixels = try XCTUnwrap(try XCTUnwrap(image.cgImage).dataProvider?.data) as Data
            identicalPalette.insert(pixels)
        }
        XCTAssertEqual(light.count, 207)
        XCTAssertEqual(dark.count, 207)
        XCTAssertEqual(identicalPalette.count, 207, "styles cannot differ merely by hue")
        XCTAssertEqual(RegionalHomeIconRenderer.link.renderingMode, .alwaysTemplate)
        XCTAssertEqual(RegionalHomeIconRenderer.link.size, size)
    }

    func testContrastForEveryRegionStyleLightAndDark() throws {
        func luminance(_ color: CGColor) throws -> Double {
            let rgb = try XCTUnwrap(color.converted(to: CGColorSpace(name: CGColorSpace.sRGB)!,
                                                    intent: .defaultIntent, options: nil)?.components)
            return zip(rgb.prefix(3), [0.2126, 0.7152, 0.0722]).reduce(0) { sum, item in
                let c = Double(item.0)
                return sum + (c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)) * item.1
            }
        }
        func ratio(_ a: Double, _ b: Double) -> Double { (max(a,b) + 0.05) / (min(a,b) + 0.05) }
        for design in RegionalHomeCatalog.bundled.designs {
            for darkMode in [false, true] {
                let colors = darkMode ? design.colors.dark : design.colors.light
                let stroke = try luminance(XCTUnwrap(RegionalHomeVector.color(colors.stroke)))
                let wall = try luminance(XCTUnwrap(RegionalHomeVector.color(colors.wall)))
                let roof = try luminance(XCTUnwrap(RegionalHomeVector.color(colors.roof)))
                let backdrop = darkMode ? 0.02 : 0.97
                XCTAssertGreaterThanOrEqual(ratio(stroke, backdrop), 4.5, design.id)
                XCTAssertGreaterThanOrEqual(ratio(stroke, wall), 4.5, design.id)
                XCTAssertGreaterThanOrEqual(ratio(stroke, roof), 3, design.id)
            }
        }
    }
}
