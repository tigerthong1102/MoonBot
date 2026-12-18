import XCTest
import UIKit
import SwiftUI
@testable import StartupBot

final class AnimalGalleryTests: XCTestCase {
    @MainActor
    func testAnimalAvatarRendersVisiblePixelsAtProfileAndListSizes() throws {
        for points in [28, 44, 52, 112] {
            var renders = Set<Data>()
            for id in ["animal-cat-2", "animal-snake-2", "animal-rabbit-3"] {
                let view = MausAvatar(color: "blue", size: CGFloat(points), bodyId: id)
                let renderer = ImageRenderer(content: view)
                renderer.scale = 1
                let image = try XCTUnwrap(renderer.cgImage)
                XCTAssertEqual(image.width, points)
                XCTAssertEqual(image.height, points)
                let context = try XCTUnwrap(CGContext(data: nil, width: points, height: points, bitsPerComponent: 8,
                    bytesPerRow: points * 4, space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
                context.draw(image, in: CGRect(x: 0, y: 0, width: points, height: points))
                let pixels = Data(bytes: try XCTUnwrap(context.data), count: points * points * 4)
                let visible = stride(from: 3, to: pixels.count, by: 4).filter { pixels[$0] > 128 }
                XCTAssertGreaterThan(visible.count, points * points / 10, id)
                renders.insert(pixels)
            }
            XCTAssertEqual(renders.count, 3)
        }
    }

    func testGalleryIsBundledAndSearchable() {
        XCTAssertEqual(AnimalCatalog.ids.count, 132)
        XCTAssertEqual(Set(AnimalCatalog.items.map(\.key)).count, 100)
        XCTAssertEqual(AnimalCatalog.matches("THỎ").map(\.id), AnimalCatalog.matches("tho").map(\.id))
        for query in ["rabbit", "ran", "rồng", "lợn", "horse", "ngua", "mèo", "chuot", "gà", "khỉ", "兔子", "貓", "龙"] {
            XCTAssertEqual(AnimalCatalog.matches(query).count, 3, query)
        }
        XCTAssertNil(AnimalCatalog.image(for: "../other"))
        XCTAssertEqual(AnimalCatalog.title(Locale(identifier: "zh-Hant")), "吉祥物圖庫")
        for id in AnimalCatalog.ids {
            let image = AnimalCatalog.image(for: id)
            XCTAssertEqual(image?.cgImage?.width, 240, id)
            XCTAssertEqual(image?.cgImage?.height, 240, id)
        }
    }
}
