// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import CompanionCore
import UserNotifications

@main
struct CompanionApp: App {
    @UIApplicationDelegateAdaptor(InboxDelivery.self) private var pushDelegate
    @ObservedObject private var inboxDelivery = InboxDelivery.shared
    @StateObject private var session = Session()
    @Environment(\.scenePhase) private var scenePhase
    @State private var region = Locale.current.region?.identifier
    @State private var liveActivities = LiveActivityCoordinator()
    @AppStorage("reading.size") private var readingSize = ReadingSize.system
    @State private var inboxRecovery = InboxTransferRecovery()
    @AppStorage(PrefKey.appearance) private var appearance = CompanionAppearance.system.rawValue
    @AppStorage(PrefKey.language) private var language = AppLanguage.system.rawValue

    #if DEBUG
    init() {
        if ProcessInfo.processInfo.arguments.contains("--startupbot-test-fresh-welcome") {
            UserDefaults.standard.removeObject(forKey: CompanionOnboardingPreferences.welcomeSeenKey)
        }
    }
    #endif

    var body: some Scene {
        WindowGroup {
            let selected = AppLanguage.resolved(language)
            let locale = selected.displayLocale(region: region)
            RootView()
                // Read the window's text size before applying the app's reading preference.
                .transformEnvironment(\.dynamicTypeSize) { [readingSize] size in
                    size = readingSize.adjusted(size)
                }
                .environmentObject(session)
                .environment(\.locale, locale)
                .environment(\.layoutDirection, selected.layoutDirection(preferredLanguage: locale.identifier))
                .onReceive(NotificationCenter.default.publisher(for: NSLocale.currentLocaleDidChangeNotification)) { _ in
                    region = Locale.current.region?.identifier
                }
                .id(language)
                .preferredColorScheme(CompanionAppearance.resolved(appearance).colorScheme)
                .onAppear {
                    #if DEBUG && targetEnvironment(simulator)
                    StartupBotInternalProbe.runIfRequested()
                    #endif
                    OpenMausSharedInbox.removeDirectories(olderThan: 60 * 60)
                    LocalChatDrafts.sweep()
                    session.connectOnActivation()
                    liveActivities.attach(to: session)
                    inboxRecovery.start()
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    if let url = activity.webpageURL, let route = InboxDestination(link: url) { inboxDelivery.destination = route }
                }
                .sheet(item: $inboxDelivery.destination) { destination in
                    NavigationStack {
                        PersonalInboxView(origin: destination.url)
                            .id(destination.id)
                            .navigationTitle("Messages")
                            .navigationBarTitleDisplayMode(.inline)
                            .toolbar {
                                ToolbarItem(placement: .cancellationAction) {
                                    SheetCloseButton { inboxDelivery.destination = nil }
                                        .accessibilityIdentifier("inbox-link-close")
                                }
                            }
                    }
                }
                .onChange(of: AnalyticsIdentity(connectionID: session.connection?.id, mobile: session.isMobileAccount),
                          initial: true) { _, identity in
                    ProductAnalytics.updateAccount(identity)
                    ProductAnalytics.configure(UserDefaults.standard.bool(forKey: ProductAnalytics.preference))
                }
                .onChange(of: scenePhase) { _, phase in
                    switch phase {
                    case .active:
                        region = Locale.current.region?.identifier
                        inboxDelivery.refresh()
                        OpenMausSharedInbox.removeDirectories(olderThan: 60 * 60)
                        LocalChatDrafts.sweep()
                        session.connectOnActivation()
                        inboxRecovery.start()
                        Task { await session.refreshNotificationAuthorization() }
                    case .background: session.linger()
                    case .inactive: break
                    @unknown default: break
                    }
                }
        }
        .defaultSize(CompanionLayout.defaultWindowSize)
    }
}

struct RootView: View {
    @StateObject private var providerHome = ProviderHome()
    @EnvironmentObject private var session: Session
    private struct DraftOwner: Equatable {
        let connection: String
        let revision: UUID
        let history: UUID
    }
    private struct HomeInput {
        var owner: DraftOwner?
        var text = ""
        var context: HomeChatLaunch.Context?
    }
    @State private var input = HomeInput()
    private var hasUnsavedHomeChanges: Bool {
        session.hasUnsavedHomeChanges(text: draft.wrappedValue.text, provider: providerHome)
    }
    private var owner: DraftOwner? {
        guard session.status != .unauthorized, session.status != .unpaired,
              let id = session.connection?.id else { return nil }
        return DraftOwner(connection: id, revision: session.clientRevision, history: session.accountWorkspaceHistoryRevision)
    }
    private var draft: Binding<HomeInput> {
        let expected = owner
        return Binding(get: {
            guard let expected, owner == expected, input.owner == expected else { return HomeInput() }
            return input
        }, set: { value in
            guard let expected, owner == expected else { return }
            input = HomeInput(owner: expected, text: value.text, context: value.context)
        })
    }
    @AppStorage(CompanionOnboardingPreferences.welcomeSeenKey) private var hasSeenWelcome = false
    @AppStorage("companion.onboarding.notificationsSeen") private var hasSeenNotificationPrompt = false
    @AppStorage(CompanionOnboardingPreferences.pendingNotificationOnboardingKey)
    private var notificationOnboardingPending = false
    var body: some View {
        Group {
            switch route {
            case .welcome:
                CompanionWelcomeView(
                    onConnect: startPairing,
                    onSkip: {
                        hasSeenWelcome = true
                        session.endPairing()
                    }
                )
            case .pairing:
                PairingView {
                    hasSeenWelcome = true
                    session.endPairing()
                }
                .onAppear {
                    hasSeenWelcome = true
                    session.beginPairing()
                }
            case .unpairedHome:
                if let active = providerHome.active, active.scope == session.providerHomeScope {
                    NavigationStack {
                        ProviderHomeContent(source: active)
                            .navigationTitle(Text("Home", tableName: "ThreadShortcuts"))
                            .navigationBarTitleDisplayMode(.inline)
                    }
                } else {
                    UnpairedHomeView(onConnect: startPairing)
                }
            case .notificationPrompt:
                NotificationOnboardingView {
                    hasSeenNotificationPrompt = true
                    notificationOnboardingPending = false
                    session.endPairing()
                }
                .onAppear { hasSeenWelcome = true }
            case .chats:
                ChatListView(homeDraft: draft.text, homeDraftContext: draft.context)
                    .modifier(ArticleAlertDelivery())
                    .id(session.connection?.id)
                    .onAppear {
                        hasSeenWelcome = true
                        session.endPairing()
                        reconcileNotificationOnboarding()
                    }
            case .revoked where session.isMobileAccount:
                VStack {
                    Text("Sign in again to continue chatting", tableName: "StartupBotMobile")
                    MobileChatButton()
                    ForEach(session.connections.filter { $0.id != session.connection?.id }) { other in
                        Button(AgentDirectory.workspaceName(other, among: session.connections)) {
                            session.switchComputer(to: other.id)
                        }
                    }
                    Button("Connect computer", action: { session.signOut(); startPairing() })
                }.padding()
            case .revoked:
                UnpairedView(
                    onPairAgain: {
                        session.signOut()
                        startPairing()
                    },
                    onChooseAnother: session.connections.first(where: {
                        $0.id != session.connection?.id
                    }).map { computer in
                        { session.switchComputer(to: computer.id) }
                    }
                )
            }
        }
        .modifier(FriendInvitePresenter())
        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
        .onChange(of: session.pairingInvite) { _, invite in
            guard invite != nil else { return }
            hasSeenWelcome = true
            session.beginPairing()
        }
        .onOpenURL { url in
            if let destination = InboxDestination(link: url) { InboxDelivery.shared.destination = destination }
            else { session.receivePairingURL(url, home: providerHome) }
        }
        .modifier(PairingLinkConfirmation(editorID: nil))
        .environmentObject(providerHome)
        .onChange(of: owner) { _, active in
            if input.owner != active { input = HomeInput() }
        }
        .onAppear {
            providerHome.update(session.providerHomeScope, restore: hasSeenWelcome)
            reconcileNotificationOnboarding()
        }
        .onChange(of: providerHome.opening) { _, _ in
            if providerHome.active != nil, session.connection == nil { hasSeenWelcome = true }
        }
        .onChange(of: session.providerHomeScope) { _, scope in providerHome.update(scope) }
        .onChange(of: session.notificationAuthorizationResolved) { _, _ in
            reconcileNotificationOnboarding()
        }
        .onChange(of: session.notificationAuthorization) { _, _ in
            reconcileNotificationOnboarding()
        }
        .onChange(of: notificationOnboardingPending) { _, isPending in
            if isPending { reconcileNotificationOnboarding() }
        }
        .alert("Open on another computer?", isPresented: Binding(
            get: { session.notificationComputer != nil },
            set: { if !$0 { session.notificationComputer = nil } }
        ), presenting: session.notificationComputer) { target in
            if let id = target.connectionID, let computer = session.connections.first(where: { $0.id == id }) {
                Button(AgentDirectory.workspaceName(computer, among: session.connections),
                       role: hasUnsavedHomeChanges ? .destructive : nil) {
                    Task { await session.confirmNotificationComputer(target) }
                }
            }
            Button("Cancel", role: .cancel) { }
        } message: { _ in
            if hasUnsavedHomeChanges { Text("Discard unsaved changes?", tableName: "StartupBotMobile") }
        }
        .alert(
            "Something went wrong",
            isPresented: Binding(
                get: { session.actionError != nil },
                set: { if !$0 { session.actionError = nil } }
            ),
            presenting: session.actionError
        ) { _ in
            Button("OK", role: .cancel) { session.actionError = nil }
        } message: { message in
            Text(message)
        }
    }

    private var route: CompanionOnboardingRoute {
        let pairingState: CompanionPairingState
        if session.status == .unauthorized {
            pairingState = .revoked
        } else if session.connection != nil {
            pairingState = .paired
        } else {
            pairingState = .unpaired
        }
        return CompanionOnboardingRouter.route(for: .init(
            pairingState: pairingState,
            hasSeenWelcome: hasSeenWelcome,
            pairingRequested: session.pairingRequested,
            hasPendingPairingInvite: session.pairingInvite != nil,
            notificationOnboardingPending: notificationOnboardingPending,
            hasSeenNotificationPrompt: hasSeenNotificationPrompt,
            notificationAuthorization: notificationAuthorizationState
        ))
    }

    private var notificationAuthorizationState: CompanionNotificationAuthorizationState {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-store-preview") { return .determined }
        #endif
        guard session.notificationAuthorizationResolved else { return .unresolved }
        return session.notificationAuthorization == .notDetermined ? .notDetermined : .determined
    }

    private func reconcileNotificationOnboarding() {
        notificationOnboardingPending = CompanionNotificationOnboardingPolicy.shouldKeepPending(
            isPending: notificationOnboardingPending,
            hasCompletedStep: hasSeenNotificationPrompt,
            authorization: notificationAuthorizationState
        )
    }

    private func startPairing() {
        hasSeenWelcome = true
        session.beginPairing()
    }
}

/// The token stopped working. Almost always because someone revoked this
/// phone on the computer — which is exactly what that button is for, so the
/// honest thing is to say so and offer to pair again.
struct UnpairedView: View {
    let onPairAgain: () -> Void
    let onChooseAnother: (() -> Void)?

    var body: some View {
        NavigationStack {
            ContentUnavailableView {
                Label("This device was unpaired", systemImage: "lock.slash")
            } description: {
                Text("The connection was removed on your computer. Pair again to keep using your chats here.")
            } actions: {
                Button("Pair again", action: onPairAgain)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                MobileChatButton(offerSavedAccounts: true)
                if let onChooseAnother {
                    Button("Use another computer", action: onChooseAnother)
                        .buttonStyle(.bordered)
                        .controlSize(.large)
                }
            }
        }
    }
}
