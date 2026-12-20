import SwiftUI

/// A strip under the title of each tab saying whether the budget can be reached: connecting, can't connect
/// (showing what's saved, and trying again), or sending receipts that were saved on the phone.
struct ConnectionBanner: View {
    @EnvironmentObject var api: Api
    var body: some View {
        if let text = Self.text(link: api.link, demo: api.demo, savedAt: OfflineStore.siteSaved, waiting: api.pending.count) {
            HStack(spacing: 10) {
                if api.link == .checking || (api.link == .online && !api.pending.isEmpty) { ProgressView().controlSize(.small) }
                else { Image(systemName: "wifi.slash").accessibilityHidden(true) }
                Text(text).font(.footnote.weight(.medium)).frame(maxWidth: .infinity, alignment: .leading)
                if api.link == .offline {
                    Button("Retry") { Task { _ = await api.probe(force: true) } }.font(.footnote.weight(.semibold)).buttonStyle(.bordered).controlSize(.small)
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(api.link == .offline ? Color.orange.opacity(0.18) : Color.secondary.opacity(0.12))
            .accessibilityElement(children: .combine)
        }
    }

    /// What the strip says, or nil for nothing to say (connected and nothing waiting, or the demo).
    static func text(link: Api.Link, demo: Bool, savedAt: Date?, waiting: Int, now: Date = Date()) -> String? {
        if demo { return nil }
        let receipts = waiting == 1 ? "1 receipt" : "\(waiting) receipts"
        switch link {
        case .checking: return "Connecting to your budget…"
        case .online: return waiting > 0 ? "Sending \(receipts)…" : nil
        case .offline:
            let saved = savedAt.map { "Showing what was saved \(relative.localizedString(for: $0, relativeTo: now))" } ?? "Nothing is saved on this phone yet"
            return "Can't reach your budget. \(saved). Trying again…" + (waiting > 0 ? " \(receipts) waiting to send." : "")
        }
    }
}

private let relative: RelativeDateTimeFormatter = {
    let f = RelativeDateTimeFormatter(); f.unitsStyle = .full; f.dateTimeStyle = .named; return f
}()
