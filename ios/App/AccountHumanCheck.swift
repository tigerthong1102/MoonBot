import CompanionCore
import SwiftUI
import WebKit

/// Only the anti-bot challenge runs in WebKit. Credentials live in native fields.
struct AccountHumanCheck: UIViewRepresentable {
    @Binding var answer: String
    @Binding var failed: Bool

    final class Coordinator: NSObject, WKNavigationDelegate {
        let view: AccountHumanCheck
        var monitor: Task<Void, Never>?
        init(_ view: AccountHumanCheck) { self.view = view }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url, let target = action.targetFrame else { decisionHandler(.cancel); return }
            let child = !target.isMainFrame && (["about:blank", "about:srcdoc"].contains(url.absoluteString)
                || (url.scheme == "https" && url.host == "challenges.cloudflare.com" && url.port == nil))
            decisionHandler((target.isMainFrame && url == NativeAccountLogin.checkURL) || child ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            if response.isForMainFrame && (response.response.url != NativeAccountLogin.checkURL ||
                (response.response as? HTTPURLResponse)?.statusCode != 200) {
                view.failed = true
                decisionHandler(.cancel)
            } else { decisionHandler(.allow) }
        }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { view.failed = true }
        }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            monitor?.cancel()
            monitor = Task { @MainActor [weak self, weak webView] in
                for _ in 0..<50 {
                    do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
                    guard let self, let webView, webView.url == NativeAccountLogin.checkURL else { return }
                    let value = try? await webView.evaluateJavaScript(
                        "window.accountCheckFailed ? false : (window.accountCheck || '')"
                    )
                    guard !Task.isCancelled, webView.url == NativeAccountLogin.checkURL else { return }
                    guard let answer = value as? String, answer.utf8.count <= 2048,
                          answer.utf8.allSatisfy({ (33...126).contains($0) }) else {
                        self.view.failed = true
                        return
                    }
                    if answer.isEmpty { continue }
                    self.view.answer = answer
                    return
                }
                self?.view.failed = true
            }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.load(URLRequest(url: NativeAccountLogin.checkURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20))
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.monitor?.cancel()
        view.navigationDelegate = nil
        view.stopLoading()
    }
}

extension NativeAccountLogin.Failure {
    var message: String {
        switch self {

        case .credentials:
            AppLanguage.message(LocalizedStringResource("Check your email and password.", table: "StartupBotMobile"))
        case .code:
            AppLanguage.message(MobileAuthFailure.unverifiedCode.loginMessage)
        case .limited:
            AppLanguage.message(MobileAuthFailure.rateLimited.loginMessage)
        case .expired:
            AppLanguage.message(LocalizedStringResource("This device code is no longer valid. Start sign-in again.", table: "StartupBotMobile"))
        default:
            AppLanguage.message(MobileAuthFailure.unavailable.loginMessage)
        }
    }
}
