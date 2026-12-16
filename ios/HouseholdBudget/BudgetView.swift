import SwiftUI
import WebKit

/// The website's own pages (overview, charts, suggestions), shown inside the app
/// and already signed in with the app's session.
struct BudgetView: View {
    @EnvironmentObject var api: Api
    @State private var reloadToken = 0
    /// nil while checking; true = live from the NAS; false = the copy saved on this phone
    @State private var live: Bool?
    var body: some View {
        NavigationStack {
            Group {
                if api.demo {
                    WebPage(url: DemoBudget.siteURL, reloadToken: reloadToken, demo: true).id("demo")
                } else if let url = api.baseURL, let live {
                    if live {
                        WebPage(url: url, reloadToken: reloadToken) { Task { await api.saveBudgetForOffline() } }.id("live")
                    } else if OfflineSite.available {
                        WebPage(url: URL(string: "\(OfflineSite.scheme)://app/")!, reloadToken: reloadToken, savedAt: OfflineStore.siteSaved ?? Date()).id("saved")
                    } else {
                        ContentUnavailableView("Can't reach your budget", systemImage: "wifi.slash", description: Text("Nothing is saved on this phone yet. Open this tab once at home (or on Tailscale) and your numbers are kept for when you're away."))
                    }
                } else if api.baseURL == nil { Text("No server address set.").foregroundStyle(.secondary) }
                else { ProgressView() }
            }
            .navigationTitle("Budget")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarLeading) { AccountMenu() }; ToolbarItem(placement: .topBarTrailing) { Button { Task { await check(); reloadToken += 1 } } label: { Image(systemName: "arrow.clockwise") }.accessibilityLabel("Reload") } }
            .task { await check() }
        }
    }

    /// Live when the NAS answers; otherwise the saved copy.
    func check() async {
        await api.checkSession()
        live = !api.offline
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

    func makeCoordinator() -> Coordinator { Coordinator(onLoaded: onLoaded) }
    final class Coordinator: NSObject, WKNavigationDelegate {
        var lastToken = 0
        let onLoaded: (() -> Void)?
        init(onLoaded: (() -> Void)?) { self.onLoaded = onLoaded }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { onLoaded?() }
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
        if let savedAt {
            config.setURLSchemeHandler(SavedSiteHandler(), forURLScheme: OfflineSite.scheme)
            let when = savedAt.formatted(date: .abbreviated, time: .shortened)
            let js = """
            (function(){var b=document.createElement('div');b.textContent='Offline: your numbers as of \(when). Changes need a connection to home.';
            b.style.cssText='position:sticky;top:0;z-index:9999;padding:8px 12px;background:#5a4300;color:#fff;font:600 13px -apple-system,sans-serif;text-align:center';
            document.body.prepend(b);})();
            """
            config.userContentController.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        }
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
