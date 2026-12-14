import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

/// One of your grocery buckets, as set in the website's Settings.
struct Bucket: Codable, Hashable, Identifiable {
    let id: Int
    var name: String
    var description: String
    var budget: Double?
    var builtin: String?
}

/// Suggests a bucket for each receipt item with Apple's on-device model
/// (Apple Intelligence). Runs on the phone; nothing is sent anywhere.
/// Returns nil for an item when the model isn't available, so the server's own
/// rules decide instead. Corrections you've made before always win on the server.
enum Categorizer {
    static var isAvailable: Bool {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, macOS 26.0, *) {
            if case .available = SystemLanguageModel.default.availability { return true }
        }
        #endif
        return false
    }

    static func instructions(_ buckets: [Bucket]) -> String {
        let list = buckets.map { b in b.description.isEmpty ? "- \(b.name)" : "- \(b.name): \(b.description)" }.joined(separator: "\n")
        return """
        You sort lines from Canadian grocery receipts (Costco, Superstore, Save-On-Foods, Safeway) into one bucket.
        Lines are abbreviated and often cut off at about 12 characters: KS = Kirkland Signature, PC = President's Choice, \
        NN = No Name, ORG = organic, FRZ = frozen, CHKN = chicken, GRND = ground, CHED = cheddar, YOG = yogurt, \
        BRD = bread, CRM = cream, FLT = fillet, BNLS = boneless, POT = potatoes.
        First say in plain words what the item most likely is, then pick the bucket for that kind of product.
        Go by what the product is, not by single words in its name: baby spinach is a vegetable.
        Fees and bottle deposits go in the last bucket. If you can't tell what it is, pick the last bucket.

        Buckets:
        \(list)
        """
    }

    /// Suggested bucket name per item (same order as `names`).
    static func suggest(_ names: [String], buckets: [Bucket]) async -> [String?] {
        guard !buckets.isEmpty, !names.isEmpty else { return names.map { _ in nil } }
        #if canImport(FoundationModels)
        if #available(iOS 26.0, macOS 26.0, *), isAvailable {
            let bucketNames = buckets.map(\.name)
            let schema: GenerationSchema
            do {
                let pick = DynamicGenerationSchema(name: "Pick", properties: [
                    .init(name: "meaning", description: "What the item most likely is, in plain words", schema: .init(type: String.self)),
                    .init(name: "bucket", schema: .init(name: "Bucket", anyOf: bucketNames)),
                ])
                schema = try GenerationSchema(root: pick, dependencies: [])
            } catch { return names.map { _ in nil } }
            let text = instructions(buckets)
            var out: [String?] = []
            for name in names {
                // a fresh session per item keeps items from influencing each other
                let session = LanguageModelSession(instructions: text)
                do {
                    let r = try await session.respond(to: "Receipt line: \(name)", schema: schema, options: GenerationOptions(temperature: 0))
                    let b = try r.content.value(String.self, forProperty: "bucket")
                    out.append(bucketNames.contains(b) ? b : nil)
                } catch {
                    out.append(nil)
                }
            }
            return out
        }
        #endif
        return names.map { _ in nil }
    }
}
