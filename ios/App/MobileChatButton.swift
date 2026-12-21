import CompanionCore
import SwiftUI

struct MobileChatButton: View {
    @EnvironmentObject private var session: Session
    @State private var presenting = false
    var title: LocalizedStringKey = "Chat without a computer"

    var prominent = false
    var visible = true
    var offerSavedAccounts = false
    @State private var choosingAccount = false

    private var savedAccounts: [Connection] {
        guard offerSavedAccounts, let origin = Self.connection?.activeEndpoint?.url else { return [] }
        return session.connections.filter {
            $0.id != session.connection?.id && $0.serverEnvironmentId == "startupbot-mobile:" + origin
        }
    }

    static var connection: Connection? {
        guard let address = origin?.string else { return nil }
        return Connection.parse(address)
    }

    static var origin: URLComponents? {
        guard let setting = Bundle.main.object(forInfoDictionaryKey: "StartupBotMobileOrigin") as? String,
              let url = URLComponents(string: setting), url.scheme == "https", url.host?.isEmpty == false,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.isEmpty || url.path == "/" else { return nil }
        return url
    }

    var body: some View {
        if let connection = Self.connection, visible || presenting || choosingAccount {
            let action = Button {
                if savedAccounts.isEmpty { presenting = true }
                else { choosingAccount = true }
            } label: {
                Label { Text(title, tableName: "StartupBotMobile") } icon: { Image(systemName: "bubble.left.and.bubble.right") }
                    .lineLimit(nil)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Group {
                if prominent { action.buttonStyle(.borderedProminent) }
                else { action.buttonStyle(.bordered) }
            }
            .controlSize(.large)
            .confirmationDialog(Text(title, tableName: "StartupBotMobile"), isPresented: $choosingAccount, titleVisibility: .visible) {
                ForEach(savedAccounts) { account in
                    Button { session.switchComputer(to: account.id) } label: { Text(verbatim: account.name) }
                }
                Button { presenting = true } label: { Text("Sign in to another account", tableName: "StartupBotMobile") }
            }
            .sheet(isPresented: $presenting) { MobileEmailLogin(connection: connection, title: title).environmentObject(session) }
        }
    }
}

private struct LoginField: View {
    let label: Text
    @Binding var value: String
    var sensitive = false
    @FocusState private var editing: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            label
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityHidden(true)
            Group {
                if sensitive { SecureField(text: $value, prompt: Text(verbatim: "")) { label } }
                else { TextField(text: $value, prompt: Text(verbatim: "")) { label } }
            }
                .accessibilityLabel(label)
                .textFieldStyle(.roundedBorder)
                .focused($editing)
                .frame(minHeight: 44)
                .environment(\.layoutDirection, .leftToRight)
        }
        .contentShape(Rectangle())
        .onTapGesture { editing = true }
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
    @State private var signInWithAI = false
    @State private var startingDevice = false
    @State private var offersBrowser = true
    @State private var device: CompanionClient.MobileDevice?

    var body: some View {
        NavigationStack {
            Form {
                Text(title, tableName: "StartupBotMobile")
                    .font(.title2)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                LoginField(label: Text("Email", tableName: "StartupBotMobile"), value: $email)
                    .accessibilityIdentifier("mobile-login-email")
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .keyboardType(.emailAddress).textContentType(.emailAddress)
                    .disabled(form.acceptsCode || submitting)
                if !form.acceptsCode {
                    let edition = AppLanguage.message(LocalizedStringResource("terms_edition", table: "ProductPrivacy"))
                    if let terms = URL(string: "https://startupbot.ai/\(edition)/terms/") {
                        Link(destination: terms) { Text("account_terms", tableName: "ProductPrivacy").font(.footnote) }
                    }
                }
                if !form.acceptsCode, let handoff = recovery.handoff(for: email.trimmingCharacters(in: .whitespacesAndNewlines)) {
                    Button { form.receivedCodeResponse(desktopHandoff: handoff); error = nil } label: {
                        Text("I already have a code", tableName: "StartupBotMobile")
                    }.disabled(submitting)
                }
                if !form.acceptsCode && offersBrowser {
                    Button { startingDevice = true; submitting = true } label: {
                        Text("Sign up or sign in", tableName: "StartupBotMobile")
                    }.disabled(submitting || email.isEmpty)
                }
                if form.acceptsCode {
                    if form.handoffAvailable {
                        Toggle(isOn: $form.allowDrafts) {
                            Text("Send desktop tasks to my receiving computer", tableName: "StartupBotMobile")
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    Text("Chats are automatically saved to your account. This is required.", tableName: "StartupBotMobile")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("account-history-notice")
                    if let device, let url = try? device.browserURL() {
                        Text("Enter this code in your browser, then return here to sign in.", tableName: "StartupBotMobile")
                        Text(verbatim: device.code).monospaced()
                            .environment(\.layoutDirection, .leftToRight)
                        Link(destination: url) { Text("Open in browser", tableName: "StartupBotMobile") }
                    } else {
                        LoginField(label: Text("Email code", tableName: "StartupBotMobile"), value: $form.code, sensitive: true)
                            .accessibilityIdentifier("mobile-login-code")
                            .keyboardType(.numberPad).textContentType(.oneTimeCode)
                            .disabled(submitting)
                            .onChange(of: form.code) { prior, _ in
                                if !submitting && !prior.isEmpty { error = nil }
                            }
                        Text("If you get a code, enter it here. To request another code, select “Change email”, then “Send email code”.", tableName: "StartupBotMobile")
                            .font(.footnote).foregroundStyle(Color.primary.opacity(0.78))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Button { device = nil; form = MobileCodeForm(); error = nil } label: {
                        Text("Change email", tableName: "StartupBotMobile")
                    }.disabled(submitting)
                }
                if let error { Text(error).foregroundStyle(.red) }
                if !form.acceptsCode {
                    Text("Only accounts without a password can use a code sent by email.", tableName: "StartupBotMobile")
                        .font(.footnote).foregroundStyle(Color.primary.opacity(0.78))
                }
                if form.acceptsCode {
                    Text("chat_disclosure", tableName: "ProductPrivacy")
                        .font(.footnote)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("mobile-login-disclosure")
                }
                Button {
                    signInWithAI = form.acceptsCode
                    submitting = true
                } label: {
                    if submitting { ProgressView() }
                    else if form.acceptsCode { Text("sign_in_with_ai", tableName: "ProductPrivacy") }
                    else { Text("Send email code", tableName: "StartupBotMobile") }
                }
                .accessibilityIdentifier("mobile-login-send")
                .disabled(submitting || email.isEmpty || !form.canSubmit(hasDeviceApproval: device != nil))
                if form.acceptsCode {
                    Button {
                        signInWithAI = false
                        submitting = true
                    } label: {
                        Text("sign_in_without_ai", tableName: "ProductPrivacy")
                    }
                    .accessibilityIdentifier("mobile-login-without-ai")
                    .disabled(submitting || email.isEmpty || !form.canSubmit(hasDeviceApproval: device != nil))
                }
            }
            .multilineTextAlignment(.leading)
            .lineLimit(nil)
            .scrollDismissesKeyboard(.interactively)
            .safeAreaPadding(.bottom, 24)
            .navigationTitle(Text("Sign in", tableName: "StartupBotMobile"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Cancel") { dismiss() }.accessibilityIdentifier("mobile-login-cancel") }
            .task {
                let supported = await CompanionClient(connection: connection, token: nil, requestTimeout: 5).offersBrowserSignIn()
                if !Task.isCancelled { offersBrowser = supported }
            }
            .task(id: submitting) {
                guard submitting else { return }
                defer { submitting = false; startingDevice = false; signInWithAI = false }
                error = nil
                let verifying = form.acceptsCode
                do {
                    let address = email.trimmingCharacters(in: .whitespacesAndNewlines)
                    if let device {
                        if try await session.finishMobileDevice(connection, email: address, device: device, allowDrafts: form.allowDrafts, aiSharing: signInWithAI) {
                            dismiss()
                        } else {
                            error = AppLanguage.message(LocalizedStringResource("Approve the device in your browser, then return here and select “Sign in” again.", table: "StartupBotMobile"))
                        }
                    } else if verifying {
                        try await session.signInToMobile(connection, email: address, code: form.code, allowDrafts: form.allowDrafts, aiSharing: signInWithAI)
                        dismiss()
                    } else {
                        guard MobileCodeForm.validEmail(address) else {
                            error = AppLanguage.message(LocalizedStringResource("Enter a valid email address.", table: "StartupBotMobile"))
                            return
                        }
                        if startingDevice {
                            let grant = try await CompanionClient(connection: connection, token: nil).startMobileDevice(email: address)
                            device = grant
                            form.receivedCodeResponse(desktopHandoff: grant.desktopHandoff)
                            return
                        }
                        if recovery.handoff(for: address) == nil { recovery.remember(address, handoff: false) }
                        let response = try await CompanionClient(connection: connection, token: nil).requestMobileCode(email: address)
                        recovery.remember(address, handoff: response.desktopHandoff)
                        form.receivedCodeResponse(desktopHandoff: response.desktopHandoff)
                    }
                } catch {
                    guard !Task.isCancelled else { return }
                    let failure = error as? MobileAuthError
                    let reason = failure?.reason
                    if device != nil && failure?.invalidatesDeviceApproval == true {
                        device = nil
                        form = MobileCodeForm()
                        self.error = AppLanguage.message(LocalizedStringResource("This device code is no longer valid. Start sign-in again.", table: "StartupBotMobile"))
                    } else if startingDevice || device != nil {
                        self.error = AppLanguage.message((reason == .rateLimited ? MobileAuthFailure.rateLimited : .unavailable).loginMessage)
                    } else if !verifying {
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

struct MobileSecurityButton: View {
    let connection: Connection
    @Environment(\.openURL) private var openURL
    @State private var opening = false
    @State private var failed = false

    var body: some View {
        Button { opening = true } label: {
            Label { Text("Account security", tableName: "StartupBotMobile") } icon: { Image(systemName: "lock.shield") }
        }
        .disabled(opening)
        .task(id: opening) {
            guard opening else { return }
            defer { opening = false }
            failed = false
            do {
                let url = try await CompanionClient(connection: connection, token: nil).mobileSecurityURL()
                try Task.checkCancellation()
                openURL(url) { opened in failed = !opened }
            } catch { failed = !Task.isCancelled }
        }
        if failed { Text(MobileAuthFailure.unavailable.loginMessage).foregroundStyle(.red) }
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
