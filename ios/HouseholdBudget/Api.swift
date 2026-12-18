import Foundation
import Network
import UIKit

struct SpendCategory: Codable, Identifiable, Hashable { let id: Int; let name: String }
struct ReceiptItem: Codable, Hashable { var name: String; var amount: Double; var subcategory: String?; var code: String? }
struct Receipt: Codable, Identifiable, Hashable {
    let id: Int
    var tx_id: Int?
    var store: String
    var date: String?
    var total: Double?
    var items: [ReceiptItem]
}
struct Candidate: Codable, Identifiable, Hashable {
    let id: Int
    let date: String
    let far: Bool?
    let description: String
    let amount: Double
    let score: Int?
    let has_receipt: Int?
}
struct UploadResult: Codable { let receipt: Receipt; let candidates: [Candidate]; let autoLinked: Bool }
/// What the pairing QR code on the computer holds (Settings > Phones in the budget).
struct PairingCode: Codable {
    let v: Int
    let kind: String
    let name: String?
    let addresses: [String]
    let code: String
    static func parse(_ text: String) -> PairingCode? {
        guard let d = text.data(using: .utf8), let p = try? JSONDecoder().decode(PairingCode.self, from: d),
              p.v == 1, p.kind == "household-budget", !p.addresses.isEmpty, p.addresses.count <= 8,
              p.code.count == 6, p.code.allSatisfy(\.isNumber) else { return nil }
        return p
    }
}
struct PairResult: Codable { struct User: Codable { let display_name: String }; let user: User }
struct SessionInfo: Codable { struct User: Codable { let display_name: String }; let user: User? }

enum ApiError: LocalizedError {
    case server(String), notSignedIn, badURL, queued
    var errorDescription: String? {
        switch self {
        case .queued: return "Saved on this phone. It'll be sent when you're connected to home."
        case .server(let m): return m
        case .notSignedIn: return "Please sign in again."
        case .badURL: return "The server address doesn't look right. Example: http://nas:30080"
        }
    }
}

/// Talks to the Household Budget server. The session cookie is kept by the
/// system cookie store, so you stay signed in (30 days).
@MainActor
final class Api: ObservableObject {
    @Published var serverURL: String = UserDefaults.standard.string(forKey: "serverURL") ?? ""
    @Published var userName: String? = nil
    /// True when the last try couldn't reach the server (not home, no Tailscale, NAS off).
    @Published var offline = false
    @Published var pending: [PendingScan] = PendingScan.all()
    /// Trying the made-up demo budget instead of a real one.
    @Published var demo = UserDefaults.standard.bool(forKey: "demo")

    func startDemo() {
        demo = true; UserDefaults.standard.set(true, forKey: "demo")
        userName = "Alex (demo)"; offline = false
    }

    private let pathMonitor = NWPathMonitor()
    private var retryTask: Task<Void, Never>?

    init() {
        // Joining home Wi-Fi or Tailscale connecting changes the network path: try the waiting scans then.
        pathMonitor.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(2)) // let the new connection settle first
                await self?.sendPending()
            }
        }
        pathMonitor.start(queue: DispatchQueue(label: "network-path"))
    }

    /// While scans are waiting and the app is open, look for the server once a minute
    /// (Tailscale can connect without the phone's network changing).
    func keepRetrying(_ on: Bool) {
        retryTask?.cancel(); retryTask = nil
        guard on else { return }
        retryTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                guard let self, !Task.isCancelled, !self.pending.isEmpty else { continue }
                await self.sendPending()
            }
        }
    }

    /// A quick "are you there?" to the server. Away from home a request to the home address often gets no
    /// answer at all rather than an error, so without this a send would sit on "Sending…" until it timed out.
    func reachable() async -> Bool {
        if demo { offline = false; return true }
        guard let base, let url = URL(string: base.absoluteString + "/api/session") else { return false }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 4)
        req.setValue("hf", forHTTPHeaderField: "X-Requested-With")
        var ok = (try? await Self.quick.data(for: req)).map { ($0.1 as? HTTPURLResponse) != nil } ?? false
        // paired by QR code: the computer's other addresses (home network, Tailscale), in case this one changed
        if !ok, let other = await firstAnswering(fallbacks.filter { $0 != serverURL }) {
            fallbacks = [serverURL] + fallbacks.filter { $0 != other && $0 != serverURL }
            serverURL = other; UserDefaults.standard.set(other, forKey: "serverURL")
            ok = true
        }
        offline = !ok
        return ok
    }

    /// Other addresses the paired computer gave, tried when the main one doesn't answer.
    private var fallbacks: [String] {
        get { UserDefaults.standard.stringArray(forKey: "fallbackURLs") ?? [] }
        set { UserDefaults.standard.set(Array(newValue.prefix(8)), forKey: "fallbackURLs") }
    }

    private func firstAnswering(_ addresses: [String]) async -> String? {
        for a in addresses {
            var s = a.contains("://") ? a : "http://" + a
            while s.hasSuffix("/") { s.removeLast() }
            guard let url = URL(string: s + "/api/session") else { continue }
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 4)
            req.setValue("hf", forHTTPHeaderField: "X-Requested-With")
            if let (_, r) = try? await Self.quick.data(for: req), r is HTTPURLResponse { return s }
        }
        return nil
    }

    /// Pair with the computer from its QR code: find an address that answers, trade the one-time code for
    /// this phone's own sign-in, and remember the other addresses for later.
    func pair(_ p: PairingCode) async throws {
        guard let found = await firstAnswering(p.addresses) else {
            throw ApiError.server("Couldn't reach \(p.name ?? "the computer"). Make sure this phone is on the same Wi-Fi (or Tailscale is on) and the budget app is open there.")
        }
        serverURL = found
        UserDefaults.standard.set(found, forKey: "serverURL")
        fallbacks = p.addresses.map { $0.contains("://") ? $0 : "http://" + $0 }.filter { $0 != found }
        let r = try JSONDecoder().decode(PairResult.self, from: try await request("/api/pair", method: "POST", json: ["code": p.code, "device": UIDevice.current.model]))
        userName = r.user.display_name
        UserDefaults.standard.set(userName, forKey: "userName")
    }
    private static let quick: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 4; c.timeoutIntervalForResource = 6; c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()

    private var base: URL? {
        var s = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.isEmpty && !s.contains("://") { s = "http://" + s }
        while s.hasSuffix("/") { s.removeLast() }
        return URL(string: s)
    }

    /// Can't reach the server at all (as opposed to the server saying no).
    static func isUnreachable(_ error: Error) -> Bool {
        guard let e = error as? URLError else { return false }
        return e.code != .cancelled && e.code != .userCancelledAuthentication
    }

    private func request(_ path: String, method: String = "GET", json: Any? = nil, body: Data? = nil) async throws -> Data {
        if demo { return try DemoBudget.shared.api(path, method: method, body: try body ?? json.map { try JSONSerialization.data(withJSONObject: $0) }) }
        guard let base, let url = URL(string: base.absoluteString + path) else { throw ApiError.badURL }
        // reads give up quickly when away from home; sending a photo gets longer
        var req = URLRequest(url: url, timeoutInterval: method == "GET" ? 8 : 60)
        req.httpMethod = method
        req.setValue("hf", forHTTPHeaderField: "X-Requested-With")
        if let json {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: json)
        } else if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = body
        }
        let data: Data, resp: URLResponse
        do { (data, resp) = try await URLSession.shared.data(for: req); offline = false }
        catch { if Self.isUnreachable(error) { offline = true }; throw error }
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 && path != "/api/login" && path != "/api/pair" { userName = nil; throw ApiError.notSignedIn }
        guard (200..<300).contains(code) else {
            let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw ApiError.server(msg ?? "The server said \(code).")
        }
        return data
    }

    func checkSession() async {
        if demo { userName = "Alex (demo)"; offline = false; return }
        guard base != nil else { return }
        do {
            let s = try JSONDecoder().decode(SessionInfo.self, from: try await request("/api/session"))
            userName = s.user?.display_name
            UserDefaults.standard.set(userName, forKey: "userName")
        } catch where Self.isUnreachable(error) {
            // away from home: stay "signed in" with what was saved, so the saved numbers and scanning still work
            userName = UserDefaults.standard.string(forKey: "userName")
        } catch {}
    }

    func login(username: String, password: String) async throws {
        UserDefaults.standard.set(serverURL, forKey: "serverURL")
        _ = try await request("/api/login", method: "POST", json: ["username": username, "password": password])
        await checkSession()
    }

    /// Fetch this person's tax instalment reminders and schedule them on the phone. Signed out: none.
    /// Away from home (or an older server without reminders): the ones already scheduled stay.
    func refreshReminders(ask: Bool = true) async {
        guard !demo, base != nil, userName != nil else { if !demo { await Reminders.clear() }; return }
        do {
            let r = try JSONDecoder().decode(RemindersReply.self, from: try await request("/api/reminders"))
            await Reminders.schedule(r.reminders, ask: ask)
        } catch ApiError.notSignedIn { await Reminders.clear() } catch {}
    }

    func logout() async {
        if demo { demo = false; UserDefaults.standard.set(false, forKey: "demo"); userName = nil; return }
        await Reminders.clear()
        _ = try? await request("/api/logout", method: "POST", json: [String: String]())
        userName = nil
        UserDefaults.standard.removeObject(forKey: "userName")
        OfflineStore.clearSite()
    }

    /// GET that keeps a copy on the phone, and falls back to it when the server can't be reached.
    private func cachedGet(_ path: String, file: String) async throws -> Data {
        do { let d = try await request(path); OfflineStore.save(d, file); return d }
        catch { if Self.isUnreachable(error), let d = OfflineStore.load(file) { return d }; throw error }
    }

    func receipts() async throws -> [Receipt] {
        try JSONDecoder().decode([Receipt].self, from: try await cachedGet("/api/receipts", file: "receipts.json"))
    }

    /// `allowDuplicate`: the person said this really is a second, different receipt with the same store, date and total.
    func upload(image: Data?, parsed: ParsedReceipt, ocrText: String, allowDuplicate: Bool = false) async throws -> UploadResult {
        var body: [String: Any] = [
            "store": parsed.store,
            "items": parsed.items.map { i -> [String: Any] in
                var d: [String: Any] = ["name": i.name, "amount": i.amount, "chosen": i.chosen]
                if let c = i.code { d["code"] = c }
                if let b = i.bucket { d["subcategory"] = b }
                if i.chosen { d["category_id"] = i.categoryId.map { $0 as Any } ?? NSNull() }
                return d
            },
            "ocr_text": ocrText,
            "client_id": UUID().uuidString, // the same id on a retry, so a scan whose reply got lost isn't saved twice
        ]
        if allowDuplicate { body["allow_duplicate"] = true }
        if let d = parsed.date { body["date"] = Self.day.string(from: d) }
        if let t = parsed.total { body["total"] = t }
        if let image { body["image"] = image.base64EncodedString() }
        let data = try JSONSerialization.data(withJSONObject: body)
        func keep() throws -> Never {
            // keep it on the phone and send it later
            try PendingScan.add(body: data, store: parsed.store, total: parsed.total, date: body["date"] as? String)
            pending = PendingScan.all()
            throw ApiError.queued
        }
        guard await reachable() else { try keep() }
        do { return try JSONDecoder().decode(UploadResult.self, from: try await request("/api/receipts", method: "POST", body: data)) }
        catch where Self.isUnreachable(error) { try keep() } // reachable a moment ago, but the connection dropped
    }

    private var sending = false
    /// Send scans that were saved while offline. Safe to call often; stops at the first one that can't get through.
    func sendPending() async {
        guard !demo, !sending, base != nil, userName != nil, !PendingScan.all().isEmpty else { return }
        sending = true; defer { sending = false; pending = PendingScan.all() }
        guard await reachable() else { return }
        for p in PendingScan.all() {
            guard let body = p.body else { p.remove(); continue }
            do { _ = try await request("/api/receipts", method: "POST", body: body); p.remove() }
            catch where Self.isUnreachable(error) { return }
            catch { p.noting(error.localizedDescription) } // the server refused it: keep it and show why
        }
    }

    /// A queued scan the server held back because one like it is already saved: send it anyway.
    func sendAnyway(_ p: PendingScan) async throws {
        guard let data = p.body, var body = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        body["allow_duplicate"] = true
        _ = try await request("/api/receipts", method: "POST", body: try JSONSerialization.data(withJSONObject: body))
        p.remove(); pending = PendingScan.all()
    }

    /// Refresh the copy of the budget kept for offline viewing.
    func saveBudgetForOffline() async {
        guard !demo, let base, !offline else { return }
        _ = await OfflineSite.refresh(base: base)
    }

    /// Your spending categories (Clothing, Household Supplies…), for items that aren't groceries.
    func categories() async throws -> [SpendCategory] {
        try JSONDecoder().decode([SpendCategory].self, from: try await cachedGet("/api/categories", file: "categories.json"))
    }

    func buckets() async throws -> [Bucket] {
        try JSONDecoder().decode([Bucket].self, from: try await cachedGet("/api/buckets", file: "buckets.json"))
    }

    /// The server's address, for the Budget tab.
    var baseURL: URL? { demo ? DemoBudget.siteURL : base }

    func candidates(receipt id: Int) async throws -> [Candidate] {
        try JSONDecoder().decode([Candidate].self, from: try await request("/api/receipts/\(id)/candidates"))
    }

    /// Paid cash (or it won't show up in a bank import): the server adds the expense and links it.
    func markCash(receipt id: Int) async throws {
        _ = try await request("/api/receipts/\(id)/cash", method: "POST", json: [String: Any]())
    }

    /// A regular expense transaction (not from a bank import).
    func addTransaction(date: String, description: String, amount: Double, categoryId: Int?, account: String, note: String) async throws {
        _ = try await request("/api/transactions", method: "POST", json: [
            "date": date, "description": description, "amount": amount, "kind": "expense",
            "category_id": categoryId.map { $0 as Any } ?? NSNull(), "account": account, "note": note,
        ])
    }

    /// Make the transaction from a receipt (its total), with these details, and link them.
    func addTransaction(fromReceipt id: Int, date: String, description: String, categoryId: Int?, account: String, note: String) async throws {
        _ = try await request("/api/receipts/\(id)/cash", method: "POST", json: [
            "date": date, "description": description, "account": account, "note": note,
            "category_id": categoryId.map { $0 as Any } ?? NSNull(),
        ])
    }

    /// Deletes a receipt and its photo (the transaction it was matched to stays).
    func deleteReceipt(_ id: Int) async throws {
        _ = try await request("/api/receipts/\(id)", method: "DELETE")
    }

    func link(receipt id: Int, to txId: Int?) async throws {
        _ = try await request("/api/receipts/\(id)", method: "PATCH", json: ["tx_id": txId.map { $0 as Any } ?? NSNull()])
    }

    static let day: DateFormatter = {
        let f = DateFormatter(); f.calendar = Calendar(identifier: .gregorian); f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = .current; f.dateFormat = "yyyy-MM-dd"; return f
    }()
}
