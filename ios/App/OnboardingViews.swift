// Modified for StartupBot; original copyright and license retained.
import SwiftUI

private struct OnboardingActions<Content: View>: View {
    var compact = false
    @State private var contentHeight: CGFloat?
    @ViewBuilder let content: () -> Content

    var body: some View {
        let measuredHeight = contentHeight
        ScrollView {
            VStack(spacing: compact ? 8 : 10, content: content)
                .multilineTextAlignment(.center)
                .lineLimit(nil)
                .padding(.horizontal, 24)
                .padding(.vertical, compact ? 6 : 12)
                .frame(maxWidth: 560)
                .frame(maxWidth: .infinity)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .containerRelativeFrame(.vertical) { height, _ in
            min(measuredHeight ?? height, height * 0.55)
        }
        .background(.ultraThinMaterial)
    }
}

private struct PhoneStartActions: View {
    let onConnect: () -> Void
    var body: some View {
        Button(action: onConnect) {
            Text("Connect computer").bold()
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity)
        }.controlSize(.large).buttonStyle(.borderedProminent)
        InboxAction()
    }
}

private struct InboxAction: View {
    @State private var showingInbox = false
    var body: some View {
        if let origin = PersonalInboxView.origin {
            Button { showingInbox = true } label: {
                ViewThatFits(in: .horizontal) {
                    Label("Messages", image: "MessagesCrest")
                        .fixedSize()
                    Text("Messages")
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity)
            }
            .controlSize(.large)
            .buttonStyle(.bordered)
            .accessibilityIdentifier("open-personal-inbox")
            .sheet(isPresented: $showingInbox) {
                NavigationStack {
                    PersonalInboxView(origin: origin).background { ChatPaperView() }
                        .navigationTitle("Messages")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("Done") { showingInbox = false }
                            }
                        }
                }
            }
        }
    }
}

private struct WelcomeAnalyticsChoice: View {
    @AppStorage(ProductAnalytics.preference) private var enabled = false

    var body: some View {
        if ProductAnalytics.isAvailable {
            VStack(alignment: .leading, spacing: CompanionSpacing.tight) {
                Toggle("Help improve StartupBot", isOn: Binding(
                    get: { enabled },
                    set: {
                        enabled = $0
                        ProductAnalytics.configure($0)
                    }
                ))
                .frame(minHeight: CompanionSpacing.tapTarget)
                .accessibilityIdentifier("welcome-analytics")
                Text("Google Analytics receives feature usage, a random installation ID and a coded account ID when signed in. No messages, files or keys.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

struct CompanionWelcomeView: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @AppStorage(PrefKey.language) private var language = AppLanguage.system.rawValue
    let onConnect: () -> Void
    let onSkip: () -> Void

    private var languageMenu: some View { languageMenu(iconOnly: false) }

    private func languageMenu(iconOnly: Bool) -> some View {
        Menu {
            Picker("Language", selection: $language) {
                ForEach(AppLanguage.allCases) { option in
                    Text(option.label).tag(option.rawValue)
                }
            }
        } label: {
            let name = AppLanguage.resolved(language).label
            if iconOnly {
                Image(systemName: "globe")
                    .font(CompanionType.title)
                    .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                    .contentShape(Rectangle())
                    .accessibilityLabel("Language")
                    .accessibilityValue(Text(name))
            } else {
                ViewThatFits(in: .horizontal) {
                    Label(name, systemImage: "globe").fixedSize()
                    Text(name).fixedSize(horizontal: false, vertical: true)
                }
                .font(CompanionType.content)
                .frame(minHeight: 44)
            }
        }
        .accessibilityIdentifier("welcome-language")
    }

    private func welcomeAvatar(size: CGFloat) -> some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.27, style: .continuous)
                .fill(MausPalette.color("blue").opacity(0.12))
                .frame(width: size, height: size)
            MausAvatar(color: "blue", size: size * 0.77, state: .happy, animated: false)
                .accessibilityHidden(true)
        }
    }

    var body: some View {
        if let connection = MobileChatButton.connection {
            MobileEmailLogin(connection: connection, onConnect: onConnect, onClose: onSkip, header: {
                languageMenu(iconOnly: true)
                    .buttonStyle(.plain)
                    .foregroundStyle(.primary)
            }, footer: {
                WelcomeAnalyticsChoice().padding(.horizontal, CompanionSpacing.row)
            })
            .background(Color(uiColor: .systemGroupedBackground))
        } else {
            pairingWelcome
        }
    }

    private var pairingWelcome: some View {
        GeometryReader { viewport in
            // Reserve space for wrapped introductions above the fixed actions on short screens.
            welcome(avatarSize: min(120, max(56, viewport.size.height * 0.14)))
        }
    }

    private func welcome(avatarSize: CGFloat) -> some View {
        let compactHeader = typeSize >= .xxLarge
        return ScrollView {
            VStack(spacing: compactHeader ? 10 : 20) {
                if typeSize.isAccessibilitySize {
                    languageMenu
                    Text(verbatim: "StartupBot")
                        .font(CompanionType.title)
                        .multilineTextAlignment(.center)
                } else if compactHeader {
                    HStack(spacing: 12) {
                        Text(verbatim: "StartupBot")
                            .font(CompanionType.title)
                            .multilineTextAlignment(.center)
                        Spacer(minLength: 0)
                        languageMenu
                    }
                    .frame(maxWidth: 420)
                } else {
                    languageMenu
                    welcomeAvatar(size: avatarSize)
                }

                VStack(spacing: compactHeader ? 8 : 12) {
                    if !compactHeader {
                        Text(verbatim: "StartupBot")
                            .font(CompanionType.title)
                            .multilineTextAlignment(.center)
                    }
                    Text("Build Your AI Team")
                        .font(CompanionType.title)
                        .multilineTextAlignment(.center)
                    Text("Open chats, approve actions, and send new work from this device.")
                        .font(CompanionType.content)
                        .foregroundStyle(Color.primary.opacity(0.78))
                        .multilineTextAlignment(.center)
                }

                VStack(spacing: 18) {
                    WelcomeBenefit(
                        icon: "bubble.left.and.bubble.right.fill",
                        title: "Your chats, in your pocket",
                        detail: "Pick up the same conversations from your computer."
                    )
                    WelcomeBenefit(
                        icon: "checkmark.circle.fill",
                        title: "Respond when a bot needs you",
                        detail: "Review approvals without going back to your desk."
                    )
                    WelcomeBenefit(
                        icon: "lock.shield.fill",
                        title: "Private by design",
                        detail: "You choose which trusted computer this device connects to."
                    )
                }
                .padding(.top, 4)

                WelcomeAnalyticsChoice()
                Spacer(minLength: 10)
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity)
        }
        .background {
            LinearGradient(
                colors: [MausPalette.color("blue").opacity(0.10), Color.clear],
                startPoint: .top,
                endPoint: .center
            )
            .ignoresSafeArea()
        }
        .safeAreaInset(edge: .bottom) {
            OnboardingActions(compact: compactHeader && !typeSize.isAccessibilitySize) {
                PhoneStartActions(onConnect: onConnect)
                Button(action: onSkip) {
                    Text("Not now")
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .foregroundStyle(Color.primary.opacity(0.78))
                .accessibilityIdentifier("welcome-skip")
            }
            .accessibilityIdentifier("welcome-actions")
        }
    }
}

private struct WelcomeBenefit: View {
    let icon: String
    let title: LocalizedStringKey
    let detail: LocalizedStringKey

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: icon)
                .font(CompanionType.content)
                .foregroundStyle(MausPalette.color("blue"))
                .frame(minWidth: 30, minHeight: 30)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(CompanionType.title)
                Text(detail)
                    .font(CompanionType.content)
                    .foregroundStyle(Color.primary.opacity(0.78))
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
    }
}

struct UnpairedHomeView: View {
    let onConnect: () -> Void

    var body: some View {
        NavigationStack {
            Group {
                if let connection = MobileChatButton.connection {
                    MobileEmailLogin(connection: connection, onConnect: onConnect, footer: {
                        DirectChatButton().buttonStyle(.bordered).controlSize(.large)
                    })
                } else {
                    ScrollView {
                        VStack(spacing: 24) {
                            Spacer(minLength: 72)
                            ZStack {
                                Circle()
                                    .fill(MausPalette.color("blue").opacity(0.12))
                                    .frame(width: 112, height: 112)
                                Image(systemName: "laptopcomputer.and.iphone")
                                    .font(.system(size: 42, weight: .medium))
                                    .foregroundStyle(MausPalette.color("blue"))
                            }
                            .accessibilityHidden(true)
                            VStack(spacing: 8) {
                                Text("Connect when you're ready")
                                    .font(CompanionType.title)
                                    .multilineTextAlignment(.center)
                                Text("Pair this device with StartupBot to see your chats and respond to your bots.")
                                    .foregroundStyle(Color.primary.opacity(0.78))
                                    .multilineTextAlignment(.center)
                                    .fixedSize(horizontal: false, vertical: true)
                            }

                            Text("On your computer, open StartupBot → Settings → Phone.")
                                .font(CompanionType.detail)
                                .foregroundStyle(Color.primary.opacity(0.78))
                                .multilineTextAlignment(.center)
                            Spacer(minLength: 30)
                        }
                        .padding(24)
                        .frame(maxWidth: 560)
                        .frame(maxWidth: .infinity)
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                if MobileChatButton.connection == nil {
                    OnboardingActions {
                        DirectChatButton().buttonStyle(.bordered).controlSize(.large)
                        PhoneStartActions(onConnect: onConnect)
                    }
                }
            }
            .navigationTitle(MobileChatButton.connection == nil ? "StartupBot" : "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink {
                        SettingsView(onConnect: onConnect)
                    } label: {
                        Image(systemName: "gearshape")
                    }
                    .accessibilityLabel("Settings")
                }
            }
        }
    }
}

struct NotificationOnboardingView: View {
    @EnvironmentObject private var session: Session
    @State private var enabling = false
    let onContinue: () -> Void

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                Spacer(minLength: 36)

                ZStack {
                    RoundedRectangle(cornerRadius: 30, style: .continuous)
                        .fill(MausPalette.color("green").opacity(0.12))
                        .frame(width: 132, height: 132)
                    Image(systemName: "bell.badge.fill")
                        .font(.system(size: 48, weight: .medium))
                        .foregroundStyle(MausPalette.color("green"))
                }
                .accessibilityHidden(true)

                VStack(spacing: 10) {
                    Text("Stay in the loop")
                        .font(CompanionType.title)
                        .multilineTextAlignment(.center)
                    Text("Get alerts while StartupBot is open or was recently in the background. Alerts stop after iOS fully suspends or closes the app.")
                        .font(CompanionType.content)
                        .foregroundStyle(Color.primary.opacity(0.78))
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, 18)

                VStack(alignment: .leading, spacing: 14) {
                    Label("Approvals that are waiting for you", systemImage: "checkmark.circle")
                    Label("Finished work and important updates", systemImage: "sparkles")
                }
                .font(CompanionType.title)
                .padding(.top, 18)

                Spacer(minLength: 24)
            }
            .padding(24)
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity)
        }
        .safeAreaInset(edge: .bottom) {
            OnboardingActions {
                Button {
                    enabling = true
                    Task {
                        await session.enableNotifications()
                        enabling = false
                        onContinue()
                    }
                } label: {
                    HStack {
                        if enabling { ProgressView().tint(.white) }
                        Text("Enable notifications")
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(enabling)

                Button(action: onContinue) {
                    Text("Not now")
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .foregroundStyle(Color.primary.opacity(0.78))
                .disabled(enabling)
            }
        }
    }
}
