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
    @State private var checked = false
    var body: some View {
        Group {
            if !checked { ProgressView() }
            else if api.userName == nil { LoginView() }
            else { HomeView() }
        }
        .task { await api.checkSession(); checked = true }
    }
}

struct LoginView: View {
    @EnvironmentObject var api: Api
    @State private var username = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("http://nas:30080", text: $api.serverURL)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                } header: { Text("Server") } footer: { Text("Your Household Budget address. Tailscale must be on when you're away from home.") }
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
            }
            .navigationTitle("Budget")
        }
    }
}
