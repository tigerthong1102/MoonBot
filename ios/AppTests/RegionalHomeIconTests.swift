import XCTest
import UIKit
@testable import StartupBot

final class RegionalHomeIconTests: XCTestCase {
    func testCatalogHas69UniqueRegionalDesignsAndNeutralPlusThreePalettes() {
        let catalog = RegionalHomeCatalog.bundled
        XCTAssertEqual(catalog.designs.count, 70)
        XCTAssertEqual(Set(catalog.designs.map(\.region)).count, 70)
        XCTAssertEqual(Set(catalog.designs.map(\.paths)).count, 70)
        XCTAssertEqual(catalog.paletteTokens.map(\.id), ["ocean", "clay", "jade"])
        XCTAssertEqual(catalog.designs.filter { $0.region != "001" && $0.reference.hasPrefix("https://") }.count, 69)
        XCTAssertEqual(catalog.design(override: "", deviceRegion: "JP").region, "JP")
        XCTAssertEqual(catalog.design(override: "", deviceRegion: "th").region, "TH")
        XCTAssertEqual(catalog.design(override: "", deviceRegion: "MN").region, "MN")
        XCTAssertEqual(catalog.design(override: "VN", deviceRegion: "JP").region, "VN")
        XCTAssertEqual(catalog.design(override: "001", deviceRegion: "JP").region, "001")
        XCTAssertEqual(catalog.design(override: "", deviceRegion: nil).region, "001")
        XCTAssertEqual(catalog.design(override: "", deviceRegion: "ja-JP").region, "001",
                       "Language tags are not accepted as device region codes")
        XCTAssertEqual(catalog.design(override: "../outside", deviceRegion: "JP").region, "001")
        XCTAssertEqual(catalog.palette("missing").id, "ocean")
    }

    func testVectorGrammarIsBoundedAndAllPathsRender() {
        for design in RegionalHomeCatalog.bundled.designs {
            for layer in design.paths { XCTAssertNotNil(RegionalHomeVector.path(layer.path), design.region) }
        }
        XCTAssertNil(RegionalHomeVector.path("M 1 1 L 33 2"))
        XCTAssertNil(RegionalHomeVector.path("M 1 1 A 5 5 0 0 0 9 9"))
        XCTAssertNil(RegionalHomeVector.path("M 1 1 L nan 2"))
        XCTAssertNil(RegionalHomeVector.path("L 1 1"))
    }

    @MainActor
    func testActualNativeSizePixelsAreDistinctForAllRegionAndPaletteChoices() throws {
        let catalog = RegionalHomeCatalog.bundled
        var light = Set<Data>(), dark = Set<Data>()
        for design in catalog.designs where design.region != "001" {
            for palette in catalog.paletteTokens {
                for darkMode in [false, true] {
                    let image = RegionalHomeIconRenderer.home(design, palette: palette, dark: darkMode)
                    XCTAssertEqual(image.size, CGSize(width: 28, height: 28))
                    XCTAssertEqual(image.renderingMode, .alwaysOriginal)
                    let rendered = try XCTUnwrap(image.cgImage)
                    let pixels = try XCTUnwrap(rendered.dataProvider?.data) as Data
                    if darkMode { dark.insert(pixels) } else { light.insert(pixels) }
                }
            }
        }
        XCTAssertEqual(light.count, 207)
        XCTAssertEqual(dark.count, 207)
        XCTAssertEqual(RegionalHomeIconRenderer.link.renderingMode, .alwaysTemplate)
        XCTAssertEqual(RegionalHomeIconRenderer.link.size, CGSize(width: 28, height: 28))
    }

    func testContrastOfSharedPaletteOutlinesAndDoorAgainstWall() throws {
        func luminance(_ color: CGColor) throws -> Double {
            let rgb = try XCTUnwrap(color.converted(to: CGColorSpace(name: CGColorSpace.sRGB)!,
                                                    intent: .defaultIntent, options: nil)?.components)
            return zip(rgb.prefix(3), [0.2126, 0.7152, 0.0722]).reduce(0) { sum, item in
                let c = Double(item.0)
                return sum + (c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)) * item.1
            }
        }
        func ratio(_ a: Double, _ b: Double) -> Double { (max(a,b) + 0.05) / (min(a,b) + 0.05) }
        for palette in RegionalHomeCatalog.bundled.paletteTokens {
            for darkMode in [false, true] {
                let colors = darkMode ? palette.dark : palette.light
                let stroke = try luminance(XCTUnwrap(RegionalHomeVector.color(colors.stroke)))
                let wall = try luminance(XCTUnwrap(RegionalHomeVector.color(colors.wall)))
                let backdrop = darkMode ? 0.02 : 0.97
                XCTAssertGreaterThanOrEqual(ratio(stroke, backdrop), 4.5, palette.id)
                XCTAssertGreaterThanOrEqual(ratio(stroke, wall), 4.5, palette.id)
            }
        }
    }
}
