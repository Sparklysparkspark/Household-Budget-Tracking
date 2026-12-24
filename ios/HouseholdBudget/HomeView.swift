import SwiftUI
import PhotosUI
import VisionKit

/// A photo taken or picked, read on the phone, waiting for review.
struct Scan: Identifiable {
    let id = UUID()
    let image: UIImage
    let lines: [String]
    var parsed: ParsedReceipt
}

struct HomeView: View {
    @EnvironmentObject var api: Api
    @State private var receipts: [Receipt] = []
    @State private var showScanner = false
    @State private var scannedPages: [UIImage] = []   // several pages: ask how to treat them
    @State private var askPages = false
    @State private var queue: [UIImage] = []           // separate receipts still to review
    @State private var deleting: Receipt?
    @State private var addingExpense = false
    @State private var picked: PhotosPickerItem?
    @State private var scan: Scan?
    @State private var reading = false
    @State private var error: String?
    @State private var matching: Receipt?
    @AppStorage("hideAmounts") private var hideAmounts = false

    var body: some View {
        NavigationStack {
            List {
                if !api.pending.isEmpty {
                    Section {
                        ForEach(api.pending) { p in
                            HStack {
                                VStack(alignment: .leading) {
                                    Text(p.store.isEmpty ? "Receipt" : p.store).font(.body.weight(.medium))
                                    Text(p.lastError ?? "Scanned \(p.savedAt.formatted(date: .abbreviated, time: .shortened))").font(.caption).foregroundStyle(p.lastError == nil ? Color.secondary : Color.red)
                                }
                                Spacer()
                                if let t = p.total { Text(t, format: .currency(code: "CAD")).blur(radius: hideAmounts ? 6 : 0) }
                            }
                            .swipeActions {
                                // not while it's being sent: the budget would save it anyway
                                if api.sendingID != p.id {
                                    Button(role: .destructive) { p.remove(); api.pending = PendingScan.all() } label: { Label("Delete", systemImage: "trash") }
                                }
                                if p.lastError?.contains("already saved") == true {
                                    Button { Task { do { try await api.sendAnyway(p) } catch { self.error = error.localizedDescription } } } label: { Label("Save anyway", systemImage: "square.and.arrow.up") }.tint(.blue)
                                }
                            }
                        }
                        Button { Task { await api.probe(force: true); await api.sendPending(retryRefused: true); await load() } } label: { Label("Send now", systemImage: "arrow.up.circle") }
                    } header: { Text("Waiting to send (\(api.pending.count))") } footer: { Text("Saved on this phone. They go to your budget in the background, and are matched to their purchase there.") }
                }
                Section {
                    Button { showScanner = true } label: { Label("Scan a receipt", systemImage: "doc.viewfinder").font(.headline) }
                        .disabled(!VNDocumentCameraViewController.isSupported)
                    PhotosPicker(selection: $picked, matching: .images) { Label("Choose a photo or screenshot", systemImage: "photo") }
                    if reading { HStack { ProgressView(); Text("Reading the receipt…") } }
                    if !queue.isEmpty { Text("\(queue.count) more receipt\(queue.count == 1 ? "" : "s") to review after this one").font(.caption).foregroundStyle(.secondary) }
                    if let error { Text(error).foregroundStyle(.red) }
                } footer: {
                    Text("Works with a screenshot of an emailed receipt too. It is read on this phone, sent to your budget, and matched to its expense, now or once the bank transaction is imported.")
                }
                Section("Recent receipts") {
                    if receipts.isEmpty { Text("None yet.").foregroundStyle(.secondary) }
                    ForEach(receipts) { r in
                        Button { matching = r } label: { ReceiptRow(r: r, hide: hideAmounts) }.tint(.primary)
                            .swipeActions { Button(role: .destructive) { deleting = r } label: { Label("Delete", systemImage: "trash") } }
                            .contextMenu { Button(role: .destructive) { deleting = r } label: { Label("Delete receipt", systemImage: "trash") } }
                    }
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) { ConnectionBanner() }
            .navigationTitle("Receipts")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { hideAmounts.toggle() } label: { Image(systemName: hideAmounts ? "eye.slash" : "eye") }
                        .accessibilityLabel(hideAmounts ? "Show amounts" : "Hide amounts")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { addingExpense = true } label: { Image(systemName: "plus") }.accessibilityLabel("Add an expense")
                }
                ToolbarItem(placement: .topBarTrailing) { AccountMenu() }
            }
            .refreshable { _ = await api.probe(force: true); await load() }
            .task { await load() }
            // back in touch with the server, or a waiting receipt was sent: show the fresh list
            .onChange(of: api.backOnline) { _, _ in Task { await load() } }
            .onChange(of: api.pending.count) { old, new in if new < old { Task { receipts = (try? await api.receipts()) ?? receipts } } }
            .fullScreenCover(isPresented: $showScanner) {
                DocumentScanner { pages in
                    showScanner = false
                    if pages.count > 1 { scannedPages = pages; askPages = true }
                    else if let img = pages.first { Task { await read(img) } }
                } onCancel: { showScanner = false }
                .ignoresSafeArea()
            }
            .onChange(of: picked) { _, item in
                guard let item else { return }
                Task {
                    if let data = try? await item.loadTransferable(type: Data.self), let img = UIImage(data: data) { await read(img) }
                    picked = nil
                }
            }
            .sheet(item: $scan, onDismiss: { Task { await next() } }) { s in ReviewView(scan: s) { await load() } }
            .confirmationDialog("Delete this receipt?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { r in
                Button("Delete", role: .destructive) { Task {
                    do { try await api.deleteReceipt(r.id); await load() } catch { self.error = error.localizedDescription }
                    deleting = nil
                } }
            } message: { r in Text("\(r.store.isEmpty ? "This receipt" : r.store) and its photo are removed. Any matched transaction stays.") }
            .confirmationDialog("You scanned \(scannedPages.count) pages", isPresented: $askPages, titleVisibility: .visible) {
                Button("\(scannedPages.count) separate receipts") { queue = scannedPages; scannedPages = []; Task { await next() } }
                Button("One long receipt") { let pages = scannedPages; scannedPages = []; if let img = UIImage.stacked(pages) { Task { await read(img) } } }
                Button("Cancel", role: .cancel) { scannedPages = [] }
            } message: { Text("Separate receipts are reviewed one after another.") }
            .sheet(isPresented: $addingExpense) { ExpenseForm { await load() } }
            .sheet(item: $matching) { r in MatchView(receipt: r) { await load() } }
        }
    }

    func load() async {
        await api.sendPending()
        do { receipts = try await api.receipts(); error = nil }
        catch where Api.isUnreachable(error) { self.error = nil } // the offline note above says so; keep the last list
        catch { self.error = error.localizedDescription }
    }

    /// Review the next receipt in the queue, if any.
    func next() async {
        guard scan == nil, !queue.isEmpty else { return }
        await read(queue.removeFirst())
    }

    func read(_ img: UIImage) async {
        reading = true; defer { reading = false }
        do {
            let lines = try await OCR.lines(in: img)
            scan = Scan(image: img, lines: lines, parsed: ReceiptParser.parse(lines: lines))
        } catch { self.error = "Couldn't read that photo: \(error.localizedDescription)" }
    }
}

/// Who's signed in, and signing out (or leaving the demo).
struct AccountMenu: View {
    @EnvironmentObject var api: Api
    @State private var addresses = false
    @State private var confirmSignOut = false
    var body: some View {
        Menu {
            Text(api.demo ? "Trying the demo" : api.hosted ? "\(api.userName ?? "") · hosted service" : "Signed in as \(api.userName ?? "")")
            if !api.demo && !api.hosted { Button { addresses = true } label: { Label("Server addresses", systemImage: "network") } }
            if Api.offerArabic && !api.demo {
                Toggle(isOn: Binding(get: { Api.readArabic }, set: { UserDefaults.standard.set($0, forKey: "readArabic") })) {
                    Label("Read Arabic receipts", systemImage: "character.book.closed")
                }
            }
            if api.hosted, let s = Hosted.session, let url = URL(string: s.service + "/account.html#delete") {
                // the account page on the service's website: signed in there, deleting asks for the password again
                Link(destination: url) { Label("Manage or delete account", systemImage: "person.crop.circle.badge.xmark") }
            }
            Button(api.demo ? "Leave the demo" : "Sign out", role: .destructive) {
                if api.pending.isEmpty { Task { await api.logout() } } else { confirmSignOut = true }
            }
        } label: { Image(systemName: "person.crop.circle") }
        .accessibilityLabel("Account")
        .sheet(isPresented: $addresses) { AddressesView() }
        // waiting receipts are this person's, so signing out deletes them: say so first
        .confirmationDialog("Sign out?", isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button("Sign out and delete them", role: .destructive) { Task { await api.logout() } }
            Button("Cancel", role: .cancel) {}
        } message: { Text("\(api.pending.count) receipt\(api.pending.count == 1 ? " hasn't" : "s haven't") been sent to your budget yet. Signing out deletes \(api.pending.count == 1 ? "it" : "them") from this phone.") }
    }
}

/// Where the phone looks for your budget: the address in use and the others it tries (home network,
/// Tailscale). All are tried at once and whichever answers is used, so it switches on its own.
struct AddressesView: View {
    @EnvironmentObject var api: Api
    @Environment(\.dismiss) private var dismiss
    @State private var newAddress = ""
    @State private var checking = false
    @State private var badAddress = false
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Status", value: api.link == .online ? "Connected" : api.link == .checking ? "Connecting…" : "Can't reach your budget")
                    Button { Task { checking = true; _ = await api.probe(force: true); checking = false } } label: {
                        HStack { Text("Check now"); if checking { Spacer(); ProgressView() } }
                    }.disabled(checking)
                }
                Section {
                    Text(api.serverURL.isEmpty ? "None" : api.serverURL).textSelection(.enabled)
                } header: { Text("In use") }
                Section {
                    ForEach(api.otherAddresses, id: \.self) { a in Text(a).textSelection(.enabled) }
                        .onDelete { idx in let list = api.otherAddresses; idx.map { list[$0] }.forEach(api.removeAddress) }
                    if api.otherAddresses.isEmpty { Text("None yet").foregroundStyle(.secondary) }
                    HStack {
                        TextField("e.g. nas.your-tailnet.ts.net:30080", text: $newAddress)
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .accessibilityLabel("New address")
                            .onSubmit(add)
                        Button("Add", action: add).disabled(newAddress.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                    if badAddress { Text("That isn't an address. Type it like 100.64.1.2:30080 or nas.your-tailnet.ts.net:30080.").font(.footnote).foregroundStyle(.red) }
                } header: { Text("Also tried") } footer: {
                    Text("When the address in use doesn't answer, these are tried too, all at once, and the first that answers is used. Add your Tailscale address (the NAS's Tailscale name or 100.x.x.x address, with :30080) and the app switches to it on its own when you're away from home, and back at home. Addresses are also learned from the server and from pairing.")
                }
            }
            .navigationTitle("Server addresses")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
    func add() {
        badAddress = !api.addAddress(newAddress)
        guard !badAddress else { return }
        newAddress = ""
        Task { _ = await api.probe(force: true) }
    }
}

struct ReceiptRow: View {
    let r: Receipt
    var hide = false
    var day: String {
        guard let d = r.date, let date = Api.day.date(from: d) else { return "No date" }
        return date.formatted(date: .abbreviated, time: .omitted)
    }
    var body: some View {
        HStack {
            VStack(alignment: .leading) {
                Text(r.store.isEmpty ? "Receipt" : r.store).font(.body.weight(.medium))
                Text("\(day) · \(r.items.count) items").font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            VStack(alignment: .trailing) {
                if let t = r.total {
                    Text(t, format: .currency(code: "CAD")).blur(radius: hide ? 6 : 0)
                        .accessibilityLabel(hide ? "Amount hidden" : t.formatted(.currency(code: "CAD")))
                }
                // the icon carries the colour; the words stay readable grey
                Label(r.tx_id == nil ? "Needs a match" : "Matched", systemImage: r.tx_id == nil ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                    .labelStyle(StatusLabel(color: r.tx_id == nil ? .orange : .green))
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the receipt to match it to a purchase")
    }
}

/// Small status text with a coloured icon, so the colour isn't the only signal and the text has enough contrast.
struct StatusLabel: LabelStyle {
    let color: Color
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 3) { configuration.icon.foregroundStyle(color); configuration.title.foregroundStyle(.secondary) }.font(.caption)
    }
}

/// "Done" messages: a green tick with normal text (green text is hard to read on white).
struct DoneLabel: View {
    let text: String
    var body: some View {
        Label { Text(text) } icon: { Image(systemName: "checkmark.circle.fill").foregroundStyle(.green) }
    }
}

/// VisionKit's document camera: finds the receipt edges and flattens it.
struct DocumentScanner: UIViewControllerRepresentable {
    var onScan: ([UIImage]) -> Void
    var onCancel: () -> Void
    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let vc = VNDocumentCameraViewController(); vc.delegate = context.coordinator; return vc
    }
    func updateUIViewController(_ vc: VNDocumentCameraViewController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
        let parent: DocumentScanner
        init(_ p: DocumentScanner) { parent = p }
        func documentCameraViewController(_ c: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
            parent.onScan((0..<scan.pageCount).map { scan.imageOfPage(at: $0) })
        }
        func documentCameraViewControllerDidCancel(_ c: VNDocumentCameraViewController) { parent.onCancel() }
        func documentCameraViewController(_ c: VNDocumentCameraViewController, didFailWithError error: Error) { parent.onCancel() }
    }
}
