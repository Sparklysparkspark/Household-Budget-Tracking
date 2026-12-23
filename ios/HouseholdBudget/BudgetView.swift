import SwiftUI
import WebKit

/// The website's own pages (overview, charts, suggestions), shown inside the app
/// and already signed in with the app's session.
struct BudgetView: View {
    @EnvironmentObject var api: Api
    @State private var reloadToken = 0
    var body: some View {
        NavigationStack {
            Group {
                if api.demo {
                    WebPage(url: DemoBudget.siteURL, reloadToken: reloadToken, demo: true).id("demo")
                } else if api.hosted {
                    ContentUnavailableView("Your budget is on your computer", systemImage: "laptopcomputer", description: Text("With the hosted service, this phone sends receipts to your household's computer, which keeps the budget. Open the app there to see it."))
                } else if let url = api.baseURL {
                    // live when the server answers; until then (or when it can't be reached) the copy saved on this phone
                    if api.link == .online {
                        WebPage(url: url, reloadToken: reloadToken, onLoaded: { Task { await api.saveBudgetForOffline() } }, onFailed: { Task { await api.probe(force: true) } }).id(url) // another address (home <-> Tailscale): a new page
                    } else if OfflineSite.available {
                        WebPage(url: URL(string: "\(OfflineSite.scheme)://app/")!, reloadToken: reloadToken, savedAt: OfflineStore.siteSaved ?? Date()).id("saved")
                    } else if api.link == .checking {
                        ProgressView()
                    } else {
                        ContentUnavailableView("Can't reach your budget", systemImage: "wifi.slash", description: Text("Nothing is saved on this phone yet. Open this tab once at home (or on Tailscale) and your numbers are kept for when you're away."))
                    }
                } else { Text("No server address set.").foregroundStyle(.secondary) }
            }
            .safeAreaInset(edge: .top, spacing: 0) { ConnectionBanner() }
            .navigationTitle("Budget")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarLeading) { AccountMenu() }; ToolbarItem(placement: .topBarTrailing) { Button { Task { await api.probe(force: true); reloadToken += 1 } } label: { Image(systemName: "arrow.clockwise") }.accessibilityLabel("Reload") } }
        }
    }
}

struct WebPage: UIViewRepresentable {
    let url: URL
    var reloadToken: Int
    /// Set for the copy saved on this phone: served from it, with a note saying how old it is.
    var savedAt: Date? = nil
    /// The made-up demo budget, served from the app itself.
    var demo = false
    /// Called after the live page finishes loading.
    var onLoaded: (() -> Void)? = nil
    /// Called when the live page can't load because the server stopped answering.
    var onFailed: (() -> Void)? = nil

    func makeCoordinator() -> Coordinator { Coordinator(onLoaded: onLoaded, onFailed: onFailed) }
    final class Coordinator: NSObject, WKNavigationDelegate {
        var lastToken = 0
        let onLoaded: (() -> Void)?, onFailed: (() -> Void)?
        init(onLoaded: (() -> Void)?, onFailed: (() -> Void)?) { self.onLoaded = onLoaded; self.onFailed = onFailed }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { onLoaded?() }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
        private func failed(_ error: Error) { if (error as NSError).domain == NSURLErrorDomain, (error as NSError).code != NSURLErrorCancelled { onFailed?() } }
    }

    /// Inside the app, signing out is in the app's own Account menu, so the page's button is hidden.
    static let inApp = WKUserScript(source: "document.documentElement.classList.add('in-app');var s=document.createElement('style');s.textContent='.in-app #logoutBtn{display:none!important}';document.head.appendChild(s);", injectionTime: .atDocumentEnd, forMainFrameOnly: true)

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        if demo {
            config.setURLSchemeHandler(DemoSiteHandler(), forURLScheme: DemoBudget.scheme)
            let js = """
            (function(){var b=document.createElement('div');b.setAttribute('role','note');b.textContent='Demo: a made-up household. Changes aren\\'t saved.';
            b.style.cssText='position:sticky;top:0;z-index:9999;padding:8px 12px;background:#1d4ed8;color:#fff;font:600 13px -apple-system,sans-serif;text-align:center';
            document.body.prepend(b);})();
            """
            // the App Store screenshots are taken without the banner (the UI test passes -screenshots YES)
            if !UserDefaults.standard.bool(forKey: "screenshots") {
                config.userContentController.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
            }
            config.userContentController.addUserScript(Self.inApp)
            let web = WKWebView(frame: .zero, configuration: config)
            web.navigationDelegate = context.coordinator
            web.load(URLRequest(url: url))
            return web
        }
        config.userContentController.addUserScript(Self.inApp)
        // the saved copy: its age is shown in the banner above the page
        if savedAt != nil { config.setURLSchemeHandler(SavedSiteHandler(), forURLScheme: OfflineSite.scheme) }
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        if savedAt != nil { web.load(URLRequest(url: url)); return web }
        web.allowsBackForwardNavigationGestures = true
        web.scrollView.refreshControl = nil
        // hand the app's sign-in cookie to the web view so it opens signed in
        let store = web.configuration.websiteDataStore.httpCookieStore
        let cookies = HTTPCookieStorage.shared.cookies(for: url) ?? []
        let group = DispatchGroup()
        for c in cookies { group.enter(); store.setCookie(c) { group.leave() } }
        group.notify(queue: .main) { web.load(URLRequest(url: url)) }
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        if context.coordinator.lastToken != reloadToken {
            context.coordinator.lastToken = reloadToken
            web.reload()
        }
    }
}
