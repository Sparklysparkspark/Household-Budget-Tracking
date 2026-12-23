import SwiftUI

@main
struct HouseholdBudgetApp: App {
    @StateObject private var api = Api()
    var body: some Scene {
        WindowGroup {
            RootView().environmentObject(api)
        }
        // now and then, refresh the instalment reminders' amounts without the app being opened
        .backgroundTask(.appRefresh(Reminders.refreshTask)) {
            await api.refreshReminders(ask: false)
            Reminders.scheduleBackgroundRefresh()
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
        .task {
            // someone signed in before: open straight away on what's saved, and check with the server behind it
            if api.demo { api.userName = "Alex (demo)" }
            if api.userName != nil { checked = true }
            await api.checkSession(); checked = true
            api.watch(phase == .active)
            await api.sendPending(); await api.refreshReminders()
        }
        // coming back to the app: look for the server again, send anything waiting, and refresh the reminders
        .onChange(of: phase) { _, p in
            if p == .active { Task { if await api.probe(force: true) { await api.sendPending() }; await api.refreshReminders() } }
            if p == .background { Reminders.scheduleBackgroundRefresh() }
            api.watch(p == .active)
        }
        // signing in (or someone else signing in) brings that person's reminders; signing out takes them away
        .onChange(of: api.userName) { _, _ in Task { await api.refreshReminders() }; api.watch(phase == .active) }
    }
}

struct LoginView: View {
    @EnvironmentObject var api: Api
    @State private var username = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    @State private var pairing = false
    // typed here and only used when Sign in is tapped, so background checks can't change it while typing
    @State private var address = UserDefaults.standard.string(forKey: "serverURL") ?? ""
    @State private var hostedSheet = false
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Button { pairing = true } label: { Label("Scan pairing code", systemImage: "qrcode.viewfinder").font(.headline) }
                } footer: { Text("On the computer with the budget: Settings, Phones, Pair a phone. Nothing to type.") }
                Section {
                    TextField("Address, e.g. 192.168.1.20:30080", text: $address, axis: .vertical)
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
                            do { try await api.login(address: address, username: username, password: password) } catch { self.error = error.localizedDescription }
                            busy = false
                        }
                    }.disabled(busy || username.isEmpty || password.isEmpty || address.isEmpty)
                }
                Section {
                    Button { hostedSheet = true } label: { Label("Sign in to the hosted service", systemImage: "icloud.and.arrow.up") }
                } header: { Text("No server of your own?") } footer: { Text("Sign in with the account your household's budget is shared through. Receipts you scan are locked on this phone and sent to your computer through the service.") }
                Section {
                    Button { api.startDemo() } label: { Label("Try the demo", systemImage: "sparkles") }
                } header: { Text("Just looking?") } footer: { Text("A made-up household's budget, so you can see what the app does before setting up your own. Nothing you do in the demo is saved.") }
            }
            .navigationTitle("Budget")
            .sheet(isPresented: $pairing) { PairView() }
            .sheet(isPresented: $hostedSheet) { HostedLoginView() }
        }
    }
}

struct HostedLoginView: View {
    @EnvironmentObject var api: Api
    @Environment(\.dismiss) private var dismiss
    @State private var service = UserDefaults.standard.string(forKey: "hostedService") ?? Hosted.defaultService
    @State private var email = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Service address", text: $service).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                } footer: { Text("The website you made your account on.") }
                Section("Account") {
                    TextField("Email", text: $email).textContentType(.username).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("Password", text: $password).textContentType(.password)
                }
                if let error { Section { Text(error).foregroundStyle(.red) } }
                Section {
                    Button(busy ? "Signing in…" : "Sign in") {
                        busy = true; error = nil
                        Task {
                            do {
                                UserDefaults.standard.set(service, forKey: "hostedService")
                                try await api.signInHosted(service: service, email: email, password: password); dismiss()
                            } catch { self.error = error.localizedDescription }
                            busy = false
                        }
                    }.disabled(busy || service.isEmpty || email.isEmpty || password.isEmpty)
                }
            }
            .navigationTitle("Hosted service")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }
}
