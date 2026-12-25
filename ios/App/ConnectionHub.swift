import SwiftUI
import CompanionCore

/// Only show destinations supported by the selected account. No provider or computer is connected on tap.
struct ConnectionHub: View {
    @EnvironmentObject private var session: Session
    @Environment(\.locale) private var locale
    let showUpdates: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: CompanionSpacing.section) {
                if let id = session.connection?.id, session.isMobileAccount || session.canAdminister {
                    ConnectionGroup(title: Text("Services")) {
                        link(Text("Connected Apps"), "link", "apps",
                             status: session.isMobileAccount ? Text("Computer only") : nil,
                             last: !session.isMobileAccount) { HubAppsDestination(connectionID: id) }
                        if session.isMobileAccount {
                            DirectChatButton {
                                ConnectionRouteRow(title: Text("Chat with your API key", tableName: "DirectChat"), icon: "key")
                            }
                            link(Text(verbatim: "OpenRouter"), "point.3.connected.trianglepath.dotted", "openrouter", last: true) {
                                PersonalRouterView(connectionID: id)
                            }
                        }
                    }
                }

                ConnectionGroup(title: Text("Workspace")) {
                    if let id = session.connection?.id {
                        if session.isMobileAccount {
                            link(Text("Today and reminders"), "checklist", "today") { NativeTodayView(connectionID: id) }
                            link(Text("Scheduled AI"), "calendar.badge.clock", "schedules") { ManagedAiSchedulesView(connectionID: id) }
                            link(Text("On-device AI Twin", tableName: "PhoneTwin"), "iphone", "local-twin") { PhoneTwinChatView() }
                        } else {
                            link(Text("Threads & Routines"), "calendar.badge.clock", "routines") { TasksRoutinesView(connectionID: id) }
                            link(Text("AI Twin"), "sparkles", "workspace-twin") { AiTwinView() }
                        }
                    }
                    link(Text("Computers"), "laptopcomputer", "computers", last: true) { ConnectedComputersView() }
                }

                ConnectionGroup(title: Text("More")) {
                    if !session.state.updates.isEmpty {
                        Button(action: showUpdates) {
                            ConnectionRouteRow(title: Text("Updates"), icon: "tray",
                                               status: Text("\(session.state.updates.count) active"))
                        }
                        .accessibilityIdentifier("updates-button")
                    }
                    if session.isMobileAccount, let id = session.connection?.id {
                        if session.status != .unauthorized {
                            link(Text(verbatim: UpdatesTitle.localized(locale)), "newspaper", "news") {
                                PersonalUpdatesView(connectionID: id)
                            }
                        }
                        link(Text("Balance and usage", tableName: "StartupBotMobile"), "chart.bar", "usage") {
                            AccountUsageView(connectionID: id)
                        }
                    }
                    link(Text("Settings"), "gearshape", "settings", last: true) { SettingsView() }
                }
            }
            .buttonStyle(ConnectionPressStyle())
            .padding(.horizontal, CompanionLayout.listInset)
            .padding(.vertical, CompanionSpacing.small)
            .frame(maxWidth: CompanionLayout.rosterWidth)
            .frame(maxWidth: .infinity)
        }
    }

    private func link<Destination: View>(_ title: Text, _ icon: String, _ id: String,
                                         status: Text? = nil, last: Bool = false,
                                         @ViewBuilder _ destination: @escaping () -> Destination) -> some View {
        NavigationLink(destination: destination) {
            ConnectionRouteRow(title: title, icon: icon, status: status, last: last)
        }
        .accessibilityIdentifier("hub-" + id)
    }
}

private struct ConnectionPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.background(configuration.isPressed ? Color(uiColor: .tertiarySystemFill) : .clear)
    }
}

private struct ConnectionGroup<Rows: View>: View {
    let title: Text
    @ViewBuilder let rows: Rows
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        VStack(alignment: .leading, spacing: CompanionSpacing.small) {
            title.font(CompanionType.detail.weight(.semibold))
                .foregroundStyle(.secondary)
                .accessibilityAddTraits(.isHeader)
            VStack(spacing: 0) { rows }
                .background(Color(uiColor: .systemBackground))
                .clipShape(RoundedRectangle(cornerRadius: CompanionSpacing.row, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: CompanionSpacing.row, style: .continuous)
                        .strokeBorder(Color(uiColor: .separator), lineWidth: 1 / displayScale)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
        }
    }
}

private struct ConnectionRouteRow: View {
    let title: Text
    let icon: String
    var status: Text? = nil
    var last = false
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        HStack(spacing: CompanionSpacing.row) {
            Image(systemName: icon).font(.body.weight(.regular))
                .frame(width: CompanionSpacing.section).foregroundStyle(.secondary).accessibilityHidden(true)
            if let status {
                if textSize.isAccessibilitySize {
                    stacked(title, status)
                } else {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: CompanionSpacing.small) {
                            title.fixedSize()
                            Spacer(minLength: CompanionSpacing.small)
                            statusView(status).fixedSize()
                        }
                        stacked(title, status)
                    }
                }
            } else {
                title.frame(maxWidth: .infinity, alignment: .leading)
            }
            Image(systemName: "chevron.forward").font(.footnote.weight(.semibold))
                .foregroundStyle(.tertiary).accessibilityHidden(true)
        }
        .foregroundStyle(.primary)
        .font(CompanionType.content.weight(.medium))
        .multilineTextAlignment(.leading)
        .padding(.horizontal, CompanionSpacing.row)
        .padding(.vertical, CompanionSpacing.tight)
        .frame(maxWidth: .infinity, minHeight: CompanionSpacing.tapTarget, alignment: .leading)
        .contentShape(Rectangle())
        .overlay(alignment: .bottom) {
            if !last { Divider().padding(.leading, CompanionSpacing.row * 2 + CompanionSpacing.section).accessibilityHidden(true) }
        }
    }

    private func stacked(_ title: Text, _ status: Text) -> some View {
        VStack(alignment: .leading, spacing: CompanionSpacing.tight) {
            title
            statusView(status)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func statusView(_ value: Text) -> some View {
        value.font(CompanionType.detail).foregroundStyle(.secondary).monospacedDigit()
    }
}

/// A phone account can choose a trusted computer, but must never hit its admin connector API.
private struct HubAppsDestination: View {
    @EnvironmentObject private var session: Session
    let connectionID: String

    var body: some View {
        if session.connection?.id == connectionID, !session.isMobileAccount, session.canAdminister {
            ConnectedAppsView().id(connectionID)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: CompanionSpacing.section) {
                    VStack(alignment: .leading, spacing: CompanionSpacing.small) {
                        Label("Computer only", systemImage: "laptopcomputer")
                            .font(CompanionType.title)
                        Text("You choose which trusted computer this device connects to.")
                            .font(CompanionType.content).foregroundStyle(.secondary)
                    }
                    ConnectionGroup(title: Text("Workspace")) {
                        NavigationLink { ConnectedComputersView() } label: {
                            ConnectionRouteRow(title: Text("Computers"), icon: "laptopcomputer", last: true)
                        }
                        .accessibilityIdentifier("hub-apps-choose-computer")
                    }
                }
                .buttonStyle(ConnectionPressStyle())
                .frame(maxWidth: CompanionLayout.rosterWidth, alignment: .leading).frame(maxWidth: .infinity)
                .padding(.horizontal, CompanionLayout.listInset).padding(.vertical, CompanionSpacing.row)
            }
            .navigationTitle("Connected Apps")
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}
