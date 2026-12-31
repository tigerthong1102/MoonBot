import Combine
import Network
import SwiftUI
import UIKit
import WebKit

@MainActor
final class InboxTransferRecovery: NSObject, WKNavigationDelegate {
    private var page: WKWebView?
    private var checking = false
    private var address: URL?

    func start() {
        guard !checking, page == nil, let origin = PersonalInboxView.origin else { return }
        checking = true
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { [weak self] cookies in
            guard let self else { return }
            self.checking = false
            guard cookies.contains(where: { $0.name == "__Host-inbox-pending" && $0.domain == origin.host }),
                  let url = URL(string: "/?resumeUploads=1", relativeTo: origin)?.absoluteURL else { return }
            let view = WKWebView(frame: .zero)
            self.address = url
            self.page = view
            view.navigationDelegate = self
            view.load(URLRequest(url: url))
            Task { @MainActor [weak self, weak view] in
                try? await Task.sleep(for: .seconds(600))
                if let view { self?.finish(view) }
            }
        }
    }

    private func finish(_ webView: WKWebView) {
        guard page === webView else { return }
        webView.navigationDelegate = nil
        webView.stopLoading()
        page = nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let initial = action.targetFrame?.isMainFrame == true && action.request.url == address
        decisionHandler(initial ? .allow : .cancel)
        if !initial { finish(webView) }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        finish(webView)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        finish(webView)
    }
}

struct PersonalInboxView: View {
    static let origin: URL? = {
        guard let setting = Bundle.main.object(forInfoDictionaryKey: "StartupBotInboxOrigin") as? String,
              let url = URL(string: setting), url.scheme == "https", url.host != nil,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.isEmpty || url.path == "/" else { return nil }
        return url
    }()

    let origin: URL
    var isVisible = true
    @State private var attempt = 0
    @State private var canRetryAutomatically = true

    var body: some View {
        InboxAttempt(origin: origin, isVisible: isVisible, canRetryAutomatically: canRetryAutomatically) { automatic in
            canRetryAutomatically = !automatic
            attempt += 1
        }.id(attempt)
    }
}

private struct InboxOpening: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Messages").font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                .padding(.bottom, 68)
            ForEach([142, 182, 114], id: \.self) { width in
                HStack(spacing: 13) {
                    Circle().frame(width: 42, height: 42)
                    Capsule().frame(maxWidth: CGFloat(width), maxHeight: 10)
                }
                .foregroundStyle(.primary.opacity(0.05))
                .frame(height: 70)
                .accessibilityHidden(true)
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

private struct InboxAttempt: View {
    let origin: URL
    let isVisible: Bool
    let canRetryAutomatically: Bool
    let retry: (Bool) -> Void
    @State private var ready = false
    @State private var failed = false

    var body: some View {
        if failed && !ready && canRetryAutomatically {
            InboxOpening().task {
                try? await Task.sleep(for: .milliseconds(800))
                if !Task.isCancelled { retry(true) }
            }
        } else if failed {
            ContentUnavailableView {
                Label("Couldn't load", systemImage: "bubble.left.and.bubble.right")
            } actions: {
                Button("Retry") { retry(false) }.buttonStyle(.borderedProminent).controlSize(.large)
                    .accessibilityIdentifier("retry-personal-inbox")
            }
            .task {
                guard !ready else { return }
                var offline = false
                for await path in NWPathMonitor() {
                    guard !Task.isCancelled else { return }
                    if path.status == .satisfied && offline { retry(false); return }
                    offline = path.status != .satisfied
                }
            }
        } else {
            InboxWebPage(origin: origin, isVisible: isVisible && ready) { loaded in
                if loaded { ready = true } else { failed = true }
            }
            .opacity(ready ? 1 : 0)
            .allowsHitTesting(ready)
            .accessibilityHidden(!ready)
            .overlay { if !ready { InboxOpening() } }
            .task(id: ready) {
                guard !ready else { return }
                try? await Task.sleep(for: .seconds(18))
                if !Task.isCancelled && !ready { failed = true }
            }
        }
    }
}

enum InboxVoiceVisibility {
    case active, permission, covered

    func microphone(scene: UIScene.ActivationState?, pageReady: Bool) -> SpeechDictation.Readiness {
        guard self != .covered, scene == .foregroundActive || scene == .foregroundInactive else { return .cancelled }
        return self == .active && scene == .foregroundActive && pageReady ? .ready : .waiting
    }

    static func resolve(visible: Bool, phase: ScenePhase, requestingPermission: Bool) -> Self {
        guard visible else { return .covered }
        if phase == .active { return .active }
        return phase == .inactive && requestingPermission ? .permission : .covered
    }
}

struct InboxWebPage: UIViewRepresentable {
    @Environment(\.scenePhase) private var scenePhase
    let origin: URL
    let isVisible: Bool
    let completion: (Bool) -> Void
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var typeSize
    @AppStorage("reading.width") private var width = ReadingWidth.standard
    @AppStorage("reading.paper") private var paper = ChatPaper.standard

    func makeCoordinator() -> Coordinator { Coordinator(origin: origin, completion: completion) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.userContentController.addUserScript(WKUserScript(
            source: "window.startupbotInboxCovered = true", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        configuration.userContentController.add(context.coordinator, name: "startupbotInboxPush")
        configuration.userContentController.add(context.coordinator, name: "startupbotVoice")
        configuration.userContentController.add(context.coordinator, name: "startupbotVoiceCaption")
        let view = WKWebView(frame: .zero, configuration: configuration)
        let skin = CompanionAppearance.inboxSkin(for: colorScheme)
        view.overrideUserInterfaceStyle = colorScheme == .dark ? .dark : .light
        context.coordinator.setSkin(skin)
        if paper != .standard {
            view.isOpaque = false
            view.backgroundColor = .clear
            view.scrollView.backgroundColor = .clear
        }
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        context.coordinator.view = view
        var address = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        address.queryItems = [
            URLQueryItem(name: "mobile", value: "ios"),
            URLQueryItem(name: "lang", value: locale.identifier),
            URLQueryItem(name: "skin", value: skin),
            URLQueryItem(name: "readingSize", value: ReadingSize.web(typeSize)),
            URLQueryItem(name: "readingWidth", value: width.rawValue),
            URLQueryItem(name: "readingPaper", value: paper == .standard ? "" : "on"),
        ]
        view.load(URLRequest(url: address.url!))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.setVisible(isVisible, phase: scenePhase)
        view.overrideUserInterfaceStyle = colorScheme == .dark ? .dark : .light
        context.coordinator.setSkin(CompanionAppearance.inboxSkin(for: colorScheme))
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.view = nil
        coordinator.readinessCheck = nil
        view.navigationDelegate = nil
        coordinator.cancelDownloads()
        coordinator.stop()
        view.configuration.userContentController.removeScriptMessageHandler(forName: "startupbotInboxPush")
        view.configuration.userContentController.removeScriptMessageHandler(forName: "startupbotVoice")
        view.configuration.userContentController.removeScriptMessageHandler(forName: "startupbotVoiceCaption")
        view.stopLoading()
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
        weak var view: WKWebView?
        private let origin: URL
        private let dictation = SpeechDictation()
        private let caption = InboxVoiceCaption()
        private var subscription: AnyCancellable?
        private var token: String?
        private var recordingPrompt: String?
        private var started = false
        private var listeningReported = false
        private var last = ""
        private var downloads: [ObjectIdentifier: URL] = [:]
        private var pendingDownloads: [ObjectIdentifier: WKDownload] = [:]

        var readinessCheck: UUID?
        private var skin: String?
        private var visibility = InboxVoiceVisibility.covered
        private var visibilityUpdate = UUID()
        private var pageReady = false
        private var visible: Bool { visibility == .active }

        func setVisible(_ showing: Bool, phase: ScenePhase) {
            let next = InboxVoiceVisibility.resolve(
                visible: showing, phase: phase,
                requestingPermission: dictation.requestingPermission || caption.requestingPermission || recordingPrompt != nil
            )
            guard visibility != next else { return }
            visibility = next
            if !visible {
                if next == .covered { stop() }
                cancelDownloads()
            }
            applyVisibility()
        }

        func cancelDownloads() {
            let pending = pendingDownloads
            pendingDownloads.removeAll()
            for (id, download) in pending {
                let folder = downloads.removeValue(forKey: id)?.deletingLastPathComponent()
                download.cancel { _ in
                    if let folder { try? FileManager.default.removeItem(at: folder) }
                }
            }
        }

        private func applyVisibility() {
            let update = UUID()
            visibilityUpdate = update
            pageReady = false
            guard let view, trusted(view.url) else { return }
            if visibility == .permission {
                view.evaluateJavaScript("window.startupbotInboxCovered = true")
                return
            }
            let covered = visible ? "false" : "true"
            view.evaluateJavaScript("window.startupbotInboxCovered = \(covered); window.dispatchEvent(new Event('startupbot-inbox-visibility'))") { [weak self] _, error in
                guard let self, visibilityUpdate == update, visible else { return }
                pageReady = error == nil
            }
        }

        func setSkin(_ value: String) {
            guard skin != value, ["daylight", "midnight"].contains(value) else { return }
            skin = value
            applySkin()
        }

        private func applySkin() {
            guard let skin, let view, trusted(view.url) else { return }
            // Both values are fixed internal constants; never interpolate page/user text.
            view.evaluateJavaScript(skin == "midnight"
                ? "document.documentElement.dataset.skin='midnight'"
                : "document.documentElement.dataset.skin='daylight'")
        }
        let completion: (Bool) -> Void

        init(origin: URL, completion: @escaping (Bool) -> Void) {
            self.completion = completion
            self.origin = origin
            super.init()
        }

        private func trusted(_ url: URL?) -> Bool {
            url?.scheme == "https" && url?.host == origin.host && (url?.port ?? 443) == (origin.port ?? 443)
                && url?.user == nil && url?.password == nil
        }

        private func trustedDownload(_ url: URL?) -> Bool {
            if trusted(url) { return true }
            guard let url, url.scheme == "blob",
                  let source = URL(string: String(url.absoluteString.dropFirst(5))),
                  trusted(source), source.query == nil, source.fragment == nil else { return false }
            return UUID(uuidString: String(source.path.dropFirst())) != nil
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.name == "startupbotInboxPush", message.frameInfo.isMainFrame,
               trusted(message.frameInfo.request.url), trusted(view?.url), let user = message.body as? String {
                InboxDelivery.shared.refresh(account: user)
                return
            }
            guard message.frameInfo.isMainFrame, trusted(message.frameInfo.request.url), trusted(view?.url), view?.window != nil,
                  let command = message.body as? [String: String], let id = command["id"], UUID(uuidString: id) != nil else { return }
            if message.name == "startupbotVoice", command["action"] == "recordPrompt" {
                if visible && token == nil { recordingPrompt = id }
                return
            }
            if message.name == "startupbotVoice", command["action"] == "recordPromptEnded" {
                if recordingPrompt == id { recordingPrompt = nil }
                return
            }
            let ending = token == id && (command["action"] == "cancel" || command["action"] == "finish")
            guard visible || (visibility == .permission && ending) else { return }
            switch command["action"] {
            case "caption" where token == nil && message.name == "startupbotVoiceCaption":
                token = id
                let accepted = caption.start(language: TinyDictation.deviceLanguage, pcm: command["pcm"] ?? "") { [weak self] text in
                    guard let self, token == id else { return }
                    caption.stop()
                    token = nil
                    guard trusted(view?.url), view?.window != nil else { return }
                    send(text.map { ["id": id, "text": $0] } ?? ["id": id, "status": "failed"])
                }
                if !accepted {
                    token = nil
                    send(["id": id, "status": "unavailable"])
                }
            case "start" where token == nil:
                token = id
                started = false
                listeningReported = false
                last = ""
                send(["phaseFor": id, "phase": "preparing"])
                dictation.toggle(capturing: "") { [weak self] in
                    guard let self, token == id, trusted(view?.url) else { return .cancelled }
                    return visibility.microphone(scene: view?.window?.windowScene?.activationState, pageReady: pageReady)
                }
                subscription = dictation.$transcript.combineLatest(dictation.$isStarting, dictation.$isListening, dictation.$error)
                    .receive(on: RunLoop.main)
                    .sink { [weak self] text, starting, listening, error in
                        self?.update(id: id, text: text, starting: starting, listening: listening, failed: error != nil)
                    }
            case "finish" where token == id:
                if dictation.isListening { dictation.finish() }
                else {
                    stop()
                    send(["id": id, "status": "done"])
                }
            case "cancel" where token == id:
                stop()
            default: break
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard action.targetFrame?.isMainFrame == true else { decisionHandler(.cancel); return }
            if action.shouldPerformDownload && action.sourceFrame.isMainFrame && trusted(action.sourceFrame.request.url) {
                decisionHandler(visible && trustedDownload(action.request.url) ? .download : .cancel)
                return
            }
            decisionHandler(trusted(action.request.url) ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            readinessCheck = nil
            cancelDownloads()
            stop()
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { completion(false) }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { completion(false) }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { completion(false) }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard trusted(webView.url) else { completion(false); return }
            applyVisibility()
            applySkin()
            // A successful HTTP response may still have an empty body or a missing script.
            let id = UUID()
            readinessCheck = id
            let script = """
            const panels = ['inbox', 'signin', 'twin-username-setup', 'startup-retry']
              .map(id => document.getElementById(id)).filter(Boolean);
            if (!panels.length) return false;
            if (panels.some(panel => !panel.hidden)) return true;
            return new Promise(resolve => {
              const observer = new MutationObserver(() => {
                if (panels.some(panel => !panel.hidden)) {
                  clearTimeout(timeout);
                  observer.disconnect();
                  resolve(true);
                }
              });
              const timeout = setTimeout(() => { observer.disconnect(); resolve(false); }, 18000);
              for (const panel of panels) observer.observe(panel, { attributeFilter: ['hidden'] });
            });
            """
            webView.callAsyncJavaScript(script, in: nil, in: .page) { [weak self, weak webView] result in
                guard let self, let webView, self.view === webView, self.readinessCheck == id else { return }
                self.readinessCheck = nil
                self.completion((try? result.get() as? Bool) == true)
            }
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            guard visible, view === webView else { download.cancel { _ in }; return }
            pendingDownloads[ObjectIdentifier(download)] = download
            download.delegate = self
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                      suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
            guard visible, pendingDownloads[ObjectIdentifier(download)] === download,
                  trustedDownload(response.url) else { completionHandler(nil); return }
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            guard (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)) != nil else {
                completionHandler(nil)
                return
            }
            let basename = URL(fileURLWithPath: suggestedFilename).lastPathComponent
            let path = folder.appendingPathComponent(basename.isEmpty ? "StartupBot" : basename)
            downloads[ObjectIdentifier(download)] = path
            completionHandler(path)
        }

        func downloadDidFinish(_ download: WKDownload) {
            pendingDownloads[ObjectIdentifier(download)] = nil
            guard let path = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
            var responder: UIResponder? = view
            while let node = responder, !(node is UIViewController) { responder = node.next }
            guard visible, let controller = responder as? UIViewController, controller.presentedViewController == nil,
                  let view, view.window != nil, trusted(view.url) else {
                try? FileManager.default.removeItem(at: path.deletingLastPathComponent())
                return
            }
            let share = UIActivityViewController(activityItems: [path], applicationActivities: nil)
            share.popoverPresentationController?.sourceView = view
            share.popoverPresentationController?.sourceRect = view.bounds
            share.completionWithItemsHandler = { _, _, _, _ in
                try? FileManager.default.removeItem(at: path.deletingLastPathComponent())
            }
            controller.present(share, animated: true)
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            pendingDownloads[ObjectIdentifier(download)] = nil
            if let path = downloads.removeValue(forKey: ObjectIdentifier(download)) {
                try? FileManager.default.removeItem(at: path.deletingLastPathComponent())
            }
        }

        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                     decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            let primaryPort = origin.port == 0 ? 443 : origin.port
            let allowed = visible && frame.isMainFrame && type == .microphone && trusted(frame.request.url)
                && origin.protocol == "https" && origin.host == self.origin.host && primaryPort == (self.origin.port ?? 443)
            decisionHandler(allowed ? .prompt : .deny)
        }

        func stop() {
            recordingPrompt = nil
            token = nil
            caption.stop()
            subscription?.cancel()
            subscription = nil
            dictation.stop()
        }

        private func update(id: String, text: String, starting: Bool, listening: Bool, failed: Bool) {
            guard token == id else { return }
            let active = starting || listening
            if listening && !listeningReported {
                listeningReported = true
                send(["phaseFor": id, "phase": "listening"])
            }
            if active { started = true }
            if started && text != last && !text.isEmpty {
                last = text
                send(["id": id, "text": text])
            }
            if !active && (started || failed) {
                token = nil
                subscription?.cancel()
                subscription = nil
                send(["id": id, "status": failed ? "failed" : "done"])
            }
        }

        private func send(_ event: [String: String]) {
            guard let json = try? JSONEncoder().encode(event), let text = String(data: json, encoding: .utf8) else { return }
            view?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('startupbot-mobile-dictation', {detail: \(text)}))")
        }
    }
}
