import CompanionCore
import SwiftUI

struct AppsDashboardView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    @State private var refreshID = UUID()
    @State private var loadedKey: LoadKey?
    @State private var saved: DashboardSavedApps?
    @State private var published: DashboardPublishedSites?

    let connectionID: String?

    private struct LoadKey: Equatable {
        let revision: UUID
        let streamEpoch: UInt64
        let refresh: UUID
        let active: Bool
    }

    private var authorized: Bool {
        session.canReadAppsDashboard && session.connection?.id == connectionID && session.hasActivePairedReadSession
    }

    private var key: LoadKey {
        LoadKey(revision: session.clientRevision, streamEpoch: session.pairedReadStreamEpoch, refresh: refreshID, active: authorized && scenePhase == .active)
    }

    var body: some View {
        let renderedKey = key
        List {
            if !authorized {
                Text("Apps could not be loaded", tableName: "AppsDashboard")
                    .foregroundStyle(.secondary)
            } else if loadedKey != key || !key.active {
                ProgressView().frame(maxWidth: .infinity)
            } else {
                savedSection
                publishedSection
            }
        }
        .navigationTitle(Text("Apps and sites", tableName: "AppsDashboard"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: renderedKey) { await load(renderedKey) }
        .refreshable { refreshID = UUID() }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { refreshID = UUID() } label: {
                    Label { Text("Refresh", tableName: "AppsDashboard") } icon: { Image(systemName: "arrow.clockwise") }
                }
                .disabled(!authorized)
            }
        }
    }

    @ViewBuilder
    private var savedSection: some View {
        Section {
            if let saved {
                let apps = unique(saved.apps)
                if apps.isEmpty {
                    Text("No saved apps yet", tableName: "AppsDashboard").foregroundStyle(.secondary)
                }
                ForEach(apps) { app in
                    VStack(alignment: .leading, spacing: 5) {
                        if app.name.isEmpty {
                            Text("Saved app", tableName: "AppsDashboard").font(.headline)
                        } else { Text(verbatim: app.name).font(.headline) }
                        if let bot = app.bot?.name, !bot.isEmpty { Text(verbatim: bot).font(.caption).foregroundStyle(.secondary) }
                        if let description = app.manifest.description, !description.isEmpty {
                            Text(verbatim: description).font(.subheadline)
                        }
                    }
                }
            } else {
                Text("Apps could not be loaded", tableName: "AppsDashboard").foregroundStyle(.secondary)
            }
        } header: {
            Text("Saved apps", tableName: "AppsDashboard")
        } footer: {
            Text("Use saved apps on your computer", tableName: "AppsDashboard")
        }
    }

    @ViewBuilder
    private var publishedSection: some View {
        Section {
            if let published {
                let sites = unique(published.apps)
                if sites.isEmpty {
                    Text("Nothing published yet", tableName: "AppsDashboard").foregroundStyle(.secondary)
                }
                ForEach(sites) { site in
                    VStack(alignment: .leading, spacing: 6) {
                        if site.title.isEmpty {
                            Text("Published site", tableName: "AppsDashboard").font(.headline)
                        } else { Text(verbatim: site.title).font(.headline) }
                        if !site.bot.name.isEmpty { Text(verbatim: site.bot.name).font(.caption).foregroundStyle(.secondary) }
                        if let url = site.safeOpenURL {
                            let renderedKey = key
                            Button {
                                guard authorized, key.active, key == renderedKey, loadedKey == renderedKey,
                                      self.published?.apps.contains(where: { $0.id == site.id && $0.safeOpenURL == url }) == true else { return }
                                openURL(url)
                            } label: {
                                Label { Text("Open website", tableName: "AppsDashboard") } icon: { Image(systemName: "arrow.up.right.square") }
                            }
                            .buttonStyle(.borderless)
                        } else {
                            Group {
                                if site.status == "taken_down" {
                                    Text("Taken down", tableName: "AppsDashboard")
                                } else if site.status == "not_live" {
                                    Text("Not online yet", tableName: "AppsDashboard")
                                } else {
                                    Text("Open on your computer", tableName: "AppsDashboard")
                                }
                            }
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        }
                    }
                }
            } else {
                Text("Apps could not be loaded", tableName: "AppsDashboard").foregroundStyle(.secondary)
            }
        } header: {
            Text("Published", tableName: "AppsDashboard")
        }
    }

    private func unique<T: Identifiable>(_ rows: [T]) -> [T] {
        var seen = Set<T.ID>()
        return rows.filter { seen.insert($0.id).inserted }
    }

    @MainActor
    private func load(_ requested: LoadKey) async {
        guard !Task.isCancelled, key == requested else { return }
        saved = nil
        published = nil
        loadedKey = nil
        guard requested.active, let connectionID else { return }
        async let local = session.dashboardSavedApps(connectionID: connectionID, revision: requested.revision, streamEpoch: requested.streamEpoch)
        async let sites = session.dashboardPublishedSites(connectionID: connectionID, revision: requested.revision, streamEpoch: requested.streamEpoch)
        let results = await (local, sites)
        guard !Task.isCancelled, key == requested else { return }
        saved = results.0
        published = results.1
        loadedKey = requested
    }
}
