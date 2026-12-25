import SwiftUI
import CompanionCore

struct ConnectionHub: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.locale) private var locale

    let showUpdates: () -> Void

    private var columns: [GridItem] {
        [GridItem(textSize.isAccessibilitySize ? .flexible() : .adaptive(minimum: 142), spacing: CompanionSpacing.row)]
    }

    var body: some View {
        ScrollView {
            LazyVGrid(columns: columns, alignment: .leading, spacing: CompanionSpacing.row) {
                if session.isMobileAccount {
                    DirectChatButton {
                        tile(Text("Chat with your API key", tableName: "DirectChat"), icon: "key", color: .blue)
                    }
                }

                if let id = session.connection?.id, session.isMobileAccount || session.canAdminister {
                    link(Text("Connected Apps"), "link", .green, "apps",
                         detail: session.isMobileAccount ? Text("Computer only") : nil) {
                        HubAppsDestination(connectionID: id)
                    }
                }
                link(Text("Computers"), "laptopcomputer", .teal, "computers") {
                    ConnectedComputersView()
                }

                if let id = session.connection?.id {
                    if session.isMobileAccount {
                        link(Text("Scheduled AI"), "calendar.badge.clock", .orange, "schedules") {
                            ManagedAiSchedulesView(connectionID: id)
                        }
                        link(Text("Today and reminders"), "checklist", .purple, "today") {
                            NativeTodayView(connectionID: id)
                        }
                        link(Text("On-device AI Twin", tableName: "PhoneTwin"), "iphone", .indigo, "local-twin") {
                            PhoneTwinChatView()
                        }
                        link(Text("Balance and usage", tableName: "StartupBotMobile"), "chart.bar", .blue, "usage") {
                            AccountUsageView(connectionID: id)
                        }
                        link(Text(verbatim: "OpenRouter"), "point.3.connected.trianglepath.dotted", .blue, "openrouter") {
                            PersonalRouterView(connectionID: id)
                        }
                        if session.status != .unauthorized {
                            link(Text(verbatim: UpdatesTitle.localized(locale)), "newspaper", .orange, "news") {
                                PersonalUpdatesView(connectionID: id)
                            }
                        }
                    } else {
                        link(Text("Threads & Routines"), "calendar.badge.clock", .orange, "routines") {
                            TasksRoutinesView(connectionID: id)
                        }
                        link(Text("AI Twin"), "sparkles", .indigo, "workspace-twin") {
                            AiTwinView()
                        }
                    }
                }
                if !session.state.updates.isEmpty {
                    Button(action: showUpdates) {
                        tile(Text("Updates"), icon: "tray.full", color: .blue,
                             detail: Text("\(session.state.updates.count) active"))
                    }
                    .accessibilityIdentifier("updates-button")
                }
                link(Text("Settings"), "gearshape", .secondary, "settings") {
                    SettingsView()
                }
            }
            .buttonStyle(.plain)
            .padding(.horizontal, CompanionLayout.listInset)
            .padding(.vertical, CompanionSpacing.row)
            .frame(maxWidth: CompanionLayout.rosterWidth)
            .frame(maxWidth: .infinity)
        }
    }

    private func link<Destination: View>(_ title: Text, _ icon: String, _ color: Color, _ id: String,
                                         detail: Text? = nil, @ViewBuilder destination: @escaping () -> Destination) -> some View {
        NavigationLink(destination: destination) { tile(title, icon: icon, color: color, detail: detail) }
            .accessibilityIdentifier("hub-" + id)
    }

    private func tile(_ title: Text, icon: String, color: Color, detail: Text? = nil) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: icon).font(.title3).foregroundStyle(color).accessibilityHidden(true)
            title.font(.subheadline.weight(.semibold))
            if let detail { detail.font(.caption).foregroundStyle(.secondary) }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .padding(12)
        .frame(maxWidth: .infinity, minHeight: 78, alignment: .topLeading)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 15, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
    }
}

private struct HubAppsDestination: View {
    @EnvironmentObject private var session: Session
    let connectionID: String

    var body: some View {
        if session.connection?.id == connectionID, !session.isMobileAccount, session.canAdminister {
            ConnectedAppsView().id(connectionID)
        } else {
            ContentUnavailableView {
                Label("Connected Apps", systemImage: "link")
            } description: {
                Text("Computer only")
            } actions: {
                NavigationLink("Computers") { ConnectedComputersView() }
                    .accessibilityIdentifier("hub-apps-choose-computer")
            }
            .navigationTitle("Connected Apps")
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}
