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

    static func loadingHost(at now: ContinuousClock.Instant) -> Self {
        Self(now: now, initialRecoveryDelay: .seconds(45))
    }

    init(now: ContinuousClock.Instant, initialRecoveryDelay: Duration = .seconds(60)) {
        deadline = now.advanced(by: .seconds(120))
        recoveryAt = now.advanced(by: initialRecoveryDelay)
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
    private var startup: PDFHostStartup?
    private var startupWatch: Task<Void, Never>?
    private var deadline: ContinuousClock.Instant?
    private var stopTimer: Task<Void, Never>?
    private var finishing = false
    private enum Phase: String { case loading, startingWorker, processing }
    private var phase = Phase.loading
    private static let entry = URL(string: "startupbotpdf://bundle/index.html")!
    private let logger = Logger(subsystem: "ai.startupbot.ios", category: "PDF")
    private var operation: String { page == nil ? "open" : "preview" }
    private var loadStage = "requested"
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
                guard let file = Bundle.module.url(forResource: "host.js", withExtension: nil, subdirectory: "PdfSandbox"),
                      let host = try? String(contentsOf: file, encoding: .utf8), !host.isEmpty else {
                    finish(.failure(MobilePDFPage.Problem.invalid)); return
                }
                let startup = PDFHostStartup.loadingHost(at: .now)
                self.startup = startup
                armTimer(until: startup.deadline)
                loadHost(host)
                // Only replace an inert page. No worker, PDF bytes or independent second deadline.
                guard pending != nil, phase == .loading else { return }
                startupWatch = Task { [weak self] in
                    while let next = self?.startup?.recoveryAt {
                        do { try await Task.sleep(until: next, clock: .continuous) } catch { return }
                        guard !Task.isCancelled, let self, self.pending != nil, !self.finishing,
                              self.phase == .loading, self.checkDeadline() else { return }
                        guard self.startup?.claimRecovery(at: .now) == true else { continue }
                        self.logger.notice("Replacing stalled PDF host during \(self.operation, privacy: .public) at \(self.loadStage, privacy: .public)")
                        self.detach()
                        self.loadHost(host)
                        return
                    }
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.finish(.failure(CancellationError())) }
        }
    }

    private func loadHost(_ source: String) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        if #available(macOS 14.0, iOS 17.0, *) {
            config.preferences.inactiveSchedulingPolicy = .none
        }
        config.setURLSchemeHandler(self, forURLScheme: "startupbotpdf")
        config.userContentController.add(self, name: "result")
        config.userContentController.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentEnd,
                                                               forMainFrameOnly: true))
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        web = view
        loadStage = "requested"
        guard checkDeadline() else { return }
        guard view.load(URLRequest(url: Self.entry)) != nil else {
            finish(.failure(MobilePDFPage.Problem.invalid)); return
        }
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
        logger.error("PDF deadline reached during \(self.operation, privacy: .public) at \(self.phase.rawValue, privacy: .public) / \(self.loadStage, privacy: .public)")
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
        startupWatch?.cancel(); startupWatch = nil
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
        startupWatch?.cancel(); startupWatch = nil
        startup = nil
        detach()
        continuation.resume(with: result)
    }

    private func detach() {
        guard let view = web else { return }
        web = nil
        view.navigationDelegate = nil
        view.configuration.userContentController.removeScriptMessageHandler(forName: "result")
        view.stopLoading()
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard webView === web, phase == .loading, !finishing else { return }
        loadStage = "committed"
        startup?.committed(at: .now)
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
        if payload["hostReady"] != nil {
            guard phase == .loading, payload.count == 1, payload["hostReady"] as? Bool == true,
                  message.frameInfo.request.url == Self.entry else {
                finish(.failure(MobilePDFPage.Problem.invalid)); return
            }
            startupWatch?.cancel(); startupWatch = nil
            startup = nil
            phase = .startingWorker
            loadStage = "hostReady"
            view.evaluateJavaScript("window.prepare()") { [weak self] _, error in
                if error != nil { self?.finish(.failure(MobilePDFPage.Problem.invalid)) }
            }
            return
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
        decisionHandler(webView === web && phase == .loading && navigationAction.request.url == Self.entry ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard webView === web, let url = urlSchemeTask.request.url, url.scheme == "startupbotpdf", url.host == "bundle",
              ["index.html", "worker.js", "pdfium.js", "pdfium.wasm"].contains(url.lastPathComponent),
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
        if url == Self.entry { loadStage = "served" }
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(bytes)
        urlSchemeTask.didFinish()
    }
    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) { }
}
