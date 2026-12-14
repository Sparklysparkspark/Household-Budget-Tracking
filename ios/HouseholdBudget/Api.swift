import Foundation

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
    let description: String
    let amount: Double
    let score: Int?
    let has_receipt: Int?
}
struct UploadResult: Codable { let receipt: Receipt; let candidates: [Candidate]; let autoLinked: Bool }
struct SessionInfo: Codable { struct User: Codable { let display_name: String }; let user: User? }

enum ApiError: LocalizedError {
    case server(String), notSignedIn, badURL
    var errorDescription: String? {
        switch self {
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

    private var base: URL? {
        var s = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.isEmpty && !s.contains("://") { s = "http://" + s }
        while s.hasSuffix("/") { s.removeLast() }
        return URL(string: s)
    }

    private func request(_ path: String, method: String = "GET", json: Any? = nil) async throws -> Data {
        guard let base, let url = URL(string: base.absoluteString + path) else { throw ApiError.badURL }
        var req = URLRequest(url: url, timeoutInterval: 60)
        req.httpMethod = method
        req.setValue("hf", forHTTPHeaderField: "X-Requested-With")
        if let json {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: json)
        }
        let (data, resp) = try await URLSession.shared.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 && path != "/api/login" { userName = nil; throw ApiError.notSignedIn }
        guard (200..<300).contains(code) else {
            let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw ApiError.server(msg ?? "The server said \(code).")
        }
        return data
    }

    func checkSession() async {
        guard base != nil else { return }
        if let d = try? await request("/api/session"), let s = try? JSONDecoder().decode(SessionInfo.self, from: d) { userName = s.user?.display_name }
    }

    func login(username: String, password: String) async throws {
        UserDefaults.standard.set(serverURL, forKey: "serverURL")
        _ = try await request("/api/login", method: "POST", json: ["username": username, "password": password])
        await checkSession()
    }

    func logout() async {
        _ = try? await request("/api/logout", method: "POST", json: [String: String]())
        userName = nil
    }

    func receipts() async throws -> [Receipt] {
        try JSONDecoder().decode([Receipt].self, from: try await request("/api/receipts"))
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
        ]
        if let d = parsed.date { body["date"] = Self.day.string(from: d) }
        if let t = parsed.total { body["total"] = t }
        if let image { body["image"] = image.base64EncodedString() }
        return try JSONDecoder().decode(UploadResult.self, from: try await request("/api/receipts", method: "POST", json: body))
    }

    /// Your spending categories (Clothing, Household Supplies…), for items that aren't groceries.
    func categories() async throws -> [SpendCategory] {
        try JSONDecoder().decode([SpendCategory].self, from: try await request("/api/categories"))
    }

    func buckets() async throws -> [Bucket] {
        try JSONDecoder().decode([Bucket].self, from: try await request("/api/buckets"))
    }

    /// The server's address, for the Budget tab.
    var baseURL: URL? { base }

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
        f.timeZone = TimeZone(identifier: "UTC"); f.dateFormat = "yyyy-MM-dd"; return f
    }()
}
