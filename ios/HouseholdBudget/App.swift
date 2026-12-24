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
// It wears the website's look, and says what each way is in plain words.
struct LoginView: View {
    @EnvironmentObject var api: Api
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Logo(size: 60).padding(.top, 28)
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Household Budget").font(Theme.title(.largeTitle)).foregroundStyle(Theme.ink)
                            .accessibilityAddTraits(.isHeader)
                        Text("A household budget you keep yourself.").font(.body).foregroundStyle(Theme.ink2)
                    }
                    .padding(.bottom, 14)
                    Text("How do you want to start?").font(Theme.title(.title3)).foregroundStyle(Theme.ink)
                        .accessibilityAddTraits(.isHeader)
                    NavigationLink { HostedLoginView() } label: {
                        Card(Choice(icon: "person.crop.circle", title: "Sign in with your account",
                                    detail: "If you signed up at householdbudget.app, use the same email and password."), chevron: true)
                    }
                    NavigationLink { OwnServerLoginView() } label: {
                        Card(Choice(icon: "desktopcomputer", title: "Connect to my own computer",
                                    detail: "If the budget runs on your Mac, PC or home server. No account needed."), chevron: true)
                    }
                    Button { api.startDemo() } label: {
                        Card(Choice(icon: "sparkles", title: "Try the demo",
                                    detail: "Look around a made-up household's budget. Nothing you do in it is saved."), chevron: false)
                    }
                    .padding(.top, 10)
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 20).padding(.bottom, 30)
            }
            .background(Theme.paper)
            .tint(Theme.blue)
            .toolbar(.hidden, for: .navigationBar)
        }
    }
}

/// A choice on the first screen, on a card like the website's.
private struct Card: View {
    let choice: Choice, chevron: Bool
    init(_ choice: Choice, chevron: Bool) { self.choice = choice; self.chevron = chevron }
    var body: some View {
        HStack {
            choice
            Spacer(minLength: 8)
            if chevron { Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3).accessibilityHidden(true) }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.rule))
        .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

private struct Choice: View {
    let icon: String, title: String, detail: String
    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: icon).font(.title2).foregroundStyle(Theme.blue).frame(width: 32)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.headline).foregroundStyle(Theme.ink)
                Text(detail).font(.subheadline).foregroundStyle(Theme.ink3).fixedSize(horizontal: false, vertical: true)
            }
        }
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
        .themedForm()
        .navigationTitle("Your own computer")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $pairing) { PairView() }
    }
}

struct HostedLoginView: View {
    @EnvironmentObject var api: Api
    // always householdbudget.app; a test copy of the service can be set with the -hostedService launch argument
    private let service = UserDefaults.standard.string(forKey: "hostedService") ?? Hosted.defaultService
    @State private var email = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    var body: some View {
        Form {
                Section {
                    TextField("Email", text: $email).textContentType(.username).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("Password", text: $password).textContentType(.password)
                } header: { Text("Your account") } footer: { Text("The email and password you signed up with at householdbudget.app.") }
                if let error { Section { Text(error).foregroundStyle(.red) } }
                Section {
                    Button(busy ? "Signing in…" : "Sign in") {
                        busy = true; error = nil
                        Task {
                            do {
                                try await api.signInHosted(service: service, email: email, password: password)
                            } catch { self.error = error.localizedDescription }
                            busy = false
                        }
                    }.disabled(busy || service.isEmpty || email.isEmpty || password.isEmpty)
                }
        }
            .themedForm()
            .navigationTitle("Sign in")
            .navigationBarTitleDisplayMode(.inline)
    }
}
