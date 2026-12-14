import SwiftUI

/// Add an expense as a regular transaction: on its own, or from a receipt (then linked to it).
struct ExpenseForm: View {
    @EnvironmentObject var api: Api
    @Environment(\.dismiss) var dismiss
    var receipt: Receipt? = nil
    var onDone: () async -> Void

    @State private var description = ""
    @State private var amountText = ""
    @State private var date = Date()
    @State private var categoryId: Int?
    @AppStorage("lastAccount") private var account = ""
    @State private var note = ""
    @State private var categories: [SpendCategory] = []
    @State private var saving = false
    @State private var error: String?

    /// yyyy-MM-dd in this phone's own time zone (so "today" is today here).
    static let local: DateFormatter = {
        let f = DateFormatter(); f.calendar = Calendar(identifier: .gregorian); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"; return f
    }()

    var amount: Double? { Double(amountText.replacingOccurrences(of: ",", with: ".").replacingOccurrences(of: "$", with: "")) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("What it was (e.g. Save-On weekly shop)", text: $description)
                    HStack {
                        Text("Amount"); Spacer()
                        TextField("0.00", text: $amountText).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                            .disabled(receipt != nil)
                    }
                    DatePicker("Date", selection: $date, displayedComponents: .date)
                } footer: { Text("The date decides which month it counts in. A refund is a negative amount.") }
                Section {
                    Picker("Category", selection: $categoryId) {
                        Text("Choose…").tag(Int?.none)
                        ForEach(categories) { c in Text(c.name).tag(Int?.some(c.id)) }
                    }
                    TextField("Account (e.g. Visa, Chequing)", text: $account)
                    TextField("Note", text: $note)
                } footer: {
                    if receipt != nil { Text("The receipt is attached to it. If the same purchase later arrives in a bank import, it's skipped only if the details match, so check for doubles.") }
                }
                if let error { Section { Text(error).foregroundStyle(.red) } }
            }
            .navigationTitle(receipt == nil ? "Add an expense" : "Add as a transaction")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Save") { Task { await save() } }
                        .disabled(saving || amount == nil || description.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .task {
                categories = (try? await api.categories()) ?? []
                if let r = receipt {
                    description = r.store
                    if let t = r.total { amountText = String(format: "%.2f", t) }
                    if let d = r.date, let parsed = Self.local.date(from: d) { date = parsed }
                }
            }
        }
    }

    func save() async {
        guard let amount else { return }
        saving = true; defer { saving = false }
        let day = Self.local.string(from: date)
        do {
            if let r = receipt {
                try await api.addTransaction(fromReceipt: r.id, date: day, description: description, categoryId: categoryId, account: account, note: note)
            } else {
                try await api.addTransaction(date: day, description: description, amount: amount, categoryId: categoryId, account: account, note: note)
            }
            await onDone(); dismiss()
        } catch { self.error = error.localizedDescription }
    }
}
