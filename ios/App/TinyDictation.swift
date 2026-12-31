import AVFoundation
import CryptoKit
import Foundation
import WebKit

private struct TinyCatalog: Decodable {
    struct Route: Decodable { let model, language, label: String }
    struct Model: Decodable { let bytes: Int; let sha256: String }
    let revision: String
    let models: [String: Model]
    let routes: [String: Route]
    let system: [String: String]
}

private enum TinyFailure: Error { case unavailable, overloaded }

private enum TinyFiles {
    static func asset(_ name: String) throws -> Data {
        guard let url = Bundle.main.url(forResource: name, withExtension: nil, subdirectory: "tinyasr") else {
            throw TinyFailure.unavailable
        }
        return try Data(contentsOf: url, options: .mappedIfSafe)
    }

    static func model(_ name: String, catalog: TinyCatalog) async throws -> Data {
        guard let spec = catalog.models[name],
              let url = URL(string: "https://raw.githubusercontent.com/dkaraush/tinyasr/\(catalog.revision)/models/\(name).tzf.gz")
        else { throw TinyFailure.unavailable }
        func checked(_ file: URL) throws -> Data {
            guard try file.resourceValues(forKeys: [.fileSizeKey]).fileSize == spec.bytes else {
                throw TinyFailure.unavailable
            }
            let data = try Data(contentsOf: file, options: .mappedIfSafe)
            let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
            guard digest == spec.sha256 else { throw TinyFailure.unavailable }
            return data
        }
        let folder = URL.cachesDirectory.appending(path: "TinyASR", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let cached = folder.appending(path: spec.sha256)
        if let bytes = try? checked(cached) { return bytes }
        try Task.checkCancellation()
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForResource = 90
        let client = URLSession(configuration: config)
        defer { client.invalidateAndCancel() }
        let (file, response) = try await client.download(from: url)
        defer { try? FileManager.default.removeItem(at: file) }
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.url == url else {
            throw TinyFailure.unavailable
        }
        let bytes = try checked(file)
        try Task.checkCancellation()
        try bytes.write(to: cached, options: .atomic)
        return bytes
    }
}

@MainActor
final class TinyDictation {
    static let preference = "startupbot.dictation.tiny"
    static let languagePreference = preference + ".language"
    static var deviceLanguage: String {
        Locale.preferredLanguages.first ?? AppLanguage.currentLocale.identifier
    }
    static let languages: [(key: String, label: String)] = {
        guard let bytes = try? TinyFiles.asset("tinyasr-catalog.json"),
              let catalog = try? JSONDecoder().decode(TinyCatalog.self, from: bytes) else { return [] }
        let local = catalog.routes.map { (key: $0.key, label: $0.value.label) }
        let fallback = catalog.system.map { (key: $0.key, label: $0.value + " · Apple Speech") }
        return local.sorted { $0.key < $1.key } + fallback.sorted { $0.key < $1.key }
    }()

    static func selectedTag(device: String, choice: String?) -> String {
        guard let choice, languages.contains(where: { $0.key == choice }) else { return device }
        return choice
    }

    static func systemTag(_ tag: String) -> String {
        switch tag {
        case "ar-x-gulf": "ar-AE"
        case "ar-x-levant": "ar-LB"
        case "uz-x-ru": "uz-UZ"
        case "ja-hira", "ja-kana": "ja-JP"
        default: tag
        }
    }

    private let page: WKWebView
    private let frames = AsyncThrowingStream<Data, Error>.makeStream(bufferingPolicy: .bufferingOldest(96))
    private var consumer: Task<Void, Never>?

    private init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        page = WKWebView(frame: .zero, configuration: config)
    }

    static func prepare(tag: String) async throws -> TinyDictation {
        let device = TinyDictation()
        guard let source = String(data: try TinyFiles.asset("engine.js"), encoding: .utf8),
              tag.range(of: "^[a-zA-Z0-9_-]+$", options: .regularExpression) != nil else {
            throw TinyFailure.unavailable
        }
        let catalog = try JSONDecoder().decode(TinyCatalog.self, from: TinyFiles.asset("tinyasr-catalog.json"))
        let key = try await device.evaluate(source + "\nTinyASR.route('\(tag)')")
        guard let route = catalog.routes[key] else { throw TinyFailure.unavailable }
        let blob = try await TinyFiles.model(route.model, catalog: catalog)
        for (index, file) in [try TinyFiles.asset("tinyasr.wasm"), try TinyFiles.asset("vad.bin"), blob].enumerated() {
            let size = 512 * 1024
            for start in stride(from: 0, to: file.count, by: size) {
                let part = file[start..<min(start + size, file.count)].base64EncodedString()
                _ = try await device.evaluate("TinyASR.part(\(index),\(file.count),\(start),'\(part)');'ok'")
            }
        }
        _ = try await device.evaluate("TinyASR.start('\(route.language)');'ok'")
        for _ in 0..<200 {
            switch try await device.evaluate("TinyASR.status()") {
            case "ready": return device
            case "loading": try await Task.sleep(for: .milliseconds(50))
            default: throw TinyFailure.unavailable
            }
        }
        throw TinyFailure.unavailable
    }

    private func evaluate(_ script: String) async throws -> String {
        try Task.checkCancellation()
        guard let value = try await page.evaluateJavaScript(script) as? String else { throw TinyFailure.unavailable }
        try Task.checkCancellation()
        return value
    }

    static func caption(tag: String, pcm: Data) async throws -> String {
        let tiny = try await prepare(tag: tag)
        defer { tiny.cancel() }
        var partial = ""
        for index in stride(from: pcm.startIndex, to: pcm.endIndex, by: 32_768) {
            let frame = pcm[index..<min(index + 32_768, pcm.endIndex)]
            let text = try await tiny.evaluate("TinyASR.audio('\(frame.base64EncodedString())')")
            if !text.isEmpty { partial = text }
        }
        let final = try await tiny.evaluate("TinyASR.finish()")
        return final.isEmpty ? partial : final
    }

    nonisolated static func installTap(on node: AVAudioInputNode, format: AVAudioFormat,
                                       queue: AsyncThrowingStream<Data, Error>.Continuation) throws {
        guard let output = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000,
                                         channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: format, to: output) else { throw TinyFailure.unavailable }
        node.installTap(onBus: 0, bufferSize: 2048, format: format) { input, _ in
            guard let buffer = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: 16384) else {
                queue.finish(throwing: TinyFailure.unavailable)
                return
            }
            var consumed = false
            let status = converter.convert(to: buffer, error: nil) { _, state in
                if consumed { state.pointee = .noDataNow; return nil }
                consumed = true
                state.pointee = .haveData
                return input
            }
            guard status != .error, let samples = buffer.int16ChannelData else {
                queue.finish(throwing: TinyFailure.unavailable)
                return
            }
            if buffer.frameLength > 0,
               case .dropped = queue.yield(Data(bytes: samples[0], count: 2 * Int(buffer.frameLength))) {
                queue.finish(throwing: TinyFailure.overloaded)
            }
        }
    }

    func capture(_ node: AVAudioInputNode, format: AVAudioFormat,
                 receive: @escaping @MainActor (String?, Bool) -> Void) throws {
        try Self.installTap(on: node, format: format, queue: frames.continuation)
        consumer = Task { [weak self, stream = frames.stream] in
            do {
                for try await frame in stream {
                    guard let self else { return }
                    let text = try await evaluate("TinyASR.audio('\(frame.base64EncodedString())')")
                    if !text.isEmpty { receive(text, false) }
                }
                guard let self else { return }
                receive(try await evaluate("TinyASR.finish()"), true)
            } catch {
                if !Task.isCancelled { receive(nil, true) }
            }
        }
    }

    func finish() { frames.continuation.finish() }
    func cancel() {
        consumer?.cancel()
        frames.continuation.finish()
        page.stopLoading()
    }
}
