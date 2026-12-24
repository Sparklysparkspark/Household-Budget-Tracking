import Foundation
import WebKit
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
struct SessionInfo: Codable { struct User: Codable { let display_name: String }; let user: User?; var currency: String? = nil; var myCurrency: String? = nil }

enum ApiError: LocalizedError {
    case server(String), notSignedIn, badURL, queued
    var errorDescription: String? {
        switch self {
        case .queued: return "Saved. It's sent to your budget in the background."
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
    /// Someone signed in before counts as signed in from the start, also when iOS wakes the app in the
    /// background only to refresh reminders (no screen is shown then to restore it).
    @Published var userName: String? = UserDefaults.standard.string(forKey: "userName").flatMap { $0.isEmpty ? nil : $0 }
    /// Whether the budget server can be reached: still finding out, yes, or no (not home, no Tailscale, NAS off).
    enum Link: Equatable { case checking, online, offline }
    @Published var link: Link = .checking
    /// True when the last try couldn't reach the server.
    var offline: Bool { link == .offline }
    /// Goes up each time the server comes back, so screens can reload.
    @Published var backOnline = 0
    private var lastProbe: Date?
    @Published var pending: [PendingScan] = PendingScan.all()
    /// The waiting receipt being sent right now (it can't be deleted halfway: the server would still save it).
    @Published var sendingID: String?
    /// Trying the made-up demo budget instead of a real one.
    @Published var demo = UserDefaults.standard.bool(forKey: "demo")
    /// Signed in to the hosted service rather than your own server: receipts go to the household's computers.
    @Published var hosted = Hosted.isOn

    func signInHosted(service: String, email: String, password: String) async throws {
        let s = try await Hosted.signIn(service: service, email: email, password: password)
        // the phone can't see the budget's currency: receipts always say theirs, and the computer converts
        if UserDefaults.standard.string(forKey: "myCurrency") == nil, let c = Locale.current.currency?.identifier { UserDefaults.standard.set(c, forKey: "myCurrency") }
        hosted = true; userName = s.name; link = .online
        UserDefaults.standard.set(s.name, forKey: "userName")
        watch(true)
    }

    func startDemo() {
        demo = true; UserDefaults.standard.set(true, forKey: "demo")
        userName = "Alex (demo)"; link = .online
    }

    private let pathMonitor = NWPathMonitor()
    private var watchTask: Task<Void, Never>?

    init() {
        // Joining home Wi-Fi or Tailscale connecting changes the network path: look for the server again then.
        pathMonitor.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(2)) // let the new connection settle first
                guard let self else { return }
                // even when connected: leaving home Wi-Fi can make the address in use stop working, and
                // the check moves to another one (Tailscale) that answers
                let was = self.link
                if await self.probe(force: true), was != .online { await self.cameBack() }
            }
        }
        pathMonitor.start(queue: DispatchQueue(label: "network-path"))
    }

    /// While the app is open: when the server can't be reached, look for it every 15 seconds (Tailscale can
    /// connect without the phone's network changing); when it can, send any waiting receipts now and then.
    func watch(_ on: Bool) {
        watchTask?.cancel(); watchTask = nil
        guard on, !demo, userName != nil else { return } // signed out: nothing to send, and the address being typed is left alone
        watchTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(15))
                guard let self, !Task.isCancelled else { return }
                if self.hosted {
                    if !self.pending.isEmpty { await self.sendPending() }
                    if await Hosted.check() == false { self.hostedEnded() } // password reset, or removed on the website
                } else if self.link != .online {
                    if await self.probe(force: true) { await self.cameBack() }
                } else if !self.pending.isEmpty { await self.sendPending() }
            }
        }
    }

    /// The server answers again: send what's waiting, refresh the saved copy, and let the screens reload.
    private func cameBack() async {
        backOnline += 1
        await sendPending()
        await saveBudgetForOffline()
    }

    /// A quick "are you there?" to every address the server is known by at once (the one in use, and the
    /// others the paired computer gave: home network, Tailscale), so a server that isn't there is known in
    /// about 3 seconds rather than after a long timeout. A recent answer is reused unless `force`.
    @discardableResult
    func probe(force: Bool = false) async -> Bool {
        if demo || hosted { link = .online; return true }
        if !force, link != .checking, let t = lastProbe, Date().timeIntervalSince(t) < 15 { return link == .online }
        guard base != nil else { link = .offline; return false }
        let current = Self.norm(serverURL)
        let found = await Self.firstAnswering([current] + fallbacks.filter { $0 != current })
        if let found, found != current {
            fallbacks = [current] + fallbacks.filter { $0 != found && $0 != current }
            serverURL = found; UserDefaults.standard.set(found, forKey: "serverURL")
            carrySession()
        }
        lastProbe = Date()
        link = found == nil ? .offline : .online
        return found != nil
    }

    /// Ask the server for every address it's been reached at (home network, Tailscale…), so the phone can switch
    /// to another when the one in use stops answering, also when it was signed in with a password rather than paired.
    func learnAddresses() async {
        struct Reply: Decodable { let addresses: [String] }
        guard let d = try? await request("/api/addresses"), let r = try? JSONDecoder().decode(Reply.self, from: d) else { return } // an older server: nothing new
        fallbacks = Self.merge(current: serverURL, saved: fallbacks, learned: r.addresses)
    }
    /// The other addresses to keep: what was saved, then what the server gave, without the one in use or repeats.
    nonisolated static func merge(current: String, saved: [String], learned: [String]) -> [String] {
        let cur = norm(current)
        var out: [String] = []
        for a in saved + learned { let n = norm(a); if n != cur && !out.contains(n) { out.append(n) } }
        return Array(out.prefix(8))
    }

    /// Other addresses the paired computer gave, tried when the main one doesn't answer.
    private var fallbacks: [String] {
        // anything saved that isn't an address (a pasted link…) is dropped
        get { (UserDefaults.standard.stringArray(forKey: "fallbackURLs") ?? []).filter { $0.count < 200 }.compactMap(Self.cleanAddress) }
        set { objectWillChange.send(); UserDefaults.standard.set(Array(newValue.prefix(8)), forKey: "fallbackURLs") }
    }
    /// "nas:30080/" -> "http://nas:30080": how addresses are compared and kept.
    nonisolated static func norm(_ a: String) -> String {
        var s = a.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.isEmpty && !s.contains("://") { s = "http://" + s }
        while s.hasSuffix("/") { s.removeLast() }
        return s
    }

    /// The sign-in cookie is kept by iOS for one address only. When the phone moves to another address of the
    /// same budget (home network <-> Tailscale), give it the same cookie there, or the budget would answer
    /// "please sign in" at the new address and the app would sign out.
    private func carrySession() {
        guard let base, let host = base.host else { return }
        let store = HTTPCookieStorage.shared
        if store.cookies(for: base)?.contains(where: { $0.name == Self.cookie }) == true { return }
        // sign-out removes this cookie everywhere, so any left belongs to the person signed in now
        guard let c = (store.cookies ?? []).filter({ $0.name == Self.cookie && !$0.value.isEmpty })
                .max(by: { ($0.expiresDate ?? .distantPast) < ($1.expiresDate ?? .distantPast) }) else { return }
        var p: [HTTPCookiePropertyKey: Any] = [.name: c.name, .value: c.value, .domain: host, .path: "/"]
        if let e = c.expiresDate { p[.expires] = e }
        if let k = HTTPCookie(properties: p) { store.setCookie(k) }
    }
    nonisolated static let cookie = "hf_session"
    /// The other addresses tried when the one in use doesn't answer (Settings: Server addresses).
    var otherAddresses: [String] { fallbacks.filter { $0 != serverURL } }
    /// Add an address by hand, like the Tailscale one (nas.tailnet.ts.net:30080 or 100.x.x.x:30080).
    @discardableResult
    func addAddress(_ text: String) -> Bool {
        guard let a = Self.cleanAddress(text) else { return false }
        fallbacks = Self.merge(current: serverURL, saved: fallbacks, learned: [a])
        return true
    }
    func removeAddress(_ a: String) { fallbacks = fallbacks.filter { $0 != a } }

    /// The first of these addresses to answer, all tried at the same time; nil when none does within the timeout.
    nonisolated static func firstAnswering(_ addresses: [String], answers: @escaping @Sendable (String) async -> Bool = Api.answers) async -> String? {
        let list = addresses.map(norm)
        guard !list.isEmpty else { return nil }
        return await withTaskGroup(of: String?.self) { group in
            for (i, a) in list.enumerated() {
                group.addTask {
                    // the first (the address in use) gets a short head start, so it isn't swapped for another
                    // that also answers (at home with Tailscale on, both do) just because that one was faster
                    if i > 0 { try? await Task.sleep(for: .milliseconds(400)) }
                    return await answers(a) ? a : nil
                }
            }
            for await found in group { if let found { group.cancelAll(); return found } }
            return nil
        }
    }
    /// Whether the budget server answers at this address (signed in or not). Something else that answers there,
    /// like the NAS's own admin page on port 80, doesn't count: using it would look like being signed out.
    nonisolated static func answers(_ address: String) async -> Bool {
        guard let url = URL(string: address + "/api/session") else { return false }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 3)
        req.setValue("hf", forHTTPHeaderField: "X-Requested-With")
        guard let (data, r) = try? await quick.data(for: req), (r as? HTTPURLResponse)?.statusCode == 200 else { return false }
        return isBudgetSession(data)
    }
    /// The budget's /api/session reply always says whether it needs setting up.
    nonisolated static func isBudgetSession(_ data: Data) -> Bool {
        ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["needsSetup"] is Bool
    }
    /// "Please sign in" from the budget itself (its exact JSON error), not a 401 from some other app at that address.
    nonisolated static func isBudgetSignIn(_ data: Data) -> Bool {
        ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["error"] as? String == "Please sign in"
    }
    /// A typed or pasted address as the app keeps it ("http://host:port"), or nil when it isn't one (a link
    /// to a page, words…). Without a port the budget's usual :30080 is added.
    nonisolated static func cleanAddress(_ text: String) -> String? {
        var s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let hadScheme = s.contains("://")
        if !hadScheme { s = "http://" + s }
        while s.hasSuffix("/") { s.removeLast() }
        guard let u = URLComponents(string: s), let scheme = u.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let h = u.host, u.path.isEmpty, u.query == nil, u.fragment == nil, u.user == nil else { return nil }
        // IPv6 hosts come with or without their [ ] depending on the iOS version
        let bare = h.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        let v6 = bare.contains(":")
        guard !bare.isEmpty, bare.range(of: v6 ? #"^[0-9a-fA-F:.]+$"# : #"^[A-Za-z0-9.-]+$"#, options: .regularExpression) != nil else { return nil }
        if u.port == nil && !hadScheme { return "\(scheme)://\(v6 ? "[\(bare)]" : bare):30080" }
        return s
    }

    /// Pair with the computer from its QR code: find an address that answers, trade the one-time code for
    /// this phone's own sign-in, and remember the other addresses for later.
    func pair(_ p: PairingCode) async throws {
        guard let found = await Self.firstAnswering(p.addresses) else {
            throw ApiError.server("Couldn't reach \(p.name ?? "the computer"). Make sure this phone is on the same Wi-Fi (or Tailscale is on) and the budget app is open there.")
        }
        serverURL = found
        UserDefaults.standard.set(found, forKey: "serverURL")
        fallbacks = p.addresses.compactMap(Self.cleanAddress).filter { $0 != found }
        let r = try JSONDecoder().decode(PairResult.self, from: try await request("/api/pair", method: "POST", json: ["code": p.code, "device": UIDevice.current.model]))
        userName = r.user.display_name
        UserDefaults.standard.set(userName, forKey: "userName")
    }
    nonisolated static let quick: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 3; c.timeoutIntervalForResource = 4; c.waitsForConnectivity = false
        // the "are you there?" check goes to addresses that may not be the budget (the home IP on someone
        // else's Wi-Fi): it never sends the sign-in cookie
        c.httpCookieStorage = nil; c.httpShouldSetCookies = false; c.httpCookieAcceptPolicy = .never
        return URLSession(configuration: c)
    }()

    private var base: URL? { let s = Self.norm(serverURL); return s.isEmpty ? nil : URL(string: s) }

    /// Can't reach the server at all (as opposed to the server saying no).
    static func isUnreachable(_ error: Error) -> Bool {
        guard let e = error as? URLError else { return false }
        return e.code != .cancelled && e.code != .userCancelledAuthentication
    }

    private func request(_ path: String, method: String = "GET", json: Any? = nil, body: Data? = nil) async throws -> Data {
        if demo { return try DemoBudget.shared.api(path, method: method, body: try body ?? json.map { try JSONSerialization.data(withJSONObject: $0) }) }
        guard let base, let url = URL(string: base.absoluteString + path) else { throw ApiError.badURL }
        // the server was just found to be out of reach: don't wait on it again, so saved copies show at once
        if method == "GET", link == .offline, let t = lastProbe, Date().timeIntervalSince(t) < 15 { throw URLError(.cannotConnectToHost) }
        // reads give up quickly when away from home; sending a photo gets longer
        carrySession()
        var req = URLRequest(url: url, timeoutInterval: method == "GET" ? 6 : 60)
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
        do { (data, resp) = try await URLSession.shared.data(for: req); link = .online }
        catch { if Self.isUnreachable(error) { link = .offline; lastProbe = Date() }; throw error }
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 && path != "/api/login" && path != "/api/pair" && Self.isBudgetSignIn(data) { userName = nil; throw ApiError.notSignedIn }
        guard (200..<300).contains(code) else {
            let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw ApiError.server(msg ?? "The server said \(code).")
        }
        return data
    }

    /// Signed in? Someone signed in before shows straight away; the server is asked in the background,
    /// and when it can't be reached they stay signed in with what's saved on the phone.
    /// The budget's currency, and the one this person usually pays in (both set on the website, learned at sign-in).
    nonisolated static var homeCurrency: String { UserDefaults.standard.string(forKey: "homeCurrency") ?? "CAD" }
    nonisolated static var myCurrency: String { UserDefaults.standard.string(forKey: "myCurrency") ?? homeCurrency }
    /// Read Arabic on receipts. Off unless turned on, or this person usually pays in a currency where receipts are often in Arabic.
    nonisolated static var readArabic: Bool {
        if let v = UserDefaults.standard.object(forKey: "readArabic") as? Bool { return v }
        return arabicCurrency
    }
    /// This person usually pays in a currency where receipts are often in Arabic.
    nonisolated static var arabicCurrency: Bool {
        ["EGP", "SAR", "AED", "QAR", "KWD", "BHD", "OMR", "JOD", "LBP", "MAD", "DZD", "TND", "IQD", "SYP", "YER", "LYD", "SDG"].contains(myCurrency)
    }
    /// The Arabic switch is only shown to people it's for: those currencies, or someone who turned it on.
    nonisolated static var offerArabic: Bool { arabicCurrency || UserDefaults.standard.bool(forKey: "readArabic") }

    func checkSession() async {
        if demo { userName = "Alex (demo)"; link = .online; return }
        guard base != nil else { link = .offline; return }
        guard await probe(force: true) else { return }
        do {
            let s = try JSONDecoder().decode(SessionInfo.self, from: try await request("/api/session"))
            userName = s.user?.display_name
            UserDefaults.standard.set(userName, forKey: "userName")
            if s.user != nil, let c = s.currency { UserDefaults.standard.set(c, forKey: "homeCurrency"); UserDefaults.standard.set(s.myCurrency, forKey: "myCurrency") }
            if userName != nil { await learnAddresses() }
        } catch where Self.isUnreachable(error) {
            // away from home: stay "signed in" with what was saved, so the saved numbers and scanning still work
            userName = UserDefaults.standard.string(forKey: "userName")
        } catch {}
    }

    func login(address: String, username: String, password: String) async throws {
        guard let a = Self.cleanAddress(address) else { throw ApiError.badURL }
        serverURL = a
        UserDefaults.standard.set(a, forKey: "serverURL")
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

    /// Signed out on the phone at once. The server is told in the background, and only waited on for a few
    /// seconds: when it can't be reached, signing out mustn't hang (the sign-in is gone from the phone anyway).
    /// The hosted sign-in stopped working on the service's side. Waiting receipts are kept for the next sign-in.
    func hostedEnded() {
        Hosted.session = nil; hosted = false; userName = nil; UserDefaults.standard.removeObject(forKey: "userName")
    }

    func logout() async {
        if demo { demo = false; UserDefaults.standard.set(false, forKey: "demo"); userName = nil; return }
        if hosted {
            await Hosted.signOut(); hosted = false; userName = nil
            UserDefaults.standard.removeObject(forKey: "userName")
            try? FileManager.default.removeItem(at: OfflineStore.outbox); pending = []
            return
        }
        // the sign-in cookie of every address this phone used (home, Tailscale…), so none is left for the next person
        let cookies = (HTTPCookieStorage.shared.cookies ?? []).filter { $0.name == Self.cookie }
        for c in cookies { HTTPCookieStorage.shared.deleteCookie(c) }
        OfflineStore.signOuts += 1
        await WKWebsiteDataStore.default().removeData(ofTypes: [WKWebsiteDataTypeCookies], modifiedSince: .distantPast)
        userName = nil
        UserDefaults.standard.removeObject(forKey: "userName")
        OfflineStore.clearSite()
        // receipts still waiting were this person's: they mustn't be sent as the next one (the screen asked first)
        try? FileManager.default.removeItem(at: OfflineStore.outbox); pending = []
        if let base, let url = URL(string: base.absoluteString + "/api/logout") {
            // each sign-in the phone held ends on the server too
            for value in Set(cookies.map(\.value)) where !value.isEmpty {
                var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 3)
                req.httpMethod = "POST"; req.httpShouldHandleCookies = false
                req.setValue("hf", forHTTPHeaderField: "X-Requested-With")
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.setValue("\(Self.cookie)=\(value)", forHTTPHeaderField: "Cookie")
                req.httpBody = Data("{}".utf8)
                Task.detached { _ = try? await Api.quick.data(for: req) }
            }
        }
        await Reminders.clear()
    }

    /// GET that keeps a copy on the phone, and falls back to it when the server can't be reached. While it's
    /// still unknown whether the server is there, the saved copy is used at once and refreshed behind it.
    /// Only a reply that reads as what was asked for is saved, so a Wi-Fi login page can't replace the good copy.
    private func cachedGet<T: Decodable>(_ path: String, file: String, as: T.Type) async throws -> T {
        let saved = OfflineStore.load(file).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
        let fetch = { [self] () async throws -> T in
            let signOuts = OfflineStore.signOuts
            let d = try await request(path)
            let v = try JSONDecoder().decode(T.self, from: d)
            if OfflineStore.signOuts == signOuts { OfflineStore.save(d, file) } // not if they signed out meanwhile
            return v
        }
        if link != .online, !demo, let saved {
            Task { if await self.probe() { _ = try? await fetch() } }
            return saved
        }
        do { return try await fetch() }
        catch { if Self.isUnreachable(error), let saved { return saved }; throw error }
    }

    func receipts() async throws -> [Receipt] {
        try await cachedGet("/api/receipts", file: "receipts.json", as: [Receipt].self)
    }

    func upload(image: Data?, parsed: ParsedReceipt, ocrText: String) async throws -> UploadResult {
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
        if let d = parsed.date { body["date"] = Self.day.string(from: d) }
        if let t = parsed.total { body["total"] = t }
        if let c = parsed.currency, hosted || c != Self.homeCurrency { body["currency"] = c } // converted on the server
        if hosted, let slot = Hosted.session?.slot { body["hosted_id"] = Hosted.newId(slot: slot) } // kept on a retry
        if let image { body["image"] = image.base64EncodedString() }
        let data = try JSONSerialization.data(withJSONObject: body)
        if demo { return try JSONDecoder().decode(UploadResult.self, from: try await request("/api/receipts", method: "POST", body: data)) }
        // saved on the phone first, so it's done at once; it's sent in the background (and kept if that fails)
        try PendingScan.add(body: data, store: parsed.store, total: parsed.total, date: body["date"] as? String)
        pending = PendingScan.all()
        Task { await self.sendPending() }
        throw ApiError.queued
    }

    private var sending = false
    private var pausedIDs = Set<String>()
    private var pausedAt = Date.distantPast
    /// Send scans that were saved while offline. Safe to call often; stops at the first one that can't get through.
    /// One the server refused (already saved…) is only tried again when asked (Send now), not every 15 seconds.
    func sendPending(retryRefused: Bool = false) async {
        guard !demo, !sending, base != nil || hosted, userName != nil, !PendingScan.all().isEmpty else { return }
        sending = true; defer { sending = false; sendingID = nil; pending = PendingScan.all() }
        if hosted {
            // paused (402, the household's hosted plan): tried again by itself every 10 minutes, so receipts go once it's paid
            let pausedRetry = Date().timeIntervalSince(pausedAt) > 600
            for p in PendingScan.all() where retryRefused || p.lastError == nil || (pausedRetry && pausedIDs.contains(p.id)) {
                guard let body = p.body else { p.remove(); continue }
                sendingID = p.id
                do { try await Hosted.sendReceipt(body); p.remove(); pausedIDs.remove(p.id); pending = PendingScan.all() }
                catch let e as Hosted.Failure {
                    if Hosted.session == nil { hostedEnded(); return }
                    p.noting(e.localizedDescription)
                    if case .paused = e { pausedIDs.insert(p.id); pausedAt = Date(); return }
                }
                catch { return } // couldn't reach the service: kept for later
            }
            return
        }
        guard await probe() else { return }
        for p in PendingScan.all() where retryRefused || p.lastError == nil {
            guard let body = p.body else { p.remove(); continue }
            sendingID = p.id
            do { _ = try await request("/api/receipts", method: "POST", body: body); p.remove(); pending = PendingScan.all() }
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
        try await cachedGet("/api/categories", file: "categories.json", as: [SpendCategory].self)
    }

    func buckets() async throws -> [Bucket] {
        try await cachedGet("/api/buckets", file: "buckets.json", as: [Bucket].self)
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
