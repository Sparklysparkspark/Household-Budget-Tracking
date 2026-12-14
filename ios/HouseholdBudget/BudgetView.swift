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
                if let url = api.baseURL { WebPage(url: url, reloadToken: reloadToken).ignoresSafeArea(edges: .bottom) }
                else { Text("No server address set.").foregroundStyle(.secondary) }
            }
            .navigationTitle("Budget")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button { reloadToken += 1 } label: { Image(systemName: "arrow.clockwise") } } }
        }
    }
}

struct WebPage: UIViewRepresentable {
    let url: URL
    var reloadToken: Int

    func makeCoordinator() -> Coordinator { Coordinator() }
    final class Coordinator { var lastToken = 0 }

    func makeUIView(context: Context) -> WKWebView {
        let web = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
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
