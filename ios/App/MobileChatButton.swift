import CompanionCore
import SwiftUI

struct MobileChatButton: View {
    @EnvironmentObject private var session: Session
    @State private var presenting = false

    var prominent = false
    var title: LocalizedStringKey = "Chat without a computer"

    static let configuredConnection = connection(for: Bundle.main.object(forInfoDictionaryKey: "StartupBotMobileOrigin") as? String)

    static func connection(for setting: String?) -> Connection? {
        guard let setting,
              let url = URLComponents(string: setting), url.scheme == "https", url.host?.isEmpty == false,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.isEmpty || url.path == "/" else { return nil }
        return Connection.parse(setting)
    }

    var body: some View {
        if let connection = Self.configuredConnection {
            if prominent { loginButton(connection).buttonStyle(.borderedProminent) }
            else { loginButton(connection).buttonStyle(.bordered) }
        }
    }

    private func loginButton(_ connection: Connection) -> some View {
        Button { presenting = true } label: {
            Label { Text(title, tableName: "StartupBotMobile") } icon: { Image(systemName: "bubble.left.and.bubble.right") }
                .frame(maxWidth: .infinity)
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .controlSize(.large)
        .sheet(isPresented: $presenting) { MobileEmailLogin(connection: connection, title: title).environmentObject(session) }
    }
}

private struct MobileEmailLogin: View {
    let connection: Connection
    let title: LocalizedStringKey
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var form = MobileCodeForm()
    @State private var error: String?
    @State private var submitting = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Email", text: $email)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .keyboardType(.emailAddress).textContentType(.emailAddress)
                        .disabled(form.acceptsCode || submitting)
                    if form.acceptsCode {
                        if form.handoffAvailable {
                            Toggle(isOn: $form.allowDrafts) { Text("Send desktop tasks to my receiving computer", tableName: "StartupBotMobile") }
                        }
                        Toggle(isOn: $form.saveHistory) { Text("Save chats to my account", tableName: "StartupBotMobile") }
                        TextField(text: $form.code) { Text("Email code", tableName: "StartupBotMobile") }
                            .keyboardType(.numberPad).textContentType(.oneTimeCode)
                        Button { form = MobileCodeForm(); error = nil } label: {
                            Text("Change email or resend", tableName: "StartupBotMobile")
                        }.disabled(submitting)
                    }
                    if let error { Text(error).foregroundStyle(.red) }
                    Button { submitting = true } label: {
                        if submitting { ProgressView() }
                        else if form.acceptsCode { Text("Sign in", tableName: "StartupBotMobile") }
                        else { Text("Send email code", tableName: "StartupBotMobile") }
                    }.disabled(submitting || email.isEmpty || (form.acceptsCode && (form.code.isEmpty || !form.saveHistory)))
                } header: {
                    Text(title, tableName: "StartupBotMobile")
                        .font(.largeTitle.bold())
                        .foregroundStyle(Color.primary)
                        .textCase(nil)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier("mobile-login-heading")
                }
                if let gateway = ReviewEntry.gateway {
                    ReviewLookupLink(gateway: gateway).disabled(submitting)
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Cancel") { dismiss() }.accessibilityIdentifier("mobile-login-cancel") }
            .task(id: submitting) {
                guard submitting else { return }
                defer { submitting = false }
                error = nil
                let verifying = form.acceptsCode
                do {
                    let address = email.trimmingCharacters(in: .whitespacesAndNewlines)
                    if verifying {
                        try await session.signInToMobile(connection, email: address, code: form.code, allowDrafts: form.allowDrafts)
                        dismiss()
                    } else {
                        let response = try await CompanionClient(connection: connection, token: nil).requestMobileCode(email: address)
                        form.receivedCodeResponse(desktopHandoff: response.desktopHandoff)
                    }
                } catch {
                    guard !Task.isCancelled else { return }
                    let reason = (error as? MobileAuthError)?.reason
                    if !verifying {
                        form.failedCodeRequest(reason)
                        self.error = AppLanguage.message((reason ?? .sendUnconfirmed).loginMessage)
                    } else if let reason {
                        self.error = AppLanguage.message(reason.loginMessage)
                    } else {
                        self.error = error.localizedDescription
                    }
                }
            }
        }
    }
}

extension MobileAuthFailure {
    var loginMessage: LocalizedStringResource {
        switch self {
        case .rateLimited:
            LocalizedStringResource("Too many sign-in attempts. Wait before trying again.", table: "StartupBotMobile")
        case .unavailable:
            LocalizedStringResource("The sign-in service is unavailable. Try again later.", table: "StartupBotMobile")
        case .unverifiedCode:
            LocalizedStringResource("The code could not be verified. Check the code or request a new one.", table: "StartupBotMobile")
        case .sendUnconfirmed:
            LocalizedStringResource("We could not confirm that the code was sent. Check your email, or request another code.", table: "StartupBotMobile")
        case .signInFailed:
            LocalizedStringResource("Sign-in failed. Check the code and try again.", table: "StartupBotMobile")
        }
    }
}
