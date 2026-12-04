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
    @State private var catalog: MobileProviderDirectory?
    @State private var failed = false
    @State private var attempt = UUID()

    var body: some View {
        List {
            if let catalog {
                switch catalog {
                case .legacy(let legacy):
                    Text("This gateway provides the older catalog.")
                    legacySections(legacy)
                case .registry(let registry):
                    Text("For reference only. This list does not select a model, connect an account or tell you who will pay for a message.")
                    if registry.engines.isEmpty { Text("No engines listed") }
                    ForEach(registry.engines, id: \.instanceId) { engine in
                        Section {
                            LabeledContent("Engine instance") { Text(verbatim: engine.instanceId) }
                            LabeledContent("Driver") { Text(verbatim: engine.driverKind) }
                            LabeledContent("Runs through") { Text("StartupBot gateway") }
                            ForEach(engine.routes, id: \.routeId) { route in
                                DisclosureGroup {
                                    LabeledContent("Chat provider") { Text(verbatim: route.provider) }
                                    if route.payer == "accountWallet" {
                                        Text("Account wallet · Account session")
                                    } else {
                                        Text("Personal payment · OpenRouter OAuth for this session")
                                    }
                                    Text("Text chat")
                                    if route.selection == "reviewRequired" {
                                        Text("Review required before use")
                                    } else {
                                        Text("Unavailable for selection")
                                    }
                                    Text("Price limits in USD per million tokens").font(.caption)
                                    modelRows(route.models, defaultModel: route.defaultModel, routeScoped: true)
                                } label: { routeSummary(route) }
                            }
                        } header: { Text(verbatim: engine.displayName).textCase(nil) }
                    }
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

    private func routeSummary(_ route: MobileProviderRegistry.Route) -> some View {
        VStack(alignment: .leading) {
            Text(verbatim: route.routeId).font(.headline)
            switch route.state {
            case "configured": Text("Configured")
            case "paused": Text("Paused")
            case "connected": Text("Account connected")
            case "connectionRequired": Text("Connection needed")
            default: Text("Not configured")
            }
        }
    }

    @ViewBuilder private func legacySections(_ catalog: MobileProviderCatalog) -> some View {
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
            modelRows(catalog.models, defaultModel: catalog.defaultModel)
        } header: {
            Text("Price limits in USD per million tokens")
        }
    }

    private func modelRows(_ models: [MobileProviderCatalog.Model], defaultModel: String, routeScoped: Bool = false) -> some View {
        ForEach(models, id: \.model) { model in
            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: model.model).font(.headline)
                if model.model == defaultModel {
                    if routeScoped { Text("Default for this option") } else { Text("Gateway default") }
                }
                LabeledContent("Maximum output tokens", value: model.maxOutput.formatted())
                LabeledContent("Input price limit", value: model.maxPromptUsdPerMillion.description)
                LabeledContent("Output price limit", value: model.maxOutputUsdPerMillion.description)
            }
        }
    }
}
