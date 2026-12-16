import Foundation
import WebKit

/// A made-up budget that lives entirely in the app, so you can try everything before connecting
/// your own (and so App Review can). Made by scripts/ios-demo.mjs; nothing here is real.
/// Changes made while trying it are kept only until the app closes.
final class DemoBudget {
    static let shared = DemoBudget()
    static let scheme = "hbdemo"
    static let siteURL = URL(string: "\(scheme)://app/")!

    private let lock = NSLock()
    private var snapshot: [String: Any] = [:]
    private var receipts: [[String: Any]] = []
    private var nextReceiptId = 1000

    private init() { load() }

    /// Reads the bundled demo and moves its dates forward by whole weeks, so its last day is
    /// about yesterday (weekdays stay the same, and "this month" always has something in it).
    private func load() {
        guard let url = Bundle.main.url(forResource: "demo", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              var json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        let last = (json["last"] as? String).flatMap { Self.dayFormat.date(from: $0) } ?? Date()
        let weeks = max(0, Int(Date().timeIntervalSince(last) / 86_400) / 7)
        let days = weeks * 7
        let years = Calendar.current.component(.year, from: Date()) - Calendar.current.component(.year, from: last)
        json = Self.shift(json, days: days, years: years) as? [String: Any] ?? json
        snapshot = json
        receipts = json["receipts"] as? [[String: Any]] ?? []
    }

    static let dayFormat: DateFormatter = {
        let f = DateFormatter(); f.calendar = Calendar(identifier: .gregorian); f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC"); f.dateFormat = "yyyy-MM-dd"; return f
    }()

    /// Every "YYYY-MM-DD…" string moves by `days`. A "year" next to a date follows the date;
    /// a "year" on its own moves by `years`.
    static func shift(_ v: Any, days: Int, years: Int) -> Any {
        if days == 0 { return v }
        if let s = v as? String, s.count >= 10, let d = dayFormat.date(from: String(s.prefix(10))) {
            let moved = dayFormat.string(from: d.addingTimeInterval(Double(days) * 86_400))
            return moved + s.dropFirst(10)
        }
        if let a = v as? [Any] { return a.map { shift($0, days: days, years: years) } }
        if var o = v as? [String: Any] {
            for (k, x) in o where k != "last" { o[k] = shift(x, days: days, years: years) }
            if let y = o["year"] as? Int {
                if let date = o["date"] as? String, let ny = Int(date.prefix(4)) { o["year"] = ny } else { o["year"] = y + years }
            }
            return o
        }
        return v
    }

    private func json(_ v: Any) -> Data { (try? JSONSerialization.data(withJSONObject: v)) ?? Data("{}".utf8) }

    /// What the budget website asks for (the Budget tab).
    func site(_ path: String, method: String) -> (status: Int, body: Data) {
        lock.lock(); defer { lock.unlock() }
        guard method == "GET" else {
            return (403, json(["error": "This is the demo, so changes aren't saved. Connect your own budget to make changes."]))
        }
        switch path {
        case "/api/session": return (200, json(snapshot["session"] ?? [:]))
        case "/api/data":
            var d = snapshot["data"] as? [String: Any] ?? [:]
            d["receipts"] = receipts
            return (200, json(d))
        case "/api/audit": return (200, json([Any]()))
        case "/api/devices": return (200, json(["devices": [Any]()]))
        default: return (404, json(["error": "That isn't part of the demo."]))
        }
    }

    /// What the app's own screens ask for (receipts, categories, adding an expense).
    func api(_ path: String, method: String, body: Data?) throws -> Data {
        lock.lock(); defer { lock.unlock() }
        let input = body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        switch (method, path) {
        case ("GET", "/api/session"): return json(snapshot["session"] ?? [:])
        case ("GET", "/api/categories"): return json(snapshot["categories"] ?? [Any]())
        case ("GET", "/api/buckets"): return json(snapshot["buckets"] ?? [Any]())
        case ("GET", "/api/receipts"): return json(receipts.sorted { ($0["id"] as? Int ?? 0) > ($1["id"] as? Int ?? 0) })
        case ("POST", "/api/receipts"):
            nextReceiptId += 1
            let items = (input["items"] as? [[String: Any]] ?? []).map { i -> [String: Any] in
                ["name": i["name"] ?? "", "amount": i["amount"] ?? 0, "subcategory": i["subcategory"] ?? NSNull(), "code": i["code"] ?? NSNull()]
            }
            let r: [String: Any] = ["id": nextReceiptId, "tx_id": NSNull(), "store": input["store"] ?? "", "date": input["date"] ?? NSNull(), "total": input["total"] ?? NSNull(), "items": items]
            receipts.append(r)
            return json(["receipt": r, "candidates": candidates(for: r), "autoLinked": false])
        case ("POST", "/api/transactions"): return json(["ok": true, "id": 0])
        default: break
        }
        let parts = path.split(separator: "/").map(String.init) // api, receipts, id, (candidates|cash)
        if parts.count >= 3, parts[1] == "receipts", let id = Int(parts[2]), let i = receipts.firstIndex(where: { $0["id"] as? Int == id }) {
            let action = parts.count > 3 ? parts[3] : ""
            switch (method, action) {
            case ("GET", "candidates"): return json(candidates(for: receipts[i]))
            case ("POST", "cash"): receipts[i]["tx_id"] = -id; return json(["ok": true])
            case ("PATCH", ""): receipts[i]["tx_id"] = input["tx_id"] ?? NSNull(); return json(["ok": true])
            case ("DELETE", ""): receipts.remove(at: i); return json(["ok": true])
            default: break
            }
        }
        throw ApiError.server("That isn't part of the demo.")
    }

    /// Purchases a receipt could belong to: the closest amounts among recent expenses.
    private func candidates(for r: [String: Any]) -> [[String: Any]] {
        let total = (r["total"] as? Double) ?? (r["total"] as? Int).map(Double.init) ?? 0
        let txs = ((snapshot["data"] as? [String: Any])?["transactions"] as? [[String: Any]] ?? [])
            .filter { $0["kind"] as? String == "expense" }
            .suffix(150)
        return txs.sorted { abs(($0["amount"] as? Double ?? 0) - total) < abs(($1["amount"] as? Double ?? 0) - total) }
            .prefix(5)
            .map { ["id": $0["id"] ?? 0, "date": $0["date"] ?? "", "description": $0["description"] ?? "", "amount": $0["amount"] ?? 0, "far": false] }
    }
}

/// Serves the budget website for the demo: its pages from the app itself, its numbers from DemoBudget.
final class DemoSiteHandler: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let path = url.path.isEmpty ? "/" : url.path
        var status = 404, body = Data(), mime = OfflineSite.mime(path)
        if path.hasPrefix("/api/") {
            (status, body) = DemoBudget.shared.site(path, method: task.request.httpMethod ?? "GET")
            mime = "application/json"
        } else if let file = Self.file(path), let d = try? Data(contentsOf: file) {
            status = 200; body = d
        }
        let resp = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": mime, "Content-Length": "\(body.count)", "Cache-Control": "no-store"])!
        task.didReceive(resp); task.didReceive(body); task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    /// The website's files, copied into the app when it's built (see project.yml).
    static func file(_ path: String) -> URL? {
        guard let site = Bundle.main.resourceURL?.appendingPathComponent("site", isDirectory: true) else { return nil }
        let name = path == "/" ? "index.html" : String(path.dropFirst())
        guard !name.contains("..") else { return nil }
        return site.appendingPathComponent(name)
    }
}
