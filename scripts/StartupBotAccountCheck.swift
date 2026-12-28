import AppKit
import WebKit

// Only the issuer's verification page is loaded. The helper never receives an
// account identifier, sign-in credential, device grant or browser session.
@MainActor
final class AccountCheck: NSObject, WKNavigationDelegate {
    private static let page = URL(string: "https://startupbot-accounts.startupbot-pilot-038904.workers.dev/account/mobile-check")!
    private var webView: WKWebView?
    private var monitor: Task<Void, Never>?

    func start() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 360, height: 130), configuration: config)
        webView = view
        view.navigationDelegate = self
        view.load(URLRequest(url: Self.page, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20))
        DispatchQueue.main.asyncAfter(deadline: .now() + 25) { exit(1) }
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let target = action.targetFrame else {
            decisionHandler(.cancel)
            return
        }
        let widget = !target.isMainFrame && (["about:blank", "about:srcdoc"].contains(url.absoluteString)
            || (url.scheme == "https" && url.host == "challenges.cloudflare.com" && url.port == nil
                && url.user == nil && url.password == nil))
        decisionHandler((target.isMainFrame && url == Self.page) || widget ? .allow : .cancel)
    }

    func webView(_ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        if response.isForMainFrame && (response.response.url != Self.page ||
            (response.response as? HTTPURLResponse)?.statusCode != 200 || response.response.mimeType != "text/html") {
            decisionHandler(.cancel)
            exit(1)
        }
        decisionHandler(.allow)
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        exit(1)
    }
    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { exit(1) }
    func webViewWebContentProcessDidTerminate(_ view: WKWebView) { exit(1) }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        monitor?.cancel()
        monitor = Task { @MainActor in
            while !Task.isCancelled && view.url == Self.page {
                do { try await Task.sleep(nanoseconds: 500_000_000) } catch { return }
                let value = try? await view.evaluateJavaScript("window.accountCheckFailed ? false : (window.accountCheck || '')")
                guard !Task.isCancelled, view.url == Self.page else { return }
                guard let proof = value as? String, proof.utf8.count <= 2048,
                      proof.utf8.allSatisfy({ (33...126).contains($0) }) else { exit(1) }
                if proof.isEmpty { continue }
                FileHandle.standardOutput.write(Data(proof.utf8))
                exit(0)
            }
        }
    }
}

guard CommandLine.arguments.count == 1, isatty(STDOUT_FILENO) == 0 else { exit(1) }
let application = NSApplication.shared
application.setActivationPolicy(.prohibited)
let check = AccountCheck()
check.start()
application.run()
