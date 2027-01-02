import CompanionCore
import SwiftUI
#if DEBUG && MOBILE_CHAT_FIXTURE
import notify
#endif

struct MobileChatButton: View {
    @EnvironmentObject private var session: Session
    @Environment(\.hasHomeDraft) private var hasHomeDraft
    @State private var presenting = false
    var title: LocalizedStringKey = "Sign up or sign in"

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
                if savedAccounts.isEmpty && !hasHomeDraft { presenting = true }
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
                    Button(role: hasHomeDraft ? .destructive : nil) {
                        guard savedAccounts.contains(account) else { return }
                        session.switchComputer(to: account.id)
                    } label: { Text(verbatim: AgentDirectory.workspaceName(account, among: session.connections)) }
                }
                Button(role: hasHomeDraft ? .destructive : nil) { presenting = true } label: {
                    Text("Sign in to another account", tableName: "StartupBotMobile")
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                if hasHomeDraft { Text("Discard unsaved changes?", tableName: "StartupBotMobile") }
            }
            .sheet(isPresented: $presenting) { MobileEmailLogin(connection: connection).environmentObject(session) }
        }
    }
}

private struct LoginFieldSurface: ViewModifier {
    let focused: Bool

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: CompanionSpacing.section, style: .continuous)
        content
            .padding(.horizontal, CompanionSpacing.row)
            .frame(minHeight: CompanionSpacing.primaryControl)
            .background(Color(uiColor: .secondarySystemBackground), in: shape)
            .overlay(shape.strokeBorder(focused ? Color.accentColor : Color(uiColor: .secondaryLabel), lineWidth: focused ? 2 : 1))
    }
}

private enum LoginFocus: Hashable { case email, password, code, factor, invitation }

private struct LoginField: View {
    let label: Text
    @Binding var value: String
    let focus: FocusState<LoginFocus?>.Binding
    let field: LoginFocus

    var body: some View {
        VStack(alignment: .leading, spacing: CompanionSpacing.tight) {
            label
                .font(CompanionType.content.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityHidden(true)
            Group {
                if field == .invitation {
                    TextField(text: $value, prompt: Text(verbatim: "")) { label }
                        .textInputAutocapitalization(.characters)
                } else {
                    SecureField(text: $value, prompt: Text(verbatim: "")) { label }
                        .textInputAutocapitalization(.never)
                }
            }
                .accessibilityLabel(label)
                .focused(focus, equals: field)
                .autocorrectionDisabled()
                .textFieldStyle(.plain)
                .font(CompanionType.content)
                .modifier(LoginFieldSurface(focused: focus.wrappedValue == field))
                .environment(\.layoutDirection, .leftToRight)
        }
        .contentShape(Rectangle())
        .onTapGesture { focus.wrappedValue = field }
    }
}

private struct AccountActionStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .fontWeight(.bold)
            .foregroundStyle(Color(uiColor: enabled ? .systemBackground : .secondaryLabel))
            .background(Color(uiColor: enabled ? .label : .systemGray5), in: Capsule())
            .opacity(enabled && configuration.isPressed ? 0.72 : 1)
    }
}

struct MobileEmailLogin<Header: View, Footer: View>: View {
    let connection: Connection
    var onConnect: (() -> Void)?
    var onClose: (() -> Void)?
    private let header: () -> Header
    private let footer: () -> Footer

    init(connection: Connection, onConnect: (() -> Void)? = nil, onClose: (() -> Void)? = nil,
         @ViewBuilder header: @escaping () -> Header = { EmptyView() },
         @ViewBuilder footer: @escaping () -> Footer = { EmptyView() }) {
        self.connection = connection
        self.onConnect = onConnect
        self.onClose = onClose
        self.header = header
        self.footer = footer
    }

    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @State private var invitationCode = ""
    @State private var email = ""
    @State private var form = MobileCodeForm()
    @State private var recovery = MobileCodeRecovery()
    @State private var error: String?
    @State private var addressLocked = false
    @State private var password = ""
    @State private var needsFactor = false
    @State private var factor = ""
    @State private var confirmation: NativeAccountLogin.Challenge?
    @State private var submitting = false
    @State private var device: CompanionClient.MobileDevice?
    @State private var checking = false
    @State private var checkFailed = false
    @State private var answer = ""
    @FocusState private var focus: LoginFocus?

    private var address: String { email.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var invitation: FriendInvitation? { FriendInvitation.resolve(locale.identifier) }
    private var referral: String {
        NativeAccountLogin.invitationCode(invitationCode)
    }
    private var passwordMode: Bool { !form.usingEmailCode }
    private var showsPassword: Bool { passwordMode && !needsFactor && confirmation == nil }
    private var busy: Bool { checking || submitting }
    private var canRequestCode: Bool {
        showsPassword && !busy && !address.isEmpty && (referral.isEmpty || invitation?.link(referral).isEmpty == false)
    }
    private var canSubmit: Bool {
        !busy && !address.isEmpty && form.canSignIn(passwordLength: password.utf16.count,
            needsFactor: needsFactor, hasFactor: !factor.isEmpty, hasDeviceApproval: confirmation != nil)
    }

    private func reset() {
        device = nil
        form = MobileCodeForm()
        password = ""
        needsFactor = false
        confirmation = nil
        factor = ""
        answer = ""
        checking = false
        checkFailed = false
        error = nil
    }

    private func acceptAddress() -> Bool {
        guard MobileCodeForm.validEmail(address) else {
            error = AppLanguage.message(LocalizedStringResource("Enter a valid email address.", table: "StartupBotMobile"))
            focus = .email
            return false
        }
        error = nil
        addressLocked = true
        return true
    }

    private func signIn() {
        guard canSubmit, acceptAddress() else { return }
        focus = nil
        submitting = true
    }

    private func requestCode() {
        guard canRequestCode, acceptAddress() else { return }
        reset()
        form.beginCodeRequest()
        focus = .code
        #if DEBUG && MOBILE_CHAT_FIXTURE
        if address == "layout@example.invalid", MobileChatButton.origin?.host == "mobile.example.invalid",
           ProcessInfo.processInfo.arguments.contains("--startupbot-test-code-layout") {
            form.receivedCodeResponse(desktopHandoff: true)
            return
        }
        #endif
        submitting = true
    }

    @ViewBuilder private var addressField: some View {
        if addressLocked {
            Button {
                guard !busy else { return }
                reset()
                addressLocked = false
                focus = .email
            } label: {
                Label { Text(verbatim: address).foregroundStyle(.primary) } icon: { Image(systemName: "pencil") }
                    .font(CompanionType.content).frame(minHeight: 44)
            }.accessibilityHint(Text("Change email", tableName: "StartupBotMobile"))
            .accessibilityIdentifier("mobile-login-change-email")
        } else {
            Text("Email", tableName: "StartupBotMobile").font(CompanionType.content.weight(.semibold))
            TextField("Your email", text: $email, prompt: Text("Your email").foregroundColor(.primary.opacity(0.62)))
                .font(CompanionType.content)
                .accessibilityLabel(Text("Email", tableName: "StartupBotMobile"))
                .accessibilityIdentifier("mobile-login-email")
                .textFieldStyle(.plain)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .keyboardType(.emailAddress).textContentType(.emailAddress)
                .focused($focus, equals: .email)
                .submitLabel(.next)
                .onSubmit { focus = .password }
                .onChange(of: email) { old, _ in
                    if !password.isEmpty && MobileCodeForm.validEmail(old) { password = "" }
                    invitationCode = ""
                    error = nil
                }
                .modifier(LoginFieldSurface(focused: focus == .email))
                .contentShape(Rectangle())
                .onTapGesture { focus = .email }
        }
    }

    @ViewBuilder private var verification: some View {
        if confirmation != nil {
            EmptyView()
        } else if needsFactor {
            LoginField(label: Text("Authenticator code", tableName: "StartupBotMobile"), value: $factor, focus: $focus, field: .factor)
                .accessibilityIdentifier("mobile-login-factor")
                .textContentType(.oneTimeCode)
                .onAppear { focus = .factor }
                .submitLabel(.go)
                .onSubmit { signIn() }
        } else if passwordMode {
            LoginField(label: Text("Password", tableName: "StartupBotMobile"), value: $password, focus: $focus, field: .password)
                .textContentType(.password).accessibilityIdentifier("mobile-login-password")
                .submitLabel(.go)
                .onSubmit { signIn() }
        } else {
            LoginField(label: Text("Email code", tableName: "StartupBotMobile"), value: $form.code, focus: $focus, field: .code)
                .accessibilityIdentifier("mobile-login-code")
                .keyboardType(.numberPad).textContentType(.oneTimeCode)
                .onAppear { focus = .code }
        }
    }

    private var actionTitle: Text {
        if form.requestingCode { return Text("Sending…") }
        return Text("Sign in", tableName: "StartupBotMobile")
    }

    private var actions: some View {
        Button { signIn() } label: {
            actionTitle
                .font(CompanionType.title)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, CompanionSpacing.small)
                .padding(.vertical, CompanionSpacing.tight)
                .frame(maxWidth: .infinity, minHeight: CompanionSpacing.primaryControl)
                .contentShape(Rectangle())
                .opacity((submitting || checking) && !form.requestingCode ? 0 : 1)
        }
        .buttonStyle(AccountActionStyle())
        .accessibilityLabel(actionTitle)
        .accessibilityIdentifier("mobile-login-send")
        .disabled(!canSubmit)
        .overlay {
            if (submitting || checking) && !form.requestingCode {
                ProgressView()
                    .accessibilityLabel(Text("Loading…"))
                    .accessibilityIdentifier("login-progress")
                    .allowsHitTesting(false)
            }
        }
    }

    private var requestCodeAction: some View {
        Button(action: requestCode) {
            Label {
                Text("Send email code", tableName: "StartupBotMobile")
                    .fixedSize(horizontal: false, vertical: true)
            } icon: { Image(systemName: "envelope").accessibilityHidden(true) }
            .font(CompanionType.content.weight(.medium))
            .multilineTextAlignment(.center)
            .padding(.horizontal, CompanionSpacing.row)
            .padding(.vertical, CompanionSpacing.tight)
            .frame(maxWidth: .infinity, minHeight: CompanionSpacing.tapTarget)
            .background(.primary.opacity(0.045), in: Capsule())
            .overlay(Capsule().strokeBorder(.primary.opacity(0.13)))
            .contentShape(Rectangle())
        }
        .accessibilityLabel(Text("Send email code", tableName: "StartupBotMobile"))
        .accessibilityHint(Text("Sign up or sign in", tableName: "StartupBotMobile"))
        .accessibilityIdentifier("mobile-login-request-code")
        .disabled(!canRequestCode)
    }

    @ViewBuilder private var invitationField: some View {
        if MobileCodeForm.validEmail(address), let ui = invitation {
            LoginField(label: Text(verbatim: ui["refLabel"]), value: $invitationCode, focus: $focus, field: .invitation)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("mobile-login-invitation")
                .disabled(busy)
            if !referral.isEmpty && ui.link(referral).isEmpty {
                Label { Text(verbatim: "A–Z · 0–9  (10)  /  a–f · 0–9  (24)") } icon: { Image(systemName: "exclamationmark.circle") }
                    .font(.footnote).foregroundStyle(.red)
            } else if !referral.isEmpty {
                Text(verbatim: ui["refNotice"])
                    .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    @ViewBuilder private var recoverCodeAction: some View {
        if referral.isEmpty, let handoff = recovery.handoff(for: address) {
            Button {
                guard canRequestCode, referral.isEmpty, recovery.handoff(for: address) == handoff, acceptAddress() else { return }
                reset()
                form.receivedCodeResponse(desktopHandoff: handoff)
                focus = .code
            } label: {
                Text("I already have a code", tableName: "StartupBotMobile")
                    .frame(maxWidth: .infinity, minHeight: CompanionSpacing.tapTarget)
            }
            .accessibilityIdentifier("mobile-login-recover-code")
            .disabled(!canRequestCode)
        }
    }

    private func panel(pinned: Bool) -> some View {
        VStack(alignment: .leading, spacing: CompanionSpacing.small) {
            if !addressLocked && focus == nil {
                HStack(spacing: CompanionSpacing.row) {
                    Image("StartupBotLogo").resizable().scaledToFit().frame(width: 55, height: 55)
                        .clipShape(RoundedRectangle(cornerRadius: 11)).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: CompanionSpacing.tight) {
                        Text(verbatim: "StartupBot").font(CompanionType.documentTitle)
                        Text("Build Your AI Team").font(CompanionType.content).foregroundStyle(Color.primary.opacity(0.7))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }.frame(maxWidth: .infinity)
                    .padding(.bottom, CompanionSpacing.small)
            }
            addressField.disabled(busy)
            if showsPassword { requestCodeAction }
            verification.disabled(!form.requestingCode && busy)
            if let error { Text(error).font(CompanionType.content).foregroundStyle(.red) }
            if !pinned {
                if !showsPassword { terms }
                actions
                if showsPassword {
                    invitationField
                    recoverCodeAction
                    if addressLocked { terms }
                }
            }
            if !addressLocked, let onConnect {
                ProviderChoices(onConnect: onConnect) { focus = .email }
                    .padding(.top, CompanionSpacing.small)
            }
        }
        .font(CompanionType.content)
        .padding(.horizontal, CompanionSpacing.row)
        .padding(.vertical, CompanionSpacing.row)
        .background {
            if checking {
                AccountHumanCheck(answer: $answer, failed: $checkFailed)
                    .frame(width: 1, height: 1)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                    .task {
                        do { try await Task.sleep(for: .seconds(25)) } catch { return }
                        if checking && answer.isEmpty { checkFailed = true }
                    }
            }
        }
        .onChange(of: answer) { _, token in
            guard checking && !checkFailed && !token.isEmpty && !submitting else { return }
            checking = false
            submitting = true
        }
        .onChange(of: checkFailed) { _, failed in
            if failed && checking {
                checking = false
                if form.requestingCode { reset() }
                error = NativeAccountLogin.Failure.unavailable.message
            }
        }
        .onChange(of: form.code) { _, value in if !submitting && !value.isEmpty { error = nil } }
        .task(id: submitting) {
            guard submitting else { return }
            defer { submitting = false; answer = "" }
            await submit()
        }
    }

    @ViewBuilder var body: some View {
        if onConnect != nil { page }
        else {
            NavigationStack {
                page.toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button { dismiss() } label: { Label("Cancel", systemImage: "xmark") }
                            .accessibilityIdentifier("mobile-login-cancel")
                    }
                }
            }
        }
    }

    // The scroll view owns the keyboard inset in both welcome and account-switching flows.
    // Leave the entire form scrollable if a short window cannot fit controls and a field.
    @ScaledMetric(relativeTo: .body) private var minimumViewport: CGFloat = 224
    @State private var formHeight: CGFloat?

    private var page: some View {
        VStack(spacing: 0) {
            if let onClose {
                HStack {
                    header()
                    Spacer(minLength: CompanionSpacing.small)
                    Button(action: onClose) {
                        Image(systemName: "xmark")
                            .font(CompanionType.content)
                            .frame(minWidth: CompanionSpacing.tapTarget, minHeight: CompanionSpacing.tapTarget)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Not now")
                    .accessibilityIdentifier("welcome-skip")
                }
                .padding(.horizontal, CompanionSpacing.small + 4)
                .padding(.vertical, 4)
                .frame(maxWidth: 480)
            } else {
                header()
            }
            formViewport
        }
        .background {
            LinearGradient(colors: [.accentColor.opacity(0.075), .clear], startPoint: .top, endPoint: .center)
                .background(Color(uiColor: .systemBackground))
                .ignoresSafeArea(.container)
        }
    }

    private var formViewport: some View {
        GeometryReader { viewport in
            let pinned = !showsPassword && viewport.size.height >= minimumViewport
            // Hug a short form. Only let the fields scroll away from the action when space runs out.
            let page = VStack(spacing: 0) {
                ScrollView {
                    VStack(spacing: CompanionSpacing.small) {
                        content(pinned: pinned)
                        if !addressLocked { footer() }
                    }
                    .padding(.horizontal, onConnect == nil ? CompanionSpacing.row : CompanionSpacing.small)
                    .frame(maxWidth: 480).frame(maxWidth: .infinity)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { formHeight = $0 }
                }
                .frame(maxHeight: pinned ? formHeight : nil)
                .scrollDismissesKeyboard(.interactively)
                if pinned {
                    VStack(spacing: CompanionSpacing.tight) {
                        terms
                        actions
                    }
                    .font(CompanionType.content)
                    .disabled(submitting)
                    .frame(maxWidth: 420)
                    .padding(.horizontal, CompanionSpacing.section)
                    .padding(.bottom, CompanionSpacing.small)
                    .layoutPriority(1)
                } else {
                    Color.clear.frame(height: 24).allowsHitTesting(false)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            // The welcome panel has its own top controls, with no overlaid toolbar.
            if #available(iOS 26.0, *), onConnect != nil {
                page.scrollEdgeEffectHidden(true, for: .top)
            } else {
                page
            }
        }
    }

    @ViewBuilder private var terms: some View {
        let edition = AppLanguage.message(LocalizedStringResource("terms_edition", defaultValue: "en", table: "ProductPrivacy"))
        if let terms = URL(string: "https://startupbot.ai/\(edition)/terms/") {
            Link(destination: terms) {
                Text(LocalizedStringResource(
                    "account_terms", defaultValue: "By continuing, you agree to the StartupBot Terms.", table: "ProductPrivacy"
                ))
                    .font(CompanionType.detail).underline().foregroundStyle(Color.primary.opacity(0.78))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("mobile-login-terms")
        }
    }

    private func content(pinned: Bool) -> some View {
        VStack(spacing: 2) {
            panel(pinned: pinned)
            if !addressLocked { terms }
        }.frame(maxWidth: 460).frame(maxWidth: .infinity)
    }

    // Signing in must never grant permission to forward chat content.
    private func submit() async {
        #if DEBUG && MOBILE_CHAT_FIXTURE
        if ProcessInfo.processInfo.arguments.contains("--startupbot-test-email-progress") {
            guard MobileChatButton.origin?.host == "mobile.example.invalid",
                  address == "layout@example.invalid", addressLocked, form.requestingCode,
                  let id = ProcessInfo.processInfo.environment["STARTUPBOT_EMAIL_FIXTURE_ID"],
                  UUID(uuidString: id) != nil else { return }
            let (delivery, signal) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
            var token: Int32 = 0
            guard notify_register_dispatch("ai.startupbot.test.delivery.\(id)", &token, .main, { _ in
                signal.yield(())
            }) == UInt32(NOTIFY_STATUS_OK) else { return }
            defer {
                notify_cancel(token)
                signal.finish()
            }
            do { try await Task.sleep(for: .seconds(15)) } catch { return }
            var events = delivery.makeAsyncIterator()
            guard await events.next() != nil, !Task.isCancelled else { return }
            form.receivedCodeResponse(desktopHandoff: false)
            return
        }
        #endif
        do {
            let client = CompanionClient(connection: connection, token: nil)
            if device == nil && !form.acceptsCode {
                if form.requestingCode, try await client.usesPrivateEmailCodes() {
                    try Task.checkCancellation()
                    // Private legacy codes cannot carry an issuer referral.
                    guard referral.isEmpty else {
                        reset()
                        error = (invitation?["refLabel"] ?? "") + " — " + NativeAccountLogin.Failure.unavailable.message
                        return
                    }
                    try await legacyCode(client)
                    return
                }
                device = try await client.startMobileDevice(email: address)
            }
            try Task.checkCancellation()
            if let device {
                if confirmation == nil && (passwordMode || !form.acceptsCode) && answer.isEmpty {
                    checkFailed = false
                    checking = true
                    return
                }
                let login = NativeAccountLogin()
                if form.requestingCode {
                    let delivery = try await login.send(email: address, device: device, check: answer, ref: referral)
                    try Task.checkCancellation()
                    form.receivedCodeResponse(desktopHandoff: device.desktopHandoff)
                    if delivery == .unconfirmed {
                        error = AppLanguage.message(MobileAuthFailure.sendUnconfirmed.loginMessage)
                    }
                    return
                }
                if confirmation == nil {
                    let next = try await login.confirm(email: address, device: device,
                        otp: form.emailCode,
                        password: passwordMode ? password : "", factor: factor, check: passwordMode ? answer : nil,
                        ref: passwordMode ? "" : referral)
                    if next == .authenticator {
                        needsFactor = true
                        return
                    }
                    confirmation = next
                    if next == .approved {
                        password = ""
                        form.code = ""
                        factor = ""
                    }
                }
                // Retain the polling step across network errors. A pending grant is not a login.
                guard let outcome = confirmation else { return }
                let signedIn = try await outcome.exchange {
                    try await session.finishMobileDevice(connection, email: address, device: device,
                        allowDrafts: device.desktopHandoff, aiSharing: false)
                }
                if !signedIn {
                    confirmation = nil
                    throw NativeAccountLogin.Failure.unavailable
                }
            } else {
                try await session.signInToMobile(connection, email: address, code: form.emailCode,
                    allowDrafts: form.handoffAvailable, aiSharing: false)
            }
            reset()
            if onConnect == nil { dismiss() }
        } catch {
            guard !Task.isCancelled else { return }
            if form.requestingCode { reset() }
            let auth = error as? MobileAuthError
            if auth?.invalidatesDeviceApproval == true || (error as? NativeAccountLogin.Failure) == .expired {
                reset()
            }
            if let failure = error as? NativeAccountLogin.Failure {
                self.error = needsFactor && failure == .credentials ? NativeAccountLogin.Failure.code.message : failure.message
            } else if let auth {
                self.error = AppLanguage.message(auth.reason.loginMessage)
            } else {
                self.error = error.localizedDescription
            }
        }
    }

    private func legacyCode(_ client: CompanionClient) async throws {
        do {
            let response = try await client.requestMobileCode(email: address)
            try Task.checkCancellation()
            recovery.remember(address, handoff: response.desktopHandoff)
            form.receivedCodeResponse(desktopHandoff: response.desktopHandoff)
        } catch {
            try Task.checkCancellation()
            let reason = (error as? MobileAuthError)?.reason
            form.failedCodeRequest(reason)
            if form.acceptsCode { recovery.remember(address, handoff: false) }
            else if reason != .rateLimited { recovery.forget(address) }
            throw error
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
        case .unavailable, .codeDenied, .browserRequired:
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
