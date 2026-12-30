import Foundation
import CoreGraphics
import WebKit
import OSLog

@MainActor
private enum PDFSandboxGate {
    private static var busy = false
    private static var poisoned = false
    private static var waiters: [(UUID, CheckedContinuation<Void, Error>)] = []

    static func acquire() async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                if Task.isCancelled { continuation.resume(throwing: CancellationError()) }
                else if poisoned { continuation.resume(throwing: MobilePDFPage.Problem.limit) }
                else if !busy { busy = true; continuation.resume() }
                else { waiters.append((id, continuation)) }
            }
        } onCancel: {
            Task { @MainActor in
                if let index = waiters.firstIndex(where: { $0.0 == id }) {
                    waiters.remove(at: index).1.resume(throwing: CancellationError())
                }
            }
        }
    }

    static func release() {
        if poisoned {
            busy = false
            let blocked = waiters; waiters.removeAll()
            for (_, waiter) in blocked { waiter.resume(throwing: MobilePDFPage.Problem.limit) }
        } else if waiters.isEmpty { busy = false }
        else { waiters.removeFirst().1.resume() }
    }

    static func poison() { poisoned = true }
}

struct PDFHostStartup {
    let deadline: ContinuousClock.Instant
    private(set) var recoveryAt: ContinuousClock.Instant?

    init(now: ContinuousClock.Instant) {
        deadline = now.advanced(by: .seconds(120))
        recoveryAt = now.advanced(by: .seconds(60))
    }

    mutating func committed(at now: ContinuousClock.Instant) {
        guard recoveryAt != nil else { return }
        let next = now.advanced(by: .seconds(60))
        recoveryAt = next < deadline ? next : nil
    }

    mutating func claimRecovery(at now: ContinuousClock.Instant) -> Bool {
        guard let recoveryAt, now >= recoveryAt, now < deadline else { return false }
        self.recoveryAt = nil
        return true
    }
}

// Each operation has its own WebKit worker. The PDF engine is a WebAssembly
// module with a hard 128 MiB linear-memory maximum, not an in-process PDF parser.
@MainActor
final class PDFSandboxRunner: NSObject, WKURLSchemeHandler, WKNavigationDelegate, WKScriptMessageHandler {
    struct Output {
        let count: Int
        let text: String?
        let image: CGImage?
    }
    private let data: Data
    private let page: Int?
    private var web: WKWebView?
    private var pending: CheckedContinuation<Output, Error>?
    private var timer: Task<Void, Never>?
    private var deadline: ContinuousClock.Instant?
    private var startup: PDFHostStartup?
    private var recovery: Task<Void, Never>?
    private var stopTimer: Task<Void, Never>?
    private var finishing = false
    private enum Phase: String { case loading, startingWorker, processing }
    private var phase = Phase.loading
    private var pixels = Data()

    private init(data: Data, page: Int?) { self.data = data; self.page = page }

    static func execute(data: Data, page: Int?) async throws -> Output {
        try await PDFSandboxGate.acquire()
        defer { PDFSandboxGate.release() }
        try Task.checkCancellation()
        let run = PDFSandboxRunner(data: data, page: page)
        return try await run.start()
    }

    private func start() async throws -> Output {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                guard !Task.isCancelled else { continuation.resume(throwing: CancellationError()); return }
                pending = continuation
                let startup = PDFHostStartup(now: .now)
                self.startup = startup
                armTimer(until: startup.deadline)
                scheduleRecovery()
                loadHost()
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.finish(.failure(CancellationError())) }
        }
    }

    private func loadHost() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        // The parser view is deliberately detached. Keep its worker
        // schedulable until completion or the existing hard deadline.
        if #available(macOS 14.0, iOS 17.0, *) {
            config.preferences.inactiveSchedulingPolicy = .none
        }
        config.setURLSchemeHandler(self, forURLScheme: "startupbotpdf")
        config.userContentController.add(self, name: "result")
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        web = view
        guard checkDeadline() else { return }
        view.load(URLRequest(url: URL(string: "startupbotpdf://bundle/index.html")!))
    }

    private func scheduleRecovery() {
        recovery?.cancel()
        guard let next = startup?.recoveryAt else { return }
        recovery = Task { [weak self] in
            try? await Task.sleep(until: next, clock: .continuous)
            guard !Task.isCancelled else { return }
            self?.recoverStalledHost()
        }
    }

    // Until didFinish, the host has neither a worker nor document bytes.
    // Both views share one startup deadline. Never replay a PDF.
    private func recoverStalledHost() {
        guard pending != nil, !finishing, phase == .loading, checkDeadline(),
              startup?.claimRecovery(at: .now) == true else { return }
        discardHost()
        Logger(subsystem: "ai.startupbot.ios", category: "PDF").notice("Replacing stalled PDF host")
        loadHost()
    }

    private func armTimer(until limit: ContinuousClock.Instant) {
        timer?.cancel()
        deadline = limit
        timer = Task { [weak self] in
            try? await Task.sleep(until: limit, clock: .continuous)
            guard !Task.isCancelled else { return }
            self?.expire()
        }
    }

    private func expire() {
        guard pending != nil, !finishing else { return }
        Logger(subsystem: "ai.startupbot.ios", category: "PDF").error("PDF deadline reached during \(self.phase.rawValue, privacy: .public)")
        finish(.failure(MobilePDFPage.Problem.limit))
    }

    private func checkDeadline() -> Bool {
        guard let deadline, ContinuousClock.now < deadline else {
            expire(); return false
        }
        return true
    }

    private func finish(_ result: Result<Output, Error>) {
        guard pending != nil, !finishing else { return }
        finishing = true
        timer?.cancel(); timer = nil
        guard phase != .loading, let view = web else { complete(result); return }
        // Do not start another parser until WebKit confirms the worker was
        // terminated. If the page cannot acknowledge termination, fail closed.
        stopTimer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            guard !Task.isCancelled, let self, self.pending != nil else { return }
            PDFSandboxGate.poison()
            self.complete(result)
        }
        view.evaluateJavaScript("window.stop()") { [weak self] _, error in
            guard let self, self.pending != nil else { return }
            if error != nil { PDFSandboxGate.poison() }
            self.complete(result)
        }
    }

    private func complete(_ result: Result<Output, Error>) {
        guard let continuation = pending else { return }
        pending = nil
        stopTimer?.cancel(); stopTimer = nil
        discardHost()
        continuation.resume(with: result)
    }

    private func discardHost() {
        recovery?.cancel(); recovery = nil
        guard let view = web else { return }
        web = nil
        view.navigationDelegate = nil
        view.configuration.userContentController.removeScriptMessageHandler(forName: "result")
        view.stopLoading()
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard webView === web, phase == .loading, !finishing else { return }
        startup?.committed(at: .now)
        scheduleRecovery()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard pending != nil, !finishing, webView === web, phase == .loading else { return }
        guard checkDeadline() else { return }
        recovery?.cancel(); recovery = nil
        startup = nil
        phase = .startingWorker
        webView.evaluateJavaScript("window.prepare()") { [weak self] _, error in
            if error != nil { self?.finish(.failure(MobilePDFPage.Problem.invalid)) }
        }
    }

    private func dispatchPDF(_ view: WKWebView) {
        let object: [String: Any] = ["pdf": data.base64EncodedString(), "page": page as Any? ?? NSNull()]
        guard let json = try? JSONSerialization.data(withJSONObject: object),
              let argument = String(data: json, encoding: .utf8) else {
            finish(.failure(MobilePDFPage.Problem.invalid)); return
        }
        phase = .processing
        armTimer(until: .now.advanced(by: .seconds(20)))
        view.evaluateJavaScript("window.run(\(argument))") { [weak self] _, error in
            if error != nil { self?.finish(.failure(MobilePDFPage.Problem.invalid)) }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard pending != nil, !finishing, let view = web,
              message.webView === view, message.frameInfo.isMainFrame else { return }
        guard checkDeadline() else { return }
        guard let payload = message.body as? [String: Any] else {
            finish(.failure(MobilePDFPage.Problem.invalid)); return
        }
        if payload["ready"] != nil {
            guard phase == .startingWorker, payload.count == 1, payload["ready"] as? Bool == true else {
                finish(.failure(MobilePDFPage.Problem.invalid)); return
            }
            dispatchPDF(view)
            return
        }
        if let error = payload["error"] as? String {
            let issue: MobilePDFPage.Problem = error == "limit" ? .limit : (error == "unsupportedPage" ? .unsupportedPage : .invalid)
            finish(.failure(issue)); return
        }
        guard phase == .processing else {
            finish(.failure(MobilePDFPage.Problem.invalid)); return
        }
        if let encoded = payload["pixels"] as? String {
            guard page != nil, payload["offset"] as? Int == pixels.count,
                  encoded.utf8.count <= 256 * 1024,
                  let chunk = Data(base64Encoded: encoded), !chunk.isEmpty,
                  chunk.count <= 192 * 1024, chunk.count.isMultiple(of: 4),
                  pixels.count + chunk.count <= 3072 * 3072 * 4 else {
                finish(.failure(MobilePDFPage.Problem.invalid)); return
            }
            pixels.append(chunk)
            return
        }
        guard let count = payload["count"] as? Int, (1...50).contains(count) else {
            finish(.failure(MobilePDFPage.Problem.invalid)); return
        }
        guard page != nil else { finish(.success(Output(count: count, text: nil, image: nil))); return }
        guard let text = payload["text"] as? String, !text.isEmpty, text.utf8.count <= 8192,
              !text.contains("\u{fffd}"), text.unicodeScalars.allSatisfy({ scalar in
                  (!CharacterSet.controlCharacters.contains(scalar) || [9, 10, 13].contains(scalar.value)) &&
                  !(0x202a...0x202e).contains(scalar.value) && !(0x2066...0x2069).contains(scalar.value)
              }),
              let width = payload["width"] as? Int, let height = payload["height"] as? Int,
              (1...3072).contains(width), (1...3072).contains(height),
              pixels.count == width * height * 4,
              let provider = CGDataProvider(data: pixels as CFData),
              let image = CGImage(width: width, height: height, bitsPerComponent: 8,
                                  bitsPerPixel: 32, bytesPerRow: width * 4,
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: [.byteOrder32Little, CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue)],
                                  provider: provider, decode: nil, shouldInterpolate: false,
                                  intent: .defaultIntent) else {
            finish(.failure(MobilePDFPage.Problem.invalid)); return
        }
        finish(.success(Output(count: count, text: text, image: image)))
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard webView === web else { return }
        finish(.failure(MobilePDFPage.Problem.invalid))
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard webView === web else { return }
        finish(.failure(MobilePDFPage.Problem.invalid))
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // A terminated WebContent process has no surviving parser worker.
        guard webView === web, pending != nil else { return }
        finishing = true
        timer?.cancel(); timer = nil
        complete(.failure(MobilePDFPage.Problem.limit))
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        decisionHandler(webView === web && url?.scheme == "startupbotpdf" && url?.host == "bundle" ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard webView === web, let url = urlSchemeTask.request.url, url.scheme == "startupbotpdf", url.host == "bundle",
              ["index.html", "host.js", "worker.js", "pdfium.js", "pdfium.wasm"].contains(url.lastPathComponent),
              url.path == "/" + url.lastPathComponent,
              let resource = Bundle.module.url(forResource: url.lastPathComponent, withExtension: nil, subdirectory: "PdfSandbox"),
              let bytes = try? Data(contentsOf: resource, options: .mappedIfSafe) else {
            urlSchemeTask.didFailWithError(MobilePDFPage.Problem.invalid); return
        }
        let mime = url.pathExtension == "html" ? "text/html" : (url.pathExtension == "wasm" ? "application/wasm" : "text/javascript")
        // WebKit exposes a plain URLResponse on a custom scheme as status zero to Fetch.
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [
            "Content-Type": mime, "Content-Length": String(bytes.count)
        ]) else {
            urlSchemeTask.didFailWithError(MobilePDFPage.Problem.invalid); return
        }
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(bytes)
        urlSchemeTask.didFinish()
    }
    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) { }
}
