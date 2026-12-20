// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import CompanionCore
import UserNotifications

@main
struct CompanionApp: App {
    @State private var askAnalytics = UserDefaults.standard.object(forKey: ProductAnalytics.preference) == nil

    private func chooseAnalytics(_ enabled: Bool) {
        UserDefaults.standard.set(enabled, forKey: ProductAnalytics.preference)
        ProductAnalytics.configure(enabled)
    }

    @StateObject private var session = Session()
    @Environment(\.scenePhase) private var scenePhase
    @State private var liveActivities = LiveActivityCoordinator()
    @AppStorage("reading.size") private var readingSize = ReadingSize.system
    @Environment(\.dynamicTypeSize) private var deviceTextSize
    @State private var inboxRecovery = InboxTransferRecovery()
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
            RootView()
                .dynamicTypeSize(readingSize.adjusted(deviceTextSize))
                .alert("Share usage data with Google Analytics", isPresented: $askAnalytics) {
                    Button("OK") { chooseAnalytics(true) }
                    Button("Cancel", role: .cancel) { chooseAnalytics(false) }
                } message: {
                    Text("Google receives feature usage, a random installation ID and a coded account ID when signed in. No messages, files or keys.")
                }
                .environmentObject(session)
                .environment(\.locale, AppLanguage.resolved(language).locale ?? .autoupdatingCurrent)
                .environment(\.layoutDirection, AppLanguage.resolved(language).layoutDirection(preferredLanguage: Bundle.main.preferredLocalizations.first))
                .id(language)
                .onAppear {
                    #if DEBUG && targetEnvironment(simulator)
                    StartupBotInternalProbe.runIfRequested()
                    #endif
                    OpenMausSharedInbox.removeDirectories(olderThan: 60 * 60)
                    LocalChatDrafts.sweep()
                    session.connect()
                    liveActivities.attach(to: session)
                    inboxRecovery.start()
                }
                .onOpenURL { session.receivePairingURL($0) }
                .onChange(of: session.connection?.id, initial: true) { _, id in
                    ProductAnalytics.updateAccount(session.isMobileAccount ? id : nil)
                    ProductAnalytics.configure(UserDefaults.standard.bool(forKey: ProductAnalytics.preference))
                }
                .onChange(of: scenePhase) { _, phase in
                    switch phase {
                    case .active:
                        OpenMausSharedInbox.removeDirectories(olderThan: 60 * 60)
                        LocalChatDrafts.sweep()
                        session.connect()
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
    @EnvironmentObject private var session: Session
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
                UnpairedHomeView(onConnect: startPairing)
            case .notificationPrompt:
                NotificationOnboardingView {
                    hasSeenNotificationPrompt = true
                    notificationOnboardingPending = false
                    session.endPairing()
                }
                .onAppear { hasSeenWelcome = true }
            case .chats:
                ChatListView()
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
                        Button(other.name) { session.switchComputer(to: other.id) }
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
        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
        .onChange(of: session.pairingInvite) { _, invite in
            guard invite != nil else { return }
            hasSeenWelcome = true
            session.beginPairing()
        }
        .onAppear { reconcileNotificationOnboarding() }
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
                Button(computer.name) { Task { await session.confirmNotificationComputer(target) } }
            }
            Button("Cancel", role: .cancel) { }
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
