import XCTest
import UIKit
import CompanionCore
import SwiftUI
@testable import StartupBot

final class AnimalGalleryTests: XCTestCase {
    @MainActor
    func testChiefAvatarIsStableScopedAndEditableOnlyWithinItsAccount() throws {
        let suite = "qa.chief-avatar." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = ChiefAvatarPreferences(defaults: defaults)
        let a = Connection(id: "account-a", name: "A", host: "example.invalid", port: 443,
                           serverEnvironmentId: "startupbot-mobile:https://example.invalid")
        let b = Connection(id: "account-b", name: "B", host: "example.invalid", port: 443,
                           serverEnvironmentId: "startupbot-mobile:https://example.invalid")
        let first = ChiefAvatarIdentity(connection: a.forNewPairing(), botID: "chief")
        let again = ChiefAvatarIdentity(connection: a.forNewPairing(), botID: "chief")
        let other = ChiefAvatarIdentity(connection: b, botID: "chief")
        let differentAgent = ChiefAvatarIdentity(connection: a, botID: "other-chief")
        XCTAssertEqual(first, again)
        XCTAssertEqual(first.defaultBody, again.defaultBody)
        XCTAssertTrue(AnimalCatalog.ids.contains(first.defaultBody))
        XCTAssertNotEqual(first.preferenceKey, other.preferenceKey)
        XCTAssertNotEqual(first.botKey, differentAgent.botKey)
        XCTAssertNil(store.choice(for: first))
        store.choose("animal-cat-2", for: first)
        XCTAssertEqual(ChiefAvatarPreferences(defaults: defaults).choice(for: again), "animal-cat-2")
        XCTAssertNil(store.choice(for: other))
        XCTAssertNil(store.choice(for: differentAgent))
        store.choose("../other", for: first)
        XCTAssertEqual(store.choice(for: first), "animal-cat-2")
        store.choose("animal-dog", for: other)
        store.chooseHome("JP:gassho", for: a)
        store.chooseHome("bad:upload", for: a)
        XCTAssertEqual(ChiefAvatarPreferences(defaults: defaults).home(for: a), "JP:gassho")
        XCTAssertEqual(store.home(for: b) ?? "JP:machiya", "JP:machiya")
        store.chooseHome("", for: a)
        XCTAssertEqual(ChiefAvatarPreferences(defaults: defaults).home(for: a) ?? "JP:machiya", "")
        store.forget(a)
        XCTAssertNil(store.home(for: a))
        XCTAssertNil(store.choice(for: first))
        XCTAssertEqual(store.choice(for: other), "animal-dog")
    }

    @MainActor
    func testNativeTabAvatarHasOriginalImagePixelsAndCustomImageCrop() throws {
        var images = Set<Data>()
        for body in ChiefAvatarIdentity.defaultPool {
            let style = AgentAvatarStyle(crop: .mascot, url: nil, body: body, color: "blue")
            let image = try XCTUnwrap(ChiefTabAvatarRenderer.mascot(style))
            XCTAssertEqual(image.size.width, ChiefTabAvatarRenderer.size)
            XCTAssertEqual(image.size.height, ChiefTabAvatarRenderer.size)
            XCTAssertEqual(image.renderingMode, .alwaysOriginal)
            images.insert(try XCTUnwrap(image.pngData()))
        }
        XCTAssertGreaterThan(images.count, 1)
        let photo = UIGraphicsImageRenderer(size: CGSize(width: 50, height: 80)).image { ctx in
            UIColor.red.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 50, height: 80))
        }
        let data = try XCTUnwrap(photo.pngData())
        let circle = try XCTUnwrap(ChiefTabAvatarRenderer.attachment(data, crop: .circle))
        let square = try XCTUnwrap(ChiefTabAvatarRenderer.attachment(data, crop: .square))
        XCTAssertEqual(circle.renderingMode, .alwaysOriginal)
        XCTAssertNotEqual(circle.pngData(), square.pngData())
        XCTAssertNil(ChiefTabAvatarRenderer.attachment(data, crop: .mascot))
        XCTAssertNil(ChiefTabAvatarRenderer.attachment(Data([0, 1, 2]), crop: .circle))
    }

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

    func testAnimalSearchByActiveLanguage() throws {
        let url = try XCTUnwrap(Bundle.main.url(forResource: "words", withExtension: "json", subdirectory: "animal-library"))
        let raw = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let aliases = try XCTUnwrap(raw["aliases"] as? [String: [String: [String]]])
        XCTAssertEqual(AnimalCatalog.languages.count, 69)
        let animals = Set(AnimalCatalog.items.map(\.key))
        for tag in AnimalCatalog.languages {
            let locale = Locale(identifier: tag)
            XCTAssertEqual(AnimalCatalog.code(locale), tag)
            for field in ["title", "random", "close", "search", "clear", "empty"] {
                XCTAssertFalse(AnimalCatalog.text(field, locale).isEmpty)
            }
            for key in animals {
                let name = AnimalCatalog.name(key, locale)
                let expected = ["animal-" + key, "animal-" + key + "-2", "animal-" + key + "-3"]
                for query in [name] + (aliases[tag]?[key] ?? []) {
                    XCTAssertEqual(AnimalCatalog.matches(query, locale: locale).map(\.id), expected, tag + " / " + query)
                }
            }
        }
        for (tag, query) in [("de-DE", "Schlange"), ("vi-VN", " RAN "), ("zh-Hant-HK", "蛇"), ("tr", "YILAN"), ("ar", "ثعبان")] {
            XCTAssertEqual(AnimalCatalog.matches(query, locale: Locale(identifier: tag)).map(\.id),
                           ["animal-snake", "animal-snake-2", "animal-snake-3"])
        }
        XCTAssertEqual(AnimalCatalog.variants(of: "animal-snake-2").count, 3)
        XCTAssertEqual(Set(AnimalCatalog.variants(of: "animal-owl").map { AnimalCatalog.hue($0.id) }).count, 3)
    }

    func testGalleryIsBundledAndSearchable() {
        XCTAssertEqual(AnimalCatalog.ids.count, 300)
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
