import Foundation
import CryptoKit
import Security
import UIKit

/// The hosted service (docs/hosted.md): instead of talking to your own server, the phone posts each receipt as an
/// encrypted action that the household's computers saves. The service only ever holds locked bytes.
/// The sign-in and the household key are kept in the iPhone's Keychain.
enum Hosted {
    struct Session: Codable {
        var service: String
        var token: String
        var key: String        // household key, base64 (Recoverable households only)
        var device: Int
        var slot: Int
        var account: String
        var name: String
        var household: String
    }

    // ---------- Keychain ----------
    private static let item = "hosted-session"
    static var session: Session? {
        get {
            let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: item, kSecReturnData as String: true]
            var out: AnyObject?
            guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
            return try? JSONDecoder().decode(Session.self, from: d)
        }
        set {
            let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: item]
            SecItemDelete(q as CFDictionary)
            guard let newValue, let d = try? JSONEncoder().encode(newValue) else { return }
            var add = q
            add[kSecValueData as String] = d
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(add as CFDictionary, nil)
        }
    }
    static var isOn: Bool { session != nil }
    /// The service the app uses unless another is typed in.
    static let defaultService = "https://householdbudget.app"

    enum Failure: LocalizedError {
        case message(String)
        case paused(String) // 402: the household's hosted plan has run out; receipts stay queued
        var errorDescription: String? { switch self { case .message(let m), .paused(let m): return m } }
    }

    // ---------- the service ----------
    private static func call(_ base: String, _ path: String, method: String = "GET", token: String? = nil, json: Any? = nil, body: Data? = nil, kind: String? = nil) async throws -> Data {
        guard let url = URL(string: base + path) else { throw Failure.message("That service address isn't valid.") }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        req.httpMethod = method
        req.httpShouldHandleCookies = false
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let json { req.httpBody = try JSONSerialization.data(withJSONObject: json); req.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let body { req.httpBody = body; req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type") }
        if let kind { req.setValue(kind, forHTTPHeaderField: "X-Kind") }
        let (data, res) = try await URLSession.shared.data(for: req)
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let msg = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["error"] as? String
            if status == 401, path != "/v1/login" { session = nil }
            if status == 402 { throw Failure.paused(msg ?? "Syncing is paused for this household.") }
            throw Failure.message(msg ?? "The service answered \(status).")
        }
        return data
    }

    /// Sign in with the account made on the service's website. The account has to be in a household already.
    static func signIn(service raw: String, email: String, password: String) async throws -> Session {
        var service = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if !service.contains("://") { service = "https://" + service }
        while service.hasSuffix("/") { service.removeLast() }
        let data = try await call(service, "/v1/login", method: "POST", json: [
            "email": email.trimmingCharacters(in: .whitespaces), "password": password,
            "device": ["name": UIDevice.current.name, "kind": "phone"],
        ])
        guard let j = try JSONSerialization.jsonObject(with: data) as? [String: Any], let token = j["token"] as? String,
              let account = j["account"] as? [String: Any], let device = j["device"] as? [String: Any] else { throw Failure.message("The service gave an answer this app doesn't understand.") }
        guard let hh = j["household"] as? [String: Any], let hid = hh["id"] as? String else {
            throw Failure.message("This account isn't in a household yet. Share a budget from your computer, or accept the invite email, then sign in here.")
        }
        guard let key = j["key"] as? String else {
            throw Failure.message("This household keeps its key on its devices only (Private). Phones can't join a Private household yet.")
        }
        let s = Session(service: service, token: token, key: key, device: device["id"] as? Int ?? 0, slot: device["slot"] as? Int ?? 0,
                        account: "\(account["id"] ?? "")", name: account["name"] as? String ?? email, household: hid)
        guard s.slot > 0 else { throw Failure.message("The service didn't give this phone a place in the household. Try again.") }
        session = s
        return s
    }

    static func signOut() async {
        guard let s = session else { return }
        session = nil
        _ = try? await call(s.service, "/v1/logout", method: "POST", token: s.token, json: [String: Any]())
    }

    // ---------- encryption: byte 1, then AES-256-GCM's 12-byte nonce, ciphertext and 16-byte tag ----------
    static func seal(_ plain: Data, key: Data) throws -> Data {
        let box = try AES.GCM.seal(plain, using: SymmetricKey(data: key))
        guard let combined = box.combined else { throw Failure.message("Couldn't lock the receipt.") }
        return Data([1]) + combined
    }
    static func sha256(_ d: Data) -> String { SHA256.hash(data: d).map { String(format: "%02x", $0) }.joined() }

    /// An id no other device in the household picks: time since 2025 in ms, times 4096, plus this phone's slot.
    static func newId(slot: Int) -> Int {
        let epoch = 1_735_689_600_000.0 // 2025-01-01
        let ms = Int(Date().timeIntervalSince1970 * 1000 - epoch)
        return ms * 4096 + slot
    }

    /// Send a receipt (the JSON the app would post to its own server): the photo as an encrypted blob, the rest as
    /// an encrypted action for the household's computers. Throws when the service can't be reached, so it stays queued.
    static func sendReceipt(_ body: Data) async throws {
        guard let s = session, let key = Data(base64Encoded: s.key) else { throw Failure.message("You're not signed in. Sign in again with your householdbudget.app account.") }
        guard var receipt = try JSONSerialization.jsonObject(with: body) as? [String: Any] else { return }
        var imageSha: String? = nil
        if let b64 = receipt.removeValue(forKey: "image") as? String, let photo = Data(base64Encoded: b64) {
            let sha = sha256(photo)
            _ = try await call(s.service, "/v1/blobs/\(sha)", method: "PUT", token: s.token, body: try seal(photo, key: key))
            imageSha = sha
        }
        // the same receipt sent twice (a lost reply) keeps one id: it's made from the scan's own client id
        let id = (receipt["hosted_id"] as? Int) ?? newId(slot: s.slot)
        receipt.removeValue(forKey: "hosted_id")
        var action: [String: Any] = ["type": "receipt", "id": id, "account": s.account, "body": receipt]
        if let imageSha { action["image"] = imageSha }
        let entry: [String: Any] = ["v": 1, "device": s.device, "kind": "changes", "changes": [Any](), "actions": [action]]
        _ = try await call(s.service, "/v1/entries", method: "POST", token: s.token, body: try seal(try JSONSerialization.data(withJSONObject: entry), key: key), kind: "changes")
    }

    /// Whether the sign-in still works (it ends when the password is reset or the phone is removed on the website).
    static func check() async -> Bool? {
        guard let s = session else { return false }
        do { _ = try await call(s.service, "/v1/me", token: s.token); return true }
        catch { return session == nil ? false : nil } // nil: couldn't reach the service
    }
}
