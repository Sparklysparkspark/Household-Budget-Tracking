import SwiftUI

@main
struct HouseholdBudgetApp: App {
    @StateObject private var api = Api()
    var body: some Scene {
        WindowGroup {
            RootView().environmentObject(api)
        }
    }
}

struct RootView: View {
    @EnvironmentObject var api: Api
    @Environment(\.scenePhase) private var phase
    @State private var checked = false
    var body: some View {
        Group {
            if !checked { ProgressView() }
            else if api.userName == nil { LoginView() }
            else {
                TabView {
                    BudgetView().tabItem { Label("Budget", systemImage: "chart.bar.xaxis") }
                    HomeView().tabItem { Label("Receipts", systemImage: "doc.text.viewfinder") }
                }
            }
        }
        .task { await api.checkSession(); checked = true; await api.sendPending() }
        // coming back to the app: try to send anything that was scanned offline
        .onChange(of: phase) { _, p in
            if p == .active { Task { await api.sendPending() } }
            api.keepRetrying(p == .active && !api.pending.isEmpty)
        }
        .onChange(of: api.pending.count) { _, n in api.keepRetrying(phase == .active && n > 0) }
    }
}

struct LoginView: View {
    @EnvironmentObject var api: Api
    @State private var username = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    @State private var pairing = false
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Button { pairing = true } label: { Label("Scan pairing code", systemImage: "qrcode.viewfinder").font(.headline) }
                } footer: { Text("On the computer with the budget: Settings, Phones, Pair a phone. Nothing to type.") }
                Section {
                    TextField("Address, e.g. 192.168.1.20:30080", text: $api.serverURL, axis: .vertical)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .accessibilityLabel("Server address")
                } header: { Text("Or sign in with a password") } footer: { Text("The address you open Household Budget at in a browser. At home that's your NAS's IP with :30080; with Tailscale it's nas:30080, which also works away from home.") }
                Section("Account") {
                    TextField("Username", text: $username).textContentType(.username).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("Password", text: $password).textContentType(.password)
                }
                if let error { Section { Text(error).foregroundStyle(.red) } }
                Section {
                    Button(busy ? "Signing in…" : "Sign in") {
                        busy = true; error = nil
                        Task {
                            do { try await api.login(username: username, password: password) } catch { self.error = error.localizedDescription }
                            busy = false
                        }
                    }.disabled(busy || username.isEmpty || password.isEmpty || api.serverURL.isEmpty)
                }
                Section {
                    Button { api.startDemo() } label: { Label("Try the demo", systemImage: "sparkles") }
                } header: { Text("Just looking?") } footer: { Text("A made-up household's budget, so you can see what the app does before setting up your own. Nothing you do in the demo is saved.") }
            }
            .navigationTitle("Budget")
            .sheet(isPresented: $pairing) { PairView() }
        }
    }
}
