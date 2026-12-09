import CompanionCore
import SwiftUI

struct MobileChatButton: View {
    @EnvironmentObject private var session: Session
    @State private var presenting = false
    var title: LocalizedStringKey = "Chat without a computer"

    static var origin: URLComponents? {
        guard let setting = Bundle.main.object(forInfoDictionaryKey: "StartupBotMobileOrigin") as? String,
              let url = URLComponents(string: setting), url.scheme == "https", url.host?.isEmpty == false,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.isEmpty || url.path == "/" else { return nil }
        return url
    }

    var body: some View {
        if let address = Self.origin?.string, let connection = Connection.parse(address) {
            Button { presenting = true } label: {
                Label { Text(title, tableName: "StartupBotMobile") } icon: { Image(systemName: "bubble.left.and.bubble.right") }
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .sheet(isPresented: $presenting) { MobileEmailLogin(connection: connection, title: title).environmentObject(session) }
        }
    }
}

private struct MobileEmailLogin: View {
    let connection: Connection
    let title: LocalizedStringKey
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var form = MobileCodeForm()
    @State private var recovery = MobileCodeRecovery()
    @State private var error: String?
    @State private var submitting = false

    var body: some View {
        NavigationStack {
            Form {
                Text(title, tableName: "StartupBotMobile")
                    .font(.title2)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                TextField("Email", text: $email)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .keyboardType(.emailAddress).textContentType(.emailAddress)
                    .disabled(form.acceptsCode || submitting)
                if !form.acceptsCode, let handoff = recovery.handoff(for: email.trimmingCharacters(in: .whitespacesAndNewlines)) {
                    Button { form.receivedCodeResponse(desktopHandoff: handoff); error = nil } label: {
                        Text("I already have a code", tableName: "StartupBotMobile")
                    }.disabled(submitting)
                }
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
            }
            .navigationTitle(Text("Sign in", tableName: "StartupBotMobile"))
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
                        guard MobileCodeForm.validEmail(address) else {
                            error = AppLanguage.message(LocalizedStringResource("Enter a valid email address.", table: "StartupBotMobile"))
                            return
                        }
                        if recovery.handoff(for: address) == nil { recovery.remember(address, handoff: false) }
                        let response = try await CompanionClient(connection: connection, token: nil).requestMobileCode(email: address)
                        recovery.remember(address, handoff: response.desktopHandoff)
                        form.receivedCodeResponse(desktopHandoff: response.desktopHandoff)
                    }
                } catch {
                    guard !Task.isCancelled else { return }
                    let reason = (error as? MobileAuthError)?.reason
                    if !verifying {
                        if reason != .rateLimited {
                            recovery.remember(email.trimmingCharacters(in: .whitespacesAndNewlines), handoff: false)
                        }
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
