import CompanionCore
import SwiftUI

struct MobileProvidersView: View {
    let connectionID: String
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if scenePhase == .active, session.isMobileAccount, session.connection?.id == connectionID,
               session.status != .unauthorized {
                CatalogView(connectionID: connectionID, revision: session.clientRevision)
                    .id(session.clientRevision)
            } else {
                Text("Account configuration unavailable")
            }
        }
        .navigationTitle("AI for new chats")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct CatalogView: View {
    let connectionID: String
    let revision: UUID
    @EnvironmentObject private var session: Session
    @State private var catalog: MobileProviderCatalog?
    @State private var failed = false
    @State private var attempt = UUID()

    var body: some View {
        List {
            if let catalog {
                Section {
                    LabeledContent("Chat provider") { Text(verbatim: "OpenRouter") }
                    LabeledContent("Runs through") { Text("StartupBot gateway") }
                    LabeledContent("Account wallet") {
                        switch catalog.wallet {
                        case .configured: Text("Configured")
                        case .paused: Text("Paused")
                        case .unconfigured: Text("Not configured")
                        }
                    }
                    if let personal = catalog.personal {
                        LabeledContent("Personal OpenRouter for this session") {
                            switch personal {
                            case .connected: Text("Account connected")
                            case .connectionRequired: Text("Connection needed")
                            }
                        }
                    }
                } footer: {
                    Text("This list does not show who pays for a message. A bot may have its own default model. Permissions and budget are checked when you send.")
                }
                Section {
                    ForEach(catalog.models, id: \.model) { model in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(verbatim: model.model).font(.headline)
                            if model.model == catalog.defaultModel { Text("Gateway default") }
                            LabeledContent("Maximum output tokens", value: model.maxOutput.formatted())
                            LabeledContent("Input price limit", value: model.maxPromptUsdPerMillion.description)
                            LabeledContent("Output price limit", value: model.maxOutputUsdPerMillion.description)
                        }
                    }
                } header: {
                    Text("Price limits in USD per million tokens")
                }
            } else if failed {
                Text("Account configuration unavailable")
            } else {
                ProgressView()
            }
            if catalog != nil || failed {
                Button("Refresh configuration") {
                    catalog = nil
                    failed = false
                    attempt = UUID()
                }
            }
        }
        .task(id: attempt) {
            do {
                let result = try await session.mobileProviderCatalog(connectionID: connectionID, revision: revision)
                guard !Task.isCancelled, revision == session.clientRevision else { return }
                catalog = result
            } catch {
                guard !Task.isCancelled, revision == session.clientRevision else { return }
                catalog = nil
                failed = true
            }
        }
    }
}
