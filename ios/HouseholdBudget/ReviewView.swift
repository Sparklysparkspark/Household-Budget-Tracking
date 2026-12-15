import SwiftUI

/// Check and fix what was read, then send it.
struct ReviewView: View {
    @EnvironmentObject var api: Api
    @Environment(\.dismiss) var dismiss
    let scan: Scan
    var onDone: () async -> Void
    @State private var r: ParsedReceipt
    @State private var hasDate: Bool
    @State private var totalText: String
    @State private var sending = false
    @State private var error: String?
    @State private var lookAlike: String? // the server says one like this is already saved
    @State private var result: UploadResult?
    @State private var buckets: [Bucket] = []
    @State private var categories: [SpendCategory] = []
    @State private var sorting = false

    init(scan: Scan, onDone: @escaping () async -> Void) {
        self.scan = scan; self.onDone = onDone
        _r = State(initialValue: scan.parsed)
        _hasDate = State(initialValue: scan.parsed.date != nil)
        _totalText = State(initialValue: scan.parsed.total.map { String(format: "%.2f", $0) } ?? "")
    }

    var itemsSum: Double { r.items.reduce(0) { $0 + $1.amount } }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Image(uiImage: scan.image).resizable().scaledToFit().frame(maxHeight: 220).frame(maxWidth: .infinity)
                }
                Section("Receipt") {
                    TextField("Store", text: $r.store)
                    Toggle("Has a date", isOn: $hasDate)
                    if hasDate { DatePicker("Date", selection: Binding(get: { r.date ?? Date() }, set: { r.date = $0 }), displayedComponents: .date) }
                    HStack { Text("Total"); Spacer(); TextField("0.00", text: $totalText).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                }
                Section {
                    ForEach($r.items) { $item in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                TextField("Item", text: $item.name)
                                TextField("0.00", value: $item.amount, format: .number.precision(.fractionLength(2)))
                                    .keyboardType(.numbersAndPunctuation).multilineTextAlignment(.trailing).frame(width: 90, height: 44)
                                    .accessibilityLabel("Amount")
                            }
                            if !buckets.isEmpty {
                                Menu {
                                    Section("Grocery buckets") {
                                        ForEach(buckets) { b in
                                            Button(b.name) { item.bucket = b.name; item.categoryId = nil; item.categoryName = nil; item.chosen = true }
                                        }
                                    }
                                    if !categories.isEmpty {
                                        Section("Spending categories") {
                                            ForEach(categories) { c in
                                                Button(c.name) { item.categoryId = c.id; item.categoryName = c.name; item.chosen = true }
                                            }
                                        }
                                    }
                                } label: {
                                    Label(item.categoryName ?? item.bucket ?? (sorting ? "Sorting…" : "Choose a bucket or category"), systemImage: item.chosen ? "checkmark.circle.fill" : "tag")
                                        .font(.subheadline)
                                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                        .contentShape(Rectangle())
                                }
                                .accessibilityLabel("Bucket for \(item.name.isEmpty ? "this item" : item.name): \(item.categoryName ?? item.bucket ?? "none")")
                            }
                        }
                    }
                    .onDelete { r.items.remove(atOffsets: $0) }
                    Button("Add item") { r.items.append(ParsedItem(name: "", amount: 0)) }
                } header: { Text("Items (\(r.items.count))") } footer: {
                    if sorting { Text("Sorting items into buckets on this phone…") }
                    if let t = Double(totalText) {
                        Text("Items add up to \(itemsSum, format: .currency(code: "CAD")). The rest of the \(t, format: .currency(code: "CAD")) total is usually tax.")
                    }
                }
                if let error { Section { Text(error).foregroundStyle(.red) } }
            }
            .task { await sortItems() }
            .navigationTitle("Check receipt")
            .alert("Already saved?", isPresented: Binding(get: { lookAlike != nil }, set: { if !$0 { lookAlike = nil } })) {
                Button("Save anyway") { Task { await send(anyway: true) } }
                Button("Don't save", role: .cancel) {}
            } message: { Text(lookAlike ?? "") }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button(sending ? "Sending…" : "Send") { Task { await send() } }.disabled(sending) }
            }
            .sheet(item: Binding(get: { result.map { ResultBox(result: $0) } }, set: { if $0 == nil { result = nil } })) { box in
                MatchView(receipt: box.result.receipt, initial: box.result.candidates, autoLinked: box.result.autoLinked) {
                    await onDone(); dismiss()
                }
            }
        }
    }

    /// Fill in a bucket for each item with the on-phone model. Your past
    /// corrections still win on the server, and anything you pick here is kept.
    func sortItems() async {
        categories = (try? await api.categories()) ?? []
        guard let list = try? await api.buckets(), !list.isEmpty else { return }
        buckets = list
        guard Categorizer.isAvailable else { return }
        sorting = true; defer { sorting = false }
        let ids = r.items.map(\.id)
        let picks = await Categorizer.suggest(r.items.map(\.name), buckets: list)
        for (id, pick) in zip(ids, picks) {
            if let i = r.items.firstIndex(where: { $0.id == id }), !r.items[i].chosen, let pick { r.items[i].bucket = pick }
        }
    }

    func send(anyway: Bool = false) async {
        sending = true; defer { sending = false }
        var p = r
        p.total = Double(totalText.replacingOccurrences(of: ",", with: "."))
        if !hasDate { p.date = nil }
        p.items = p.items.filter { !$0.name.trimmingCharacters(in: .whitespaces).isEmpty }
        do { result = try await api.upload(image: scan.image.uploadJPEG(), parsed: p, ocrText: scan.lines.joined(separator: "\n"), allowDuplicate: anyway) }
        catch ApiError.queued { await onDone(); dismiss() } // kept on the phone; Receipts shows it under "Waiting to send"
        catch ApiError.server(let msg) where msg.contains("already saved") { lookAlike = msg }
        catch { self.error = error.localizedDescription }
    }
}

struct ResultBox: Identifiable { let result: UploadResult; var id: Int { result.receipt.id } }

/// Shows which expense the receipt was matched to, or lets you pick one.
struct MatchView: View {
    @EnvironmentObject var api: Api
    @Environment(\.dismiss) var dismiss
    let receipt: Receipt
    var initial: [Candidate]? = nil
    var autoLinked = false
    var onDone: () async -> Void
    @State private var cands: [Candidate] = []
    @State private var linked: Int?
    @State private var paidCash = false
    @State private var addingTx = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if let c = cands.first(where: { $0.id == linked }) {
                    Section { Label("Matched to \(c.description)", systemImage: "checkmark.circle.fill").foregroundStyle(.green) }
                        footer: { Text("Wrong one? Pick another below.") }
                } else if linked != nil {
                    Section { Label("Matched to an expense", systemImage: "checkmark.circle.fill").foregroundStyle(.green) }
                        footer: { Text("To change it, pick one below.") }
                } else if cands.isEmpty {
                    Section { Text("No expense matches yet. It's kept, and matched automatically once the bank transaction is imported.") }
                }
                if linked == nil && !paidCash {
                    Section {
                        Button { Task {
                            do { try await api.markCash(receipt: receipt.id); paidCash = true } catch { self.error = error.localizedDescription }
                        } } label: { Label("Paid cash: add the expense", systemImage: "banknote") }
                        Button { addingTx = true } label: { Label("Add as a transaction…", systemImage: "plus.circle") }
                    } footer: { Text("For cash, or anything that won't show up in a bank import. \"Add as a transaction\" lets you set the date, category, account and a label.") }
                } else if paidCash {
                    Section { Label("Added as an expense", systemImage: "checkmark.circle.fill").foregroundStyle(.green) }
                }
                Section("Expenses around that date") {
                    ForEach(cands) { c in
                        Button {
                            Task {
                                do { try await api.link(receipt: receipt.id, to: c.id); linked = c.id } catch { self.error = error.localizedDescription }
                            }
                        } label: {
                            HStack {
                                VStack(alignment: .leading) { Text(c.description).lineLimit(1); Text(c.far == true ? "\(c.date) · same amount, different date" : c.date).font(.caption).foregroundStyle(.secondary) }
                                Spacer()
                                Text(c.amount, format: .currency(code: "CAD"))
                                if c.id == linked { Image(systemName: "checkmark").foregroundStyle(.green) }
                            }
                        }.tint(.primary)
                    }
                }
                if let error { Section { Text(error).foregroundStyle(.red) } }
            }
            .sheet(isPresented: $addingTx) { ExpenseForm(receipt: receipt) { paidCash = true } }
            .navigationTitle(receipt.store.isEmpty ? "Receipt" : receipt.store)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { Task { await onDone(); dismiss() } } } }
            .task {
                linked = receipt.tx_id
                if let initial { cands = initial } else { cands = (try? await api.candidates(receipt: receipt.id)) ?? [] }
            }
        }
    }
}
