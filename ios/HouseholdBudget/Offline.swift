import Foundation
import WebKit

/// Files kept on this phone for when the NAS can't be reached (away from home with no Tailscale,
/// or the NAS is off): the last copy of the budget website and its data, recent receipts, and
/// scans waiting to be sent. Stored in the app's own private folder.
enum OfflineStore {
    static let root: URL = {
        let u = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("offline", isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }()
    static var site: URL { dir("site") }
    static var outbox: URL { dir("outbox") }
    static func dir(_ name: String) -> URL {
        let u = root.appendingPathComponent(name, isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }
    static func save(_ data: Data, _ name: String) { try? data.write(to: root.appendingPathComponent(name), options: .atomic) }
    static func load(_ name: String) -> Data? { try? Data(contentsOf: root.appendingPathComponent(name)) }

    /// When the saved copy of the website was last refreshed.
    static var siteSaved: Date? {
        get { UserDefaults.standard.object(forKey: "siteSaved") as? Date }
        set { UserDefaults.standard.set(newValue, forKey: "siteSaved") }
    }
    /// Goes up at each sign-out, so a download that started before it isn't saved after it.
    nonisolated(unsafe) static var signOuts = 0
    /// Forget the saved budget (on sign out).
    static func clearSite() {
        try? FileManager.default.removeItem(at: root.appendingPathComponent("site"))
        for f in ["receipts.json", "categories.json", "buckets.json"] { try? FileManager.default.removeItem(at: root.appendingPathComponent(f)) }
        siteSaved = nil
    }
}

/// A scan that couldn't be sent yet. The request body (with the photo) is kept as it would have been sent.
struct PendingScan: Identifiable, Codable {
    let id: String
    let store: String
    let total: Double?
    let date: String?
    let savedAt: Date
    var lastError: String?

    static func all() -> [PendingScan] {
        let dirs = (try? FileManager.default.contentsOfDirectory(at: OfflineStore.outbox, includingPropertiesForKeys: nil)) ?? []
        return dirs.compactMap { d in (try? Data(contentsOf: d.appendingPathComponent("info.json"))).flatMap { try? JSONDecoder().decode(PendingScan.self, from: $0) } }
            .sorted { $0.savedAt < $1.savedAt }
    }
    static func add(body: Data, store: String, total: Double?, date: String?) throws {
        let p = PendingScan(id: UUID().uuidString, store: store, total: total, date: date, savedAt: Date())
        let d = OfflineStore.outbox.appendingPathComponent(p.id, isDirectory: true)
        try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        try body.write(to: d.appendingPathComponent("body.json"), options: .atomic)
        try JSONEncoder().encode(p).write(to: d.appendingPathComponent("info.json"), options: .atomic)
    }
    var folder: URL { OfflineStore.outbox.appendingPathComponent(id, isDirectory: true) }
    var body: Data? { try? Data(contentsOf: folder.appendingPathComponent("body.json")) }
    func remove() { try? FileManager.default.removeItem(at: folder) }
    func noting(_ error: String) { var p = self; p.lastError = error; try? JSONEncoder().encode(p).write(to: folder.appendingPathComponent("info.json"), options: .atomic) }
}

/// The website's files and data, saved so the Budget tab can show your last numbers without a connection.
enum OfflineSite {
    /// What the budget pages load when they open (query strings like ?v=17 are ignored).
    static let paths = ["/", "/styles.css", "/budget.css", "/vendor/chart.js", "/app.js", "/finance.js", "/tax.js", "/compare.js", "/prices.js", "/gas-data.js", "/wrapped.js", "/wrapped-ui.js", "/wrapped-fx.js", "/loans.js", "/icon.png", "/manifest.webmanifest", "/api/session", "/api/data"]
    static let scheme = "hbsaved"

    static func file(for path: String) -> URL {
        let name = path == "/" ? "index.html" : path.dropFirst().replacingOccurrences(of: "/", with: "__")
        return OfflineStore.site.appendingPathComponent(name)
    }
    static var available: Bool { FileManager.default.fileExists(atPath: file(for: "/api/data").path) && FileManager.default.fileExists(atPath: file(for: "/").path) }

    /// Download a fresh copy. Everything is fetched first and only then replaces the old copy, so a
    /// dropped connection halfway never leaves a broken mix. Besides the files above, whatever the page and
    /// its scripts load is found by reading them, so a file the website adds later is saved too (one
    /// missing script would leave the saved page blank).
    static func refresh(base: URL) async -> Bool {
        let core: Set<String> = ["/", "/api/session", "/api/data"]
        let signOuts = OfflineStore.signOuts
        var got: [String: Data] = [:]
        var todo = paths
        while !todo.isEmpty, got.count < 80 {
            let p = todo.removeFirst()
            if got[p] != nil { continue }
            guard let url = URL(string: base.absoluteString + p) else { return false }
            var req = URLRequest(url: url, timeoutInterval: 30)
            req.setValue("hf", forHTTPHeaderField: "X-Requested-With")
            guard let (data, resp) = try? await URLSession.shared.data(for: req) else { return false } // the connection dropped
            guard (resp as? HTTPURLResponse)?.statusCode == 200 else {
                if core.contains(p) { return false }
                continue // a file the page mentions but the server doesn't have: skip it
            }
            got[p] = data
            for r in references(p, String(decoding: data, as: UTF8.self)) where got[r] == nil && !todo.contains(r) { todo.append(r) }
        }
        // only the budget, signed in, and the same person still: otherwise keep the old copy (rather than a Wi-Fi
        // login page, a sign-in page, or the last person's numbers after they signed out)
        guard let s = got["/api/session"], Api.isBudgetSession(s), (try? JSONDecoder().decode(SessionInfo.self, from: s))?.user != nil,
              OfflineStore.signOuts == signOuts else { return false }
        for (p, data) in got { try? data.write(to: file(for: p), options: .atomic) }
        OfflineStore.siteSaved = Date()
        return true
    }

    /// What a page or script loads: src/href="/x" in the page, and import/from './x.js' in scripts.
    static func references(_ path: String, _ text: String) -> [String] {
        func all(_ pattern: String) -> [String] {
            guard let re = try? NSRegularExpression(pattern: pattern) else { return [] }
            return re.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { Range($0.range(at: 1), in: text).map { String(text[$0]) } }
        }
        if path == "/" || path.hasSuffix(".html") {
            return all(##"(?:src|href)\s*=\s*"(/[^"#]*)""##).map { String($0.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0]) }.filter { $0.count > 1 }
        }
        if path.hasSuffix(".js") { return all(#"(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}/[^'"]+)['"]"#).map { resolve(path, $0) } }
        return []
    }

    /// "./finance.js?v=20" seen in "/app.js" -> "/finance.js".
    static func resolve(_ from: String, _ ref: String) -> String {
        var dir = from.split(separator: "/").dropLast().map(String.init)
        let clean = ref.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0].split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false)[0]
        for part in clean.split(separator: "/", omittingEmptySubsequences: false) {
            switch part { case "", ".": break; case "..": if !dir.isEmpty { dir.removeLast() }; default: dir.append(String(part)) }
        }
        return "/" + dir.joined(separator: "/")
    }

    static func mime(_ path: String) -> String {
        if path == "/" || path.hasSuffix(".html") { return "text/html" }
        if path.hasSuffix(".js") { return "text/javascript" }
        if path.hasSuffix(".css") { return "text/css" }
        if path.hasSuffix(".png") { return "image/png" }
        return "application/json"
    }
}

/// Serves the saved copy inside the Budget tab. Reading works; anything that would change data
/// gets a clear "you're offline" answer instead.
final class SavedSiteHandler: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let path = url.path.isEmpty ? "/" : url.path
        let method = task.request.httpMethod ?? "GET"
        var status = 200, mime = OfflineSite.mime(path), body: Data
        if method == "GET", let d = try? Data(contentsOf: OfflineSite.file(for: path)) {
            body = d
        } else if method == "GET", !path.hasPrefix("/api/"), let f = DemoSiteHandler.file(path), let d = try? Data(contentsOf: f) {
            // a website file missing from the saved copy (saved before the website added it): the copy
            // built into the app stands in, so one missing script doesn't leave the page blank
            body = d
        } else {
            status = path.hasPrefix("/api/") ? 503 : 404; mime = "application/json"
            let msg = method == "GET" ? "That isn't saved on this phone. Connect to home to see it." : "You're offline, so changes can't be saved. Connect to home (or Tailscale) and try again."
            body = (try? JSONSerialization.data(withJSONObject: ["error": msg])) ?? Data()
        }
        let resp = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": mime, "Content-Length": "\(body.count)", "Cache-Control": "no-store"])!
        task.didReceive(resp); task.didReceive(body); task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
