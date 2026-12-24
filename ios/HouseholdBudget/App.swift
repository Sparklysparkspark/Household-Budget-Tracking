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

// The first screen: three ways in, each on its own page, so no one thinks every field is needed.
struct LoginView: View {
    @EnvironmentObject var api: Api
    var body: some View {
        NavigationStack {
            List {
                Section {
                    NavigationLink { HostedLoginView() } label: {
                        Choice(icon: "icloud", title: "Sign in to the hosted service", detail: "Your household's budget is shared through householdbudget.app.")
                    }
                    NavigationLink { OwnServerLoginView() } label: {
                        Choice(icon: "desktopcomputer", title: "Connect to my own computer", detail: "The budget runs on your Mac, Windows or Linux computer, or a home server.")
                    }
                } header: { Text("Where is your budget kept?") }
                Section {
                    Button { api.startDemo() } label: {
                        Choice(icon: "sparkles", title: "Try the demo", detail: "A made-up household's budget, to see what the app does. Nothing you do in it is saved.")
                    }
                } header: { Text("Just looking?") }
            }
            .navigationTitle("Budget")
        }
    }
}

private struct Choice: View {
    let icon: String, title: String, detail: String
    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: icon).font(.title2).foregroundStyle(.tint).frame(width: 32)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.headline).foregroundStyle(Color(uiColor: .label))
                Text(detail).font(.subheadline).foregroundStyle(Color(uiColor: .secondaryLabel))   // (plain grey: .secondary inside a button is faded tint)
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title).accessibilityHint(detail)
    }
}

// Your own computer or server: scan its pairing code (nothing to type), or type its address and a login.
struct OwnServerLoginView: View {
    @EnvironmentObject var api: Api
    @State private var username = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    @State private var pairing = false
    // typed here and only used when Sign in is tapped, so background checks can't change it while typing
    @State private var address = UserDefaults.standard.string(forKey: "serverURL") ?? ""
    @State private var typing = false
    var body: some View {
        Form {
            Section {
                Button { pairing = true } label: { Label("Scan pairing code", systemImage: "qrcode.viewfinder").font(.headline) }
            } footer: { Text("Easiest: on the computer with the budget, open Settings, Phones, Pair a phone, and scan the code it shows. Nothing to type.") }
            Section {
                Button { withAnimation { typing.toggle() } } label: {
                    Label(typing ? "Hide" : "Sign in with an address and password instead", systemImage: "keyboard")
                }
            }
            if typing {
                Section {
                    TextField("Address, e.g. 192.168.1.20:30080", text: $address, axis: .vertical)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .accessibilityLabel("Server address")
                } header: { Text("Address") } footer: { Text("The address you open Household Budget at in a browser on that computer or server.") }
                Section("Your login on that budget") {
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
            }
        }
        .navigationTitle("Your own computer")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $pairing) { PairView() }
    }
}

struct HostedLoginView: View {
    @EnvironmentObject var api: Api
    @State private var service = UserDefaults.standard.string(forKey: "hostedService") ?? Hosted.defaultService
    @State private var email = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    @State private var otherService = (UserDefaults.standard.string(forKey: "hostedService") ?? Hosted.defaultService) != Hosted.defaultService
    var body: some View {
        Form {
                Section {
                    TextField("Email", text: $email).textContentType(.username).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("Password", text: $password).textContentType(.password)
                } header: { Text("Your account") } footer: { Text("The email and password you use on the website.") }
                if let error { Section { Text(error).foregroundStyle(.red) } }
                Section {
                    Button(busy ? "Signing in…" : "Sign in") {
                        busy = true; error = nil
                        Task {
                            do {
                                UserDefaults.standard.set(service, forKey: "hostedService")
                                try await api.signInHosted(service: service, email: email, password: password)
                            } catch { self.error = error.localizedDescription }
                            busy = false
                        }
                    }.disabled(busy || service.isEmpty || email.isEmpty || password.isEmpty)
                }
                // almost everyone uses the usual service, so its address stays out of the way
                Section {
                    DisclosureGroup("Use a different service address", isExpanded: $otherService) {
                        TextField("Service address", text: $service).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                } footer: { Text("Only if your household's budget is shared through a different website.") }
            }
            .navigationTitle("Hosted service")
            .navigationBarTitleDisplayMode(.inline)
    }
}
