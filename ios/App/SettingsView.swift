// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import CompanionCore
import UIKit

struct SettingsView: View {
    @Environment(\.locale) private var locale
    @EnvironmentObject private var session: Session
    @State private var eraseHistory: (() async -> Void)?
    @State private var showingEraseConfirmation = false
    @State private var erasing = false
    @State private var showingPrivacy = false
    @State private var companyWorkspace: AccountWorkspaceScope?
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.friendInvite) private var friendInvite
    @AppStorage(PrefKey.activityDetail) private var activityDetail = ActivityDetail.full.rawValue
    @AppStorage(PrefKey.islandIntro) private var islandIntro = IslandIntro.defaultValue.rawValue
    @AppStorage(TinyDictation.languagePreference) private var tinyLanguage = ""
    @AppStorage(TinyDictation.preference) private var tinyDictation = true
    @AppStorage(PrefKey.language) private var language = AppLanguage.system.rawValue
    @AppStorage(PrefKey.messageDot) private var messageDot = true
    @AppStorage(PrefKey.messageSound) private var messageSound = false
    private let onConnect: (() -> Void)?

    init(onConnect: (() -> Void)? = nil) {
        self.onConnect = onConnect
    }

    var body: some View {
        Form {
            if session.isMobileAccount, let connection = session.connection {
                StandaloneAccountSection(connectionID: connection.id, revision: session.clientRevision) {
                    NavigationLink { ConnectionSecurityView() } label: {
                        ComputerSettingsRow(name: Text(verbatim: AgentDirectory.workspaceName(connection, among: session.connections)), status: statusText,
                                            connected: session.status == .live, symbol: "iphone")
                    }
                }
                .id(session.clientRevision)
            }
            AIConnectionsLink()
            if let scope = session.companyWorkspaceScope {
                Button {
                    guard scenePhase == .active, session.companyWorkspaceScope == scope else { return }
                    companyWorkspace = scope
                } label: {
                    HStack {
                        Label("Business profiles", systemImage: "building.2")
                        Spacer()
                        Image(systemName: "chevron.forward").font(.footnote.weight(.semibold))
                            .foregroundStyle(.tertiary).accessibilityHidden(true)
                    }
                    .frame(minHeight: CompanionSpacing.tapTarget)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("settings-company")
            }
            if let connection = session.connection {
                if session.isMobileAccount {
                    NavigationLink { AccountUsageView(connectionID: connection.id) } label: {
                        Label { Text("Balance and usage", tableName: "StartupBotMobile") } icon: { Image(systemName: "chart.bar") }
                    }
                    .accessibilityIdentifier("settings-account-usage")
                } else if session.status != .unauthorized, session.canAdminister {
                    EngineQuotaButton(connectionID: connection.id)
                        .id(session.clientRevision)
                }
            }
            if let ui = FriendInvitation.resolve(locale.identifier) {
                Button { friendInvite.wrappedValue = ui } label: {
                    Label { Text(verbatim: ui["menu"]).foregroundStyle(.primary) } icon: {
                        FriendSpark().frame(width: 22, height: 22).accessibilityHidden(true)
                    }
                }
                .accessibilityIdentifier("invite-friends")
            }
            if let origin = PersonalInboxView.origin {
                NavigationLink {
                    PersonalInboxView(origin: origin).background { ChatPaperView() }.navigationTitle("Messages").navigationBarTitleDisplayMode(.inline)
                } label: {
                    Label("Messages", image: "MessagesCrest")
                }
            }
            Section {
                if session.isMobileAccount {
                    ComputerConnectionActions(identifier: "settings-computers") { title, icon, _ in
                        Label { title } icon: { Image(systemName: icon) }
                    }
                } else if let connection = session.connection {
                    NavigationLink {
                        ConnectedComputersView()
                    } label: {
                        ComputerSettingsRow(
                            name: Text(verbatim: connection.name),
                            status: computerStatusText,
                            connected: session.status == .live
                        )
                    }
                } else {
                    Button {
                        onConnect?()
                    } label: {
                        ComputerSettingsRow(
                            name: Text("Connect a computer"),
                            status: Text("Not connected"),
                            connected: false
                        )
                    }
                    .accessibilityIdentifier("settings-computers")
                    .disabled(onConnect == nil)
                }
            }

            MobileChatButton(title: session.isMobileAccount ? "Sign in to another account" : "Sign up or sign in")
                .tint(ComputerHelp.actionTint)
            if session.isMobileAccount, let id = session.connection?.id {
                Section {
                    if let gateway = MobileChatButton.connection, gateway.activeEndpoint?.url == session.connection?.activeEndpoint?.url {
                        MobileSecurityButton(connection: gateway)
                            .tint(ComputerHelp.actionTint)
                    }
                    if !session.state.planOnly {
                        NavigationLink { ManagedAiSchedulesView(connectionID: id) } label: {
                            Label("Scheduled AI",systemImage:"clock")
                        }
                        NavigationLink { NativeTodayView(connectionID: id) } label: {
                            Label("Today and reminders", systemImage: "calendar")
                        }
                    }
                }
            }
            Section {
                Picker(selection: $activityDetail) {
                    ForEach(ActivityDetail.allCases, id: \.rawValue) { level in
                        Text(LocalizedStringKey(level.label)).tag(level.rawValue)
                    }
                } label: {
                    Label {
                        Text("Activity")
                    } icon: {
                        SettingsIcon(symbol: "wrench.and.screwdriver.fill", color: .purple)
                    }
                }
                .tint(Color.primary.opacity(0.78))

                Picker(selection: $islandIntro) {
                    ForEach(IslandIntro.allCases, id: \.rawValue) { option in
                        Text(LocalizedStringKey(option.label)).tag(option.rawValue)
                    }
                } label: {
                    Label {
                        Text("Bot intro animation")
                    } icon: {
                        SettingsIcon(symbol: "sparkles", color: .pink)
                    }
                }
                .tint(Color.primary.opacity(0.78))

                if session.isMobileAccount {
                    NavigationLink { PhoneTwinChatView() } label: {
                        Label { Text("AI Twin") + Text(verbatim:" · ") + Text("Memory", tableName: "DeviceMemory") } icon: {
                            SettingsIcon(symbol: "sparkles", color: .teal)
                        }
                    }
                    .accessibilityIdentifier("settings-local-twin")
                }

                Toggle(isOn: $messageDot) {
                    Label {
                        Text(LocalizedStringResource("messageDot", defaultValue: "Unread message dot", table: "ProductPrivacy"))
                    } icon: {
                        SettingsIcon(symbol: "circle.fill", color: .red)
                    }
                }
                .accessibilityIdentifier("settings-message-dot")

                Toggle(isOn: $messageSound) {
                    Label {
                        Text(LocalizedStringResource("messageSound", defaultValue: "New message sound", table: "ProductPrivacy"))
                    } icon: {
                        SettingsIcon(symbol: messageSound ? "speaker.wave.2.fill" : "speaker.slash.fill", color: .blue)
                    }
                }
                .accessibilityIdentifier("settings-message-sound")
                .onChange(of: messageSound) { _, _ in
                    NotificationCenter.default.post(name: Notification.Name("startupbot.messageSoundChanged"), object: nil)
                }
                if messageSound && session.notificationAuthorization != .authorized {
                    Button {
                        Task { await session.enableNotifications() }
                    } label: {
                        HStack {
                            Text("Notifications").foregroundStyle(ComputerHelp.actionTint)
                            Spacer()
                            Text(LocalizedStringKey(session.notificationStatusText)).foregroundStyle(Color.primary.opacity(0.78))
                        }
                    }
                }

                NavigationLink {
                    QuickRepliesEditor()
                } label: {
                    Label {
                        Text("Quick Replies")
                    } icon: {
                        SettingsIcon(symbol: "bolt.fill", color: .yellow)
                    }
                }
            } header: {
                Text("Chat")
            }

            ReadingSettings()

            Section {
                Toggle(isOn: $tinyDictation) {
                    Label { Text(verbatim: "TinyASR") } icon: { SettingsIcon(symbol: "mic", color: .blue) }
                }
                if tinyDictation && !TinyDictation.languages.isEmpty {
                    Picker(selection: $tinyLanguage) {
                        Text(AppLanguage.system.label).tag("")
                        ForEach(TinyDictation.languages, id: \.key) { option in
                            Text(verbatim: option.label).tag(option.key)
                        }
                    } label: {
                        Label {
                            Text(verbatim: "TinyASR · " + AppLanguage.message("Language"))
                        } icon: { SettingsIcon(symbol: "waveform", color: .blue) }
                    }
                    .pickerStyle(.navigationLink)
                }
            }

            Section {
                Picker(selection: $language) {
                    ForEach(AppLanguage.allCases) { option in
                        Text(option.label).tag(option.rawValue)
                    }
                } label: {
                    Label {
                        Text("Language")
                    } icon: {
                        SettingsIcon(symbol: "globe", color: .teal)
                    }
                }
            }

            Section {
                Button { showingPrivacy = true } label: {
                    Label { ProductPrivacyCopy.title } icon: {
                        SettingsIcon(symbol: "hand.raised.fill", color: .blue)
                    }
                }
                .accessibilityIdentifier("settings-privacy")
            }

            if session.connection != nil {
                Section("Workspace") {
                    if !session.isMobileAccount {
                        NavigationLink {
                            AiTwinView().id(session.connection?.id)
                        } label: {
                            Label("AI Twin", systemImage: "sparkles")
                        }
                    }

                    NavigationLink {
                        TasksRoutinesView(connectionID: session.connection?.id)
                            .id(session.connection?.id)
                    } label: {
                        Label {
                            Text("Threads & Routines")
                        } icon: {
                            SettingsIcon(symbol: "calendar.badge.clock", color: .orange)
                        }
                    }

                    if session.canReadWorkspaceInventory {
                        NavigationLink {
                            WorkspaceInventoryView(connectionID: session.connection?.id, connectionRevision: session.clientRevision).id(session.clientRevision)
                        } label: {
                            Label { Text("Workspace files", tableName: "WorkspaceInventory") } icon: { SettingsIcon(symbol: "folder", color: .blue) }
                        }
                        .accessibilityIdentifier("settings-workspace-inventory")
                    }

                    if session.canReadAppsDashboard {
                        NavigationLink {
                            AppsDashboardView(connectionID: session.connection?.id).id(session.connection?.id)
                        } label: {
                            Label {
                                Text("Apps and sites", tableName: "AppsDashboard")
                            } icon: {
                                SettingsIcon(symbol: "square.grid.2x2", color: .blue)
                            }
                        }
                        .accessibilityIdentifier("settings-apps-dashboard")
                    }

                    if !session.isMobileAccount && session.canAdminister {
                        NavigationLink {
                            ProviderDiagnosticsView(connectionID: session.connection?.id).id(session.connection?.id)
                        } label: {
                            Label { Text("Provider diagnostics", tableName: "ProviderDiagnostics") } icon: {
                                SettingsIcon(symbol: "chart.bar.xaxis", color: .blue)
                            }
                        }
                        NavigationLink {
                            ConnectedAppsView()
                        } label: {
                            Label {
                                Text("Connect Apps")
                            } icon: {
                                SettingsIcon(symbol: "link", color: .blue)
                            }
                        }
                    }
                }
            }
            if session.isMobileAccount, session.connection != nil, !session.state.planOnly {
                Section {
                    Button {
                        erasing = true
                        Task {
                            eraseHistory = await session.prepareMobileHistoryErasure(language: locale.identifier.replacingOccurrences(of: "_", with: "-"))
                            showingEraseConfirmation = eraseHistory != nil
                            erasing = false
                        }
                    } label: {
                        Text("Erase standalone chat history", tableName: "StartupBotMobile")
                    }
                    .foregroundStyle(.primary)
                    .accessibilityIdentifier("settings-erase-history")
                    .disabled(erasing)
                    .alert(Text("Erase standalone chat history", tableName: "StartupBotMobile"), isPresented: $showingEraseConfirmation) {
                        Button("Cancel", role: .cancel) { eraseHistory = nil }
                        Button(role: .destructive) {
                            let confirmed = eraseHistory
                            eraseHistory = nil
                            erasing = true
                            Task { await confirmed?(); erasing = false }
                        } label: { Text("Erase standalone chat history", tableName: "StartupBotMobile") }
                    } message: {
                        Text("Permanently erase all standalone chats for this account from the active chat database? Inbox, wallet records and backups are outside this action.", tableName: "StartupBotMobile")
                    }
                }
            }
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: session.companyWorkspaceIdentity) { _, identity in
            if companyWorkspace?.identity != identity { companyWorkspace = nil }
        }
        .sheet(item: $companyWorkspace) { scope in
            if scope.identity == session.companyWorkspaceIdentity {
                CompanyWorkspaceView(identity: scope.identity)
            }
        }
        .sheet(isPresented: $showingPrivacy) {
            NavigationStack {
                PrivacySettingsView()
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            SheetDoneButton { showingPrivacy = false }
                        }
                    }
            }
        }
    }

    private var statusText: Text { session.status.settingsText }

    private var computerStatusText: Text {
        guard session.connections.count > 1 else { return statusText }
        return statusText + Text(verbatim: " · ") + Text("\(session.connections.count) saved")
    }
}

private struct ComputerSettingsRow: View {
    let name: Text
    let status: Text
    let connected: Bool
    var symbol = "laptopcomputer"

    var body: some View {
        HStack(spacing: CompanionSpacing.row) {
            ZStack {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(MausPalette.color("blue").opacity(0.14))
                    .frame(width: 38, height: 38)
                Image(systemName: symbol)
                    .foregroundStyle(MausPalette.color("blue"))
            }
            .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 3) {
                name
                    .foregroundStyle(.primary)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 5) {
                    Circle()
                        .fill(connected ? Color.green : Color.secondary)
                        .frame(width: 7, height: 7)
                    status
                        .font(CompanionType.detail)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

private struct SettingsIcon: View {
    let symbol: String
    let color: Color

    var body: some View {
        Image(systemName: symbol)
            .resizable()
            .scaledToFit()
            .fontWeight(.semibold)
            .foregroundStyle(.white)
            .frame(width: 18, height: 18)
            .frame(width: 28, height: 28)
            .background(color, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .accessibilityHidden(true)
    }
}

struct ComputerConnectionActions<Row: View>: View {
    @EnvironmentObject private var session: Session
    let identifier: String
    @ViewBuilder let row: (Text, String, Bool) -> Row

    var body: some View {
        if session.isMobileAccount && !session.hasSavedComputer {
            let hasOtherAccounts = session.connections.contains { $0.id != session.connection?.id }
            ProviderPairingButton {
                Haptics.selection()
                session.beginPairing()
            } label: {
                row(Text("Connect a computer"), "laptopcomputer", !hasOtherAccounts)
            }
            .accessibilityIdentifier(identifier)
            if hasOtherAccounts {
                NavigationLink { ConnectedComputersView() } label: {
                    row(Text("Other accounts", tableName: "StartupBotMobile"), "person.2", true)
                }
                .accessibilityIdentifier(identifier + "-accounts")
            }
        } else {
            NavigationLink { ConnectedComputersView() } label: {
                row(Text("Computers"), "laptopcomputer", true)
            }
            .accessibilityIdentifier(identifier)
        }
    }
}

struct ConnectedComputersView: View {
    @EnvironmentObject private var session: Session
    @State private var pendingRemoval: Connection?

    private var removalTitle: LocalizedStringKey {
        guard let name = pendingRemoval?.name else { return "Remove this computer?" }
        return "Remove \(name)?"
    }

    private var otherComputers: [Connection] {
        session.connections.filter { $0.id != session.connection?.id && $0.serverEnvironmentId?.hasPrefix("startupbot-mobile:") != true }
    }

    private var otherAccounts: [Connection] {
        session.connections.filter { $0.id != session.connection?.id && $0.serverEnvironmentId?.hasPrefix("startupbot-mobile:") == true }
    }

    var body: some View {
        List {
            if !session.isMobileAccount, let active = session.connection {
                Section("Current computer") {
                    NavigationLink {
                        ConnectionSecurityView()
                    } label: {
                        ComputerSettingsRow(
                            name: Text(verbatim: active.name),
                            status: session.status.settingsText,
                            connected: session.status == .live
                        )
                    }
                }
            }

            if !otherComputers.isEmpty {
                Section("Other computers") {
                    ForEach(otherComputers) { computer in
                        WorkspaceSwitchButton(saved: computer, revision: session.clientRevision,
                                              beforeSwitch: { Haptics.selection() }) {
                            HStack(spacing: CompanionSpacing.row) {
                                ProfileAvatar(name: computer.name, size: 38)
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(verbatim: AgentDirectory.workspaceName(computer, among: session.connections))
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Text("Tap to switch")
                                        .font(CompanionType.detail)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Text("Use")
                                    .font(CompanionType.content.weight(.semibold))
                                    .foregroundStyle(MausPalette.color("blue"))
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .swipeActions {
                            Button("Remove", role: .destructive) {
                                pendingRemoval = computer
                            }
                        }
                        .accessibilityHint("Switches StartupBot to this computer")
                    }
                }
            }

            if !otherAccounts.isEmpty {
                Section {
                    ForEach(otherAccounts) { account in
                        WorkspaceSwitchButton(saved: account, revision: session.clientRevision) {
                            ComputerSettingsRow(name: Text(verbatim: AgentDirectory.workspaceName(account, among: session.connections)), status: Text("Tap to switch"),
                                                connected: false, symbol: "iphone")
                        }
                        .swipeActions {
                            Button("Remove", role: .destructive) { pendingRemoval = account }
                        }
                    }
                } header: {
                    Text("Other accounts", tableName: "StartupBotMobile")
                }
            }

            Section {
                ProviderPairingButton {
                    Haptics.selection()
                    session.beginPairing()
                } label: {
                    if session.hasSavedComputer {
                        Label("Connect another computer", systemImage: "plus.circle.fill")
                    } else {
                        Label("Connect a computer", systemImage: "laptopcomputer")
                    }
                }
            }
        }
        .navigationTitle(session.isMobileAccount && !session.hasSavedComputer
                         ? Text("Other accounts", tableName: "StartupBotMobile") : Text("Computers"))
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(
            removalTitle,
            isPresented: Binding(
                get: { pendingRemoval != nil },
                set: { if !$0 { pendingRemoval = nil } }
            ),
            titleVisibility: .visible
        ) {
            Button("Remove from this device", role: .destructive) {
                guard let pendingRemoval else { return }
                session.forgetConnection(id: pendingRemoval.id)
                self.pendingRemoval = nil
            }
            Button("Cancel", role: .cancel) { pendingRemoval = nil }
        } message: {
            Text("This removes the saved connection from this device only.")
        }
    }
}

struct ConnectionSecurityView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var confirmingSignOut = false
    @State private var editingAddress = false
    @State private var addressText = ""
    @State private var showingFullAddress = false
    @State private var copiedAddress = false
    @State private var refreshing = false

    var body: some View {
        Form {
            if let connection = session.connection {
                Section {
                    HStack(spacing: CompanionSpacing.row) {
                        ProfileAvatar(name: connection.name, size: 46)
                        VStack(alignment: .leading, spacing: CompanionSpacing.tight) {
                            Text(connection.name)
                                .font(CompanionType.title)
                            Label {
                                session.status.settingsText
                            } icon: {
                                Image(systemName: session.status == .live ? "checkmark.circle.fill" : "circle.dotted")
                            }
                                .font(CompanionType.content)
                                .foregroundStyle(session.status == .live ? Color.green : Color.secondary)
                        }
                    }
                    .padding(.vertical, 4)
                    .accessibilityElement(children: .combine)
                }

                Section {
                    DisclosureGroup("Connection details") {
                        VStack(alignment: .leading, spacing: 12) {
                            Group {
                                if showingFullAddress {
                                    Text(connection.displayAddress)
                                        .textSelection(.enabled)
                                } else {
                                    Text(shortened(connection.displayAddress))
                                        .lineLimit(1)
                                        .truncationMode(.middle)
                                }
                            }
                            .font(CompanionType.detail.monospaced())
                            .foregroundStyle(.secondary)

                            HStack(spacing: 16) {
                                Button(showingFullAddress ? "Hide full address" : "Show full address") {
                                    showingFullAddress.toggle()
                                }
                                Button {
                                    UIPasteboard.general.string = connection.displayAddress
                                    copiedAddress = true
                                } label: { CopyActionLabel(copied: $copiedAddress) }
                            }
                            .font(CompanionType.content.weight(.medium))
                        }
                        .padding(.top, 10)
                    }

                    if !session.isMobileAccount {
                        Button("Edit address") {
                            addressText = connection.displayAddress
                            editingAddress = true
                        }
                    }
                }

                Section("Troubleshooting") {
                    (session.isMobileAccount ? session.status.settingsText : troubleshootingText)
                        .font(CompanionType.content)
                        .foregroundStyle(.secondary)

                    Button {
                        refreshing = true
                        Task {
                            await session.refresh()
                            refreshing = false
                        }
                    } label: {
                        HStack {
                            Text("Try reconnecting")
                            if refreshing {
                                Spacer()
                                ProgressView().controlSize(.small)
                            }
                        }
                    }
                    .disabled(refreshing)
                }

                Section {
                    Button("Remove connection from this device", role: .destructive) {
                        confirmingSignOut = true
                    }
                }
            } else {
                ContentUnavailableView("No computer connected", systemImage: "laptopcomputer.slash")
            }
        }
        .navigationTitle("Connection & Security")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Edit address", isPresented: $editingAddress) {
            TextField("Computer address", text: $addressText)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Save") {
                if !session.updateAddress(addressText) {
                    session.actionError = AppLanguage.message("That address doesn't look right. Copy it from Phone settings and try again.")
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Use the address shown in Phone settings on your computer. Your pairing is kept.")
        }
        .confirmationDialog(
            "Remove this connection?",
            isPresented: $confirmingSignOut,
            titleVisibility: .visible
        ) {
            Button("Remove from this device", role: .destructive) {
                session.signOut()
                dismiss()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            if session.isMobileAccount {
                Text("This removes the account from this device. It does not erase account history or revoke other sessions.", tableName: "StartupBotMobile")
            } else {
                Text("This removes the connection from this device only. It does not revoke this device on your Mac. To remove Mac-side access, open StartupBot → Settings → Phone and remove it there.")
            }
        }
    }

    private var troubleshootingText: Text {
        switch session.status {
        case .live:
            return Text("This computer is connected and responding normally.")
        case .connecting:
            return Text("StartupBot is trying the saved connection automatically.")
        case let .offline(reason):
            return Text(verbatim: reason)
        case .unauthorized:
            return Text("This device was removed from the computer. Pair it again to reconnect.")
        case .unpaired:
            return Text("This device is not paired with a computer.")
        }
    }

    private func shortened(_ address: String) -> String {
        guard address.count > 14 else { return address }
        let leadingCount = min(20, max(8, address.count - 8))
        return "\(address.prefix(leadingCount))…\(address.suffix(6))"
    }
}

extension Session.Status {
    var settingsText: Text {
        switch self {
        case .live: return Text("Connected")
        case .connecting: return Text("Connecting…")
        case .unpaired: return Text("Not paired")
        case .unauthorized: return Text("Needs pairing")
        case .offline: return Text("Offline")
        }
    }
}

// Keep readable consent text when a locale has no ProductPrivacy table.
enum ProductPrivacyCopy {
    static var title: Text {
        Text(LocalizedStringResource(
            "privacy", defaultValue: "Privacy", table: "ProductPrivacy"
        ))
    }
    static var sharing: Text {
        Text(LocalizedStringResource(
            "sharing", defaultValue: "Allow sharing with AI providers and tools", table: "ProductPrivacy"
        ))
    }
    static var disclosure: Text {
        Text(LocalizedStringResource(
            "disclosure", defaultValue: "Your messages, attachments, and relevant context may go through the paired computer or mobile service to the configured third-party AI providers and tools for processing. AI can make mistakes. Allow this sharing for this connection until you disconnect or turn off sharing in Settings?", table: "ProductPrivacy"
        ))
    }
    static func chatDisclosure(recipient: String?) -> Text {
        guard let recipient else { return chatDisclosure }
        let template = AppLanguage.message(LocalizedStringResource(
            "chat_recipient", defaultValue: "%@ gets your messages and may receive saved context. StartupBot saves chats for sync. Credits may apply. Sharing stays on until you sign out or turn it off in Privacy.", table: "ProductPrivacy"
        ))
        return Text(verbatim: String(format: template, recipient))
    }
    static var chatDisclosure: Text {
        Text(LocalizedStringResource(
            "chat_disclosure", defaultValue: "Your AI (for example, ChatGPT, Claude or Grok) gets your messages and may receive saved context. StartupBot saves chats for sync. Credits may apply. Sharing stays on until you sign out or turn it off in Privacy.", table: "ProductPrivacy"
        ))
    }
    static func sendDisclosure(recipient: String?) -> Text {
        guard let recipient else { return Text(LocalizedStringResource(
            "sendDisclosure", defaultValue: "Share messages, files and context with your AI providers and tools for this connection? (for example, ChatGPT, Claude or Grok)", table: "ProductPrivacy"
        )) }
        return Text(verbatim: recipient + " · ") + pairedDisclosure
    }
    static var pairedDisclosure: Text {
        Text(LocalizedStringResource(
            "pairedDisclosure", defaultValue: "Share messages, files and context with your AI providers and tools for this connection?", table: "ProductPrivacy"
        ))
    }
    static var allowAndSend: Text {
        Text(LocalizedStringResource(
            "allowAndSend", defaultValue: "Allow and send", table: "ProductPrivacy"
        ))
    }
    static var decline: Text {
        Text(LocalizedStringResource(
            "decline", defaultValue: "Not now", table: "ProductPrivacy"
        ))
    }
    static var inactive: Text {
        Text(LocalizedStringResource(
            "inactive", defaultValue: "Analytics is off in this build. Your preference is saved.", table: "ProductPrivacy"
        ))
    }
}

struct PrivacySettingsView: View {
    @Environment(\.locale) private var locale
    @EnvironmentObject private var session: Session
    @AppStorage(ProductAnalytics.preference) private var shareAnalytics = false
    @AppStorage(ProductAnalytics.detailPreference) private var sharedAIScope: String?

    @State private var draftScope: CompanionClient.MobileHistoryScope?
    @State private var draftRevision: UUID?
    @State private var deletionRevision: UUID?

    private var deletionURL: URL? {
        guard session.isMobileAccount, let connection = session.connection else { return nil }
        return AccountDeletion.destination(
            configured: MobileChatButton.origin?.string, active: connection.activeEndpoint?.url,
            environment: connection.serverEnvironmentId
        )
    }
    @State private var updatingDrafts = false
    @State private var draftUpdateFailed = false

    private func updateDrafts(_ enabled: Bool, scope: CompanionClient.MobileHistoryScope) {
        guard !updatingDrafts, let revision = draftRevision, revision == session.clientRevision else { return }
        updatingDrafts = true
        Task {
            let result = try? await session.reviewClient(revision).setDraftPrompts(enabled, scope: scope)
            guard revision == session.clientRevision else { return }
            updatingDrafts = false
            draftUpdateFailed = result?.account != scope.account || result?.draftPrompts != enabled
            if !draftUpdateFailed { draftScope = result }
        }
    }

    var body: some View {
        Form {
            if session.isMobileAccount, let id = session.connection?.id {
                NavigationLink {
                    PersonalUpdatesView(connectionID: id)
                } label: {
                    Label(UpdatesTitle.localized(locale), systemImage: "slider.horizontal.3")
                }
                Section {
                    if draftRevision == session.clientRevision, let scope = draftScope, let enabled = scope.draftPrompts {
                        Toggle(isOn: Binding(get: { enabled }, set: { updateDrafts($0, scope: scope) })) {
                            Text("Send desktop tasks to my receiving computer", tableName: "StartupBotMobile")
                        }.disabled(updatingDrafts)
                    }
                    if draftUpdateFailed {
                        Text("Something went wrong").foregroundStyle(.red)
                    }
                }
            }

            if session.connection != nil {
                let revision = session.clientRevision
                Section {
                    Toggle(isOn: Binding(get: { session.allowsAI }, set: { session.allowAI($0, for: revision) })) {
                        ProductPrivacyCopy.sharing
                    }
                    .accessibilityIdentifier("privacy-ai-sharing")
                } footer: {
                    (session.isMobileAccount ? ProductPrivacyCopy.chatDisclosure : ProductPrivacyCopy.disclosure)
                        .foregroundStyle(Color.primary.opacity(0.82))
                }
            }
            if let drafts = session.localDrafts {
                LocalDraftPreference(store: drafts, revision: session.clientRevision)
                    .id(session.clientRevision)
            }
            Section {
                let consent = Binding(
                    get: { shareAnalytics },
                    set: { enabled in
                        shareAnalytics = enabled
                        ProductAnalytics.configure(enabled)
                    }
                )
                let label = Text("Help improve StartupBot")
                HStack(spacing: CompanionSpacing.row) {
                    Button { consent.wrappedValue.toggle() } label: {
                        label.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityHidden(true)
                    Toggle(isOn: consent) { label }
                        .labelsHidden()
                        .accessibilityLabel(label)
                        .accessibilityIdentifier("privacy-analytics")
                }
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    if !ProductAnalytics.isAvailable {
                        ProductPrivacyCopy.inactive
                    }
                    Text("Google Analytics receives feature usage, a random installation ID and a coded account ID when signed in. No messages, files or keys.")
                }
                .foregroundStyle(Color.primary.opacity(0.82))
            }
            if shareAnalytics && ProductAnalytics.isAvailable {
                Section {
                    Toggle("Share AI usage statistics", isOn: Binding(
                        get: { sharedAIScope == ProductAnalytics.detailScope },
                        set: { ProductAnalytics.setAIUsage($0) }
                    ))
                    .accessibilityIdentifier("privacy-ai-usage")
                } footer: {
                    Text("Share AI usage details with Google Analytics")
                        .foregroundStyle(Color.primary.opacity(0.82))
                }
            }
            Section { ProductPrivacyLinks() }
            if deletionRevision == session.clientRevision, let destination = deletionURL {
                Section {
                    Link(destination: destination) { Text("delete", tableName: "ProductPrivacy") }
                } footer: {
                    Text("deleteHelp", tableName: "ProductPrivacy")
                }
            }
        }
        .task(id: session.clientRevision) {
            deletionRevision = nil
            guard session.isMobileAccount else { return }
            let revision = session.clientRevision
            draftRevision = nil
            updatingDrafts = false
            draftUpdateFailed = false
            let scope = try? await session.reviewClient(revision).mobileHistoryScope()
            guard !Task.isCancelled, session.clientRevision == revision else { return }
            draftScope = scope
            draftRevision = revision
            guard deletionURL != nil, let scope,
                  (try? await session.reviewClient(revision).supportsDeletionReview(account: scope.account)) == true,
                  !Task.isCancelled, session.clientRevision == revision else { return }
            deletionRevision = revision
        }
        .navigationTitle(ProductPrivacyCopy.title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct LocalDraftPreference: View {
    @EnvironmentObject private var session: Session
    let store: LocalChatDrafts
    let revision: UUID
    @State private var pendingChange: Bool?
    @State private var confirming = false

    private func apply(_ value: Bool) {
        guard session.clientRevision == revision, session.localDrafts == store, store.enabled != value else { return }
        do { try store.setEnabled(value); failed = false }
        catch { failed = true }
        enabled = store.enabled
        session.objectWillChange.send()
    }

    @State private var enabled = false
    @State private var failed = false

    var body: some View {
        Section {
            Toggle(isOn: Binding(get: { enabled }, set: { value in
                if session.needsDraftModeConfirmation {
                    pendingChange = value
                    confirming = true
                } else {
                    apply(value)
                }
            })) { Text("Keep unsent text on this device", tableName: "StartupBotMobile") }
            if failed { Text("Could not update local drafts.", tableName: "StartupBotMobile") }
        } footer: {
            VStack(alignment: .leading) {
                Text("Check history before resending after a restart or settings change. A new send may cost extra.", tableName: "StartupBotMobile")
                Text("Includes imported and dictated text, up to 32 KiB per chat. Reconnect to restore within 24 hours of editing. The app cleans up expired copies when opened or resumed. Attachments are excluded. Sending clears the saved copy before delivery. Turning this off removes local drafts.", tableName: "StartupBotMobile")
            }
        }
        .onAppear { enabled = store.enabled }
        .alert(Text("Change draft saving with unconfirmed messages?", tableName: "StartupBotMobile"), isPresented: $confirming) {
            Button(role: .cancel) { pendingChange = nil } label: { Text("Cancel") }
            Button(role: .destructive) {
                if let pendingChange { apply(pendingChange) }
                pendingChange = nil
            } label: { Text("Change anyway", tableName: "StartupBotMobile") }
        } message: {
            Text("Messages may already have been processed. Changing this setting or restarting can give a retry a new ID and charge you twice. Check history before resending. Turning saving off also removes local drafts.", tableName: "StartupBotMobile")
        }
    }
}
