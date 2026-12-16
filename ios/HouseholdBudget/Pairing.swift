import SwiftUI
import VisionKit

/// Scans the pairing QR code shown on the computer (Settings > Phones), using Apple's built-in scanner.
struct PairScanner: UIViewControllerRepresentable {
    var onCode: (PairingCode) -> Void
    var onOther: () -> Void

    static var available: Bool { DataScannerViewController.isSupported && DataScannerViewController.isAvailable }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let vc = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced,
                                           isHighlightingEnabled: true)
        vc.delegate = context.coordinator
        try? vc.startScanning()
        return vc
    }
    func updateUIViewController(_ vc: DataScannerViewController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let parent: PairScanner
        var done = false
        init(_ p: PairScanner) { parent = p }
        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for case .barcode(let b) in items {
                guard !done, let text = b.payloadStringValue else { continue }
                if let code = PairingCode.parse(text) { done = true; scanner.stopScanning(); parent.onCode(code) }
                else { parent.onOther() }
            }
        }
    }
}

/// Pair with the budget on a computer: scan its code, or type the 6-digit code and an address.
struct PairView: View {
    @EnvironmentObject var api: Api
    @Environment(\.dismiss) var dismiss
    @State private var typing = !PairScanner.available
    @State private var address = ""
    @State private var code = ""
    @State private var busy = false
    @State private var error: String?
    @State private var hint: String?

    var body: some View {
        NavigationStack {
            Group {
                if busy {
                    VStack(spacing: 12) { ProgressView(); Text("Pairing…") }.frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if typing {
                    Form {
                        Section {
                            TextField("Pairing code", text: $code).keyboardType(.numberPad)
                            TextField("Address, e.g. 192.168.1.20:30080", text: $address)
                                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        } footer: { Text("Both are shown under the QR code on the computer.") }
                        Section {
                            Button("Pair") {
                                let digits = code.filter(\.isNumber)
                                guard let p = PairingCode.parse(#"{"v":1,"kind":"household-budget","addresses":["\#(address.trimmingCharacters(in: .whitespaces))"],"code":"\#(digits)"}"#) else { error = "Enter the 6-digit code and the address."; return }
                                Task { await pair(p) }
                            }.disabled(code.filter(\.isNumber).count != 6 || address.isEmpty)
                        }
                        if let error { Section { Text(error).foregroundStyle(.red) } }
                    }
                } else {
                    ZStack(alignment: .bottom) {
                        PairScanner(onCode: { p in Task { await pair(p) } }, onOther: { hint = "That isn't a Household Budget pairing code." })
                            .ignoresSafeArea()
                        VStack(spacing: 6) {
                            Text("On the computer: Settings, Phones, Pair a phone. Then point the camera at the code.")
                            if let hint { Text(hint).foregroundStyle(.yellow) }
                            if let error { Text(error).foregroundStyle(.red) }
                        }
                        .font(.callout).multilineTextAlignment(.center).padding(12)
                        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12)).padding()
                    }
                }
            }
            .navigationTitle("Pair with your computer").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                if PairScanner.available { ToolbarItem(placement: .primaryAction) { Button(typing ? "Scan instead" : "Type the code") { typing.toggle(); error = nil } } }
            }
        }
    }

    func pair(_ p: PairingCode) async {
        busy = true; error = nil
        do { try await api.pair(p); dismiss() }
        catch { self.error = error.localizedDescription; busy = false; typing = true; code = p.code; address = p.addresses.first ?? address }
    }
}
