// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import CompanionCore
import UIKit

extension Connection {
    var settingsKind: LocalizedStringResource {
        if isStandaloneAccount { return "Cloud account" }
        return pairedWithServer ? "Server" : "Computer"
    }

    var removalNotice: LocalizedStringResource {
        if pairedWithServer {
            return "This removes the saved connection from this device. StartupBot will try to end the server session."
        }
        return "This removes the connection from this device only. To revoke access, open StartupBot → Settings → Phone on the paired computer and remove this device."
    }

    var settingsSymbol: String {
        if isStandaloneAccount { return "cloud" }
        return pairedWithServer ? "server.rack" : "laptopcomputer"
    }
}

struct SettingsView: View {
    @Environment(\.locale) private var locale
    @EnvironmentObject private var session: Session
    @State private var eraseHistory: (() async -> Void)?
    @State private var showingEraseConfirmation = false
    @State private var erasing = false
    @State private var enablingNotifications = false
    @AppStorage(PrefKey.activityDetail) private var activityDetail = ActivityDetail.full.rawValue
    @AppStorage(PrefKey.islandIntro) private var islandIntro = IslandIntro.oncePerBot.rawValue
    @AppStorage(PrefKey.language) private var language = AppLanguage.system.rawValue
    private let onConnect: (() -> Void)?

    init(onConnect: (() -> Void)? = nil) {
        self.onConnect = onConnect
    }

    var body: some View {
        Form {
            if let origin = PersonalInboxView.origin {
                NavigationLink {
                    PersonalInboxView(origin: origin).navigationTitle("Messages").navigationBarTitleDisplayMode(.inline)
                } label: {
                    Label("Messages", systemImage: "bubble.left.and.bubble.right")
                }
            }
            Section(header: Text(session.connection?.settingsKind ?? "Computer")) {
                if let connection = session.connection {
                    NavigationLink {
                        ConnectedComputersView()
                    } label: {
                        ConnectionSettingsRow(
                            symbol: connection.settingsSymbol,
                            name: Text(verbatim: connection.name),
                            status: connectionStatusText,
                            connected: session.status == .live
                        )
                    }
                } else {
                    Button {
                        onConnect?()
                    } label: {
                        ConnectionSettingsRow(
                            symbol: "laptopcomputer",
                            name: Text("Connect a computer"),
                            status: Text("Not connected"),
                            connected: false
                        )
                    }
                    .disabled(onConnect == nil)
                }
            }

            if session.isMobileAccount, let id = session.connection?.id {
                Section {
                    NavigationLink { NativeTodayView(connectionID: id) } label: {
                        Label("Today and reminders", systemImage: "calendar")
                    }
                }
            }
            MobileChatButton(title: session.isMobileAccount
                             ? (session.status == .live ? "Sign in to another account" : "Sign in to your account")
                             : "Chat without a computer")
            if session.isMobileAccount, let gateway = ReviewEntry.gateway, let origin = gateway.baseURL {
                ReviewEntry(origin: origin, revision: session.clientRevision)
                    .id(session.clientRevision)
            }
            if session.isMobileAccount, let id = session.connection?.id {
                if let drafts = session.localDrafts { LocalDraftPreference(store: drafts, revision: session.clientRevision).id(session.clientRevision) }
                Section {
                    NavigationLink { AccountUsageView(connectionID: id) } label: {
                        Label {
                            Text("Balance and usage", tableName: "StartupBotMobile")
                        } icon: { Image(systemName: "chart.bar") }
                    }
                    NavigationLink { MobileProvidersView(connectionID: id) } label: {
                        Label("AI for new chats", systemImage: "text.bubble")
                    }
                    NavigationLink { ManagedAiSchedulesView(connectionID: id) } label: {
                        Label("Scheduled AI",systemImage:"clock")
                    }
                    Button(role: .destructive) {
                        erasing = true
                        Task {
                            eraseHistory = await session.prepareMobileHistoryErasure(language: locale.identifier.replacingOccurrences(of: "_", with: "-"))
                            showingEraseConfirmation = eraseHistory != nil
                            erasing = false
                        }
                    } label: {
                        Text("Erase standalone chat history", tableName: "StartupBotMobile")
                    }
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
            Section {
                if notificationsAreEnabled {
                    notificationRow
                        .accessibilityHint(notificationAccessibilityHint)
                } else {
                    Button {
                        enablingNotifications = true
                        Task {
                            await session.enableNotifications()
                            enablingNotifications = false
                        }
                    } label: {
                        notificationRow
                    }
                    .disabled(enablingNotifications)
                    .accessibilityHint(notificationAccessibilityHint)
                }
            } footer: {
                if session.isMobileAccount {
                    Text("View personal AI results in Scheduled AI. Push notifications for these runs are unavailable.", tableName: "StartupBotMobile")
                } else {
                    Text("Alerts arrive while StartupBot is open or was recently in the background. Closed-app delivery is not available yet.")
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
            } footer: {
                Text(LocalizedStringKey(ActivityDetail(rawValue: activityDetail)?.caption ?? ""))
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
            } footer: {
                Text("Changes the language inside StartupBot. Buttons drawn by iOS itself follow the phone's language, which you can set for this app in iOS Settings.")
            }

            if session.connection != nil {
                Section("Workspace") {
                    NavigationLink {
                        AiTwinView().id(session.connection?.id)
                    } label: {
                        Label("AI Twin", systemImage: "sparkles")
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

                    if session.canAdminister {
                        NavigationLink {
                            ConnectedAppsView()
                        } label: {
                            Label {
                                Text("Connected Apps")
                            } icon: {
                                SettingsIcon(symbol: "link", color: .blue)
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .task { await session.refreshNotificationAuthorization() }
    }

    private var notificationsAreEnabled: Bool {
        switch session.notificationAuthorization {
        case .authorized, .provisional, .ephemeral: return true
        default: return false
        }
    }

    private var notificationAccessibilityHint: LocalizedStringKey {
        if notificationsAreEnabled { return "Notifications are enabled" }
        if session.notificationAuthorization == .denied { return "Opens device Settings" }
        return "Asks for permission to send notifications"
    }

    private var notificationRow: some View {
        HStack(spacing: 12) {
            SettingsIcon(symbol: "bell.fill", color: .red)
            Text("Notifications")
                .foregroundStyle(.primary)
            Spacer()
            if enablingNotifications {
                ProgressView()
                    .controlSize(.small)
            } else {
                Text(LocalizedStringKey(session.notificationStatusText))
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var statusText: Text { session.status.settingsText(standalone: session.isMobileAccount) }

    private var connectionStatusText: Text {
        guard session.connections.count > 1 else { return statusText }
        return statusText + Text(verbatim: " · ") + Text("\(session.connections.count) saved")
    }
}

private struct ConnectionSettingsRow: View {
    let symbol: String
    let name: Text
    let status: Text
    let connected: Bool

    var body: some View {
        HStack(spacing: 12) {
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
                    .lineLimit(1)
                HStack(spacing: 5) {
                    Circle()
                        .fill(connected ? Color.green : Color.secondary)
                        .frame(width: 7, height: 7)
                    status
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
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
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: 28, height: 28)
            .background(color, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .accessibilityHidden(true)
    }
}

struct ConnectedComputersView: View {
    @EnvironmentObject private var session: Session
    @State private var pendingRemoval: Session.SettingsTarget?

    private var removalTitle: LocalizedStringKey {
        guard let name = pendingRemoval?.connection.name else { return "Remove this connection?" }
        return "Remove \(name)?"
    }

    private var otherConnections: [Connection] {
        session.connections.filter { $0.id != session.connection?.id }
    }

    var body: some View {
        List {
            if let active = session.connection {
                Section(header: Text(active.settingsKind)) {
                    NavigationLink {
                        ConnectionSecurityView()
                    } label: {
                        ConnectionSettingsRow(
                            symbol: active.settingsSymbol,
                            name: Text(verbatim: active.name),
                            status: session.status.settingsText(standalone: session.isMobileAccount),
                            connected: session.status == .live
                        )
                    }
                }
            }

            if !otherConnections.isEmpty {
                Section("Other connections") {
                    ForEach(otherConnections) { computer in
                        Button {
                            Haptics.selection()
                            session.switchComputer(to: computer.id)
                        } label: {
                            HStack(spacing: 12) {
                                ProfileAvatar(name: computer.name, size: 38)
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(computer.name)
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Text(computer.settingsKind)
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Text("Use")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(MausPalette.color("blue"))
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .swipeActions {
                            Button("Remove", role: .destructive) {
                                pendingRemoval = session.settingsTarget(for: computer)
                            }
                        }
                        .accessibilityHint("Switches to this connection")
                    }
                }
            }

            Section {
                Button {
                    Haptics.selection()
                    session.beginPairing()
                } label: {
                    Label("Connect a computer", systemImage: "plus.circle.fill")
                }
            } footer: {
                Text("Only the selected connection is active.")
            }
        }
        .navigationTitle("Connections")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(
            removalTitle,
            isPresented: Binding(
                get: { pendingRemoval != nil },
                set: { if !$0 { pendingRemoval = nil } }
            ),
            titleVisibility: .visible,
            presenting: pendingRemoval
        ) { target in
            Button("Remove from this device", role: .destructive) {
                guard session.matchesSettingsTarget(target, active: false) else { return }
                session.forgetConnection(id: target.connection.id)
                self.pendingRemoval = nil
            }
            Button("Cancel", role: .cancel) { pendingRemoval = nil }
        } message: { target in
            Text(target.connection.removalNotice)
        }
    }
}

struct ConnectionSecurityView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var removalTarget: Session.SettingsTarget?
    @State private var addressTarget: Session.SettingsTarget?
    @State private var addressText = ""
    @State private var showingFullAddress = false
    @State private var copiedAddress = false
    @State private var refreshing = false

    var body: some View {
        Form {
            if let connection = session.connection {
                Section {
                    HStack(spacing: 14) {
                        ProfileAvatar(name: connection.name, size: 46)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(connection.name)
                                .font(.headline)
                            Label {
                                session.status.settingsText(standalone: session.isMobileAccount)
                            } icon: {
                                Image(systemName: session.status == .live ? "checkmark.circle.fill" : "circle.dotted")
                            }
                                .font(.subheadline)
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
                            .font(.footnote.monospaced())
                            .foregroundStyle(.secondary)

                            HStack(spacing: 16) {
                                Button(showingFullAddress ? "Hide full address" : "Show full address") {
                                    showingFullAddress.toggle()
                                }
                                Button(copiedAddress ? "Copied" : "Copy") {
                                    UIPasteboard.general.string = connection.displayAddress
                                    copiedAddress = true
                                    Task {
                                        try? await Task.sleep(for: .seconds(2))
                                        copiedAddress = false
                                    }
                                }
                            }
                            .font(.subheadline.weight(.medium))
                        }
                        .padding(.top, 10)
                    }

                    if !connection.isStandaloneAccount {
                        Button("Edit address") {
                            addressText = connection.displayAddress
                            addressTarget = session.settingsTarget(for: connection)
                        }
                    }
                }

                Section("Troubleshooting") {
                    troubleshootingText
                        .font(.subheadline)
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
                        removalTarget = session.settingsTarget(for: connection)
                    }
                }
            } else {
                ContentUnavailableView("No computer connected", systemImage: "laptopcomputer.slash")
            }
        }
        .navigationTitle("Connection & Security")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Edit address", isPresented: Binding(
            get: { addressTarget != nil },
            set: { if !$0 { addressTarget = nil } }
        ), presenting: addressTarget) { target in
            TextField("Computer address", text: $addressText)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Save") {
                guard session.matchesSettingsTarget(target, active: true), !target.connection.isStandaloneAccount else { return }
                if !session.updateAddress(addressText) {
                    session.actionError = AppLanguage.message("That address doesn't look right. Copy it from Phone settings and try again.")
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("Use the address shown in Phone settings on your computer. Your pairing is kept.")
        }
        .confirmationDialog(
            "Remove this connection?",
            isPresented: Binding(
                get: { removalTarget != nil },
                set: { if !$0 { removalTarget = nil } }
            ),
            titleVisibility: .visible,
            presenting: removalTarget
        ) { target in
            Button("Remove from this device", role: .destructive) {
                guard session.matchesSettingsTarget(target, active: true) else { return }
                session.signOut()
                dismiss()
            }
            Button("Cancel", role: .cancel) {}
        } message: { target in
            Text(target.connection.removalNotice)
        }
    }

    private var troubleshootingText: Text {
        switch session.status {
        case .live:
            if session.isMobileAccount { return Text("Your cloud account is connected. You can chat without a computer.") }
            if session.connection?.pairedWithServer == true { return Text("The server is connected.") }
            return Text("This computer is connected and responding normally.")
        case .connecting:
            return Text("StartupBot is trying the saved connection automatically.")
        case let .offline(reason):
            return Text(verbatim: reason)
        case .unauthorized:
            if session.isMobileAccount { return Text("Sign in again") }
            if session.connection?.pairedWithServer == true { return Text("Pair again") }
            return Text("This device was removed from the computer. Pair it again to reconnect.")
        case .unpaired:
            if session.isMobileAccount { return Text("Sign in again") }
            if session.connection?.pairedWithServer == true { return Text("Not paired") }
            return Text("This device is not paired with a computer.")
        }
    }

    private func shortened(_ address: String) -> String {
        guard address.count > 14 else { return address }
        let leadingCount = min(20, max(8, address.count - 8))
        return "\(address.prefix(leadingCount))…\(address.suffix(6))"
    }
}

private extension Session.Status {
    func settingsText(standalone: Bool) -> Text {
        switch self {
        case .live: return Text("Connected")
        case .connecting: return Text("Connecting…")
        case .unpaired: return standalone ? Text("Sign in again") : Text("Not paired")
        case .unauthorized: return standalone ? Text("Sign in again") : Text("Needs pairing")
        case .offline: return Text("Offline")
        }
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
