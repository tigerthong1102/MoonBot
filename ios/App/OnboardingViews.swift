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
    @State private var showingInbox = false
    let computerTitle: LocalizedStringKey
    let onConnect: () -> Void

    var body: some View {
        let connect = Button(action: onConnect) {
            Text(computerTitle)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity)
        }.controlSize(.large)
        if MobileChatButton.connection != nil {
            MobileChatButton(prominent: true)
            connect.buttonStyle(.bordered)
        } else {
            connect.buttonStyle(.borderedProminent)
        }
        if let origin = PersonalInboxView.origin {
            Button { showingInbox = true } label: {
                ViewThatFits(in: .horizontal) {
                    Label("Messages", systemImage: "bubble.left.and.bubble.right")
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

private struct AccountChatIntro: View {
    var body: some View {
        Text("Sign in with your email to chat here. You can connect a computer later.", tableName: "StartupBotMobile")
            .foregroundStyle(Color.primary.opacity(0.78))
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct CompanionWelcomeView: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @AppStorage(PrefKey.language) private var language = AppLanguage.system.rawValue
    let onConnect: () -> Void
    let onSkip: () -> Void

    private var languageMenu: some View {
        Menu {
            Picker("Language", selection: $language) {
                ForEach(AppLanguage.allCases) { option in
                    Text(option.label).tag(option.rawValue)
                }
            }
        } label: {
            let name = AppLanguage.resolved(language).label
            ViewThatFits(in: .horizontal) {
                Label(name, systemImage: "globe").fixedSize()
                Text(name).fixedSize(horizontal: false, vertical: true)
            }
            .font(.subheadline)
            .frame(minHeight: 44)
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
                        .font(.title.bold())
                        .multilineTextAlignment(.center)
                } else if compactHeader {
                    HStack(spacing: 12) {
                        Text(verbatim: "StartupBot")
                            .font(.title2.bold())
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
                            .font(.largeTitle.bold())
                            .multilineTextAlignment(.center)
                    }
                    Text("Build Your AI Team")
                        .font(.title2.weight(.semibold))
                        .multilineTextAlignment(.center)
                    if MobileChatButton.connection != nil {
                        AccountChatIntro()
                            .font(compactHeader && PersonalInboxView.origin != nil ? .body : .title3)
                            .accessibilityIdentifier("welcome-account-intro")
                    } else {
                        Text("Open chats, approve actions, and send new work from this device.")
                            .font(.title3)
                            .foregroundStyle(Color.primary.opacity(0.78))
                            .multilineTextAlignment(.center)
                    }
                }

                if MobileChatButton.connection == nil {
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
                }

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
                PhoneStartActions(computerTitle: "Connect my computer", onConnect: onConnect)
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
                .font(.title3)
                .foregroundStyle(MausPalette.color("blue"))
                .frame(minWidth: 30, minHeight: 30)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.headline)
                Text(detail)
                    .font(.subheadline)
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
            ScrollView {
                VStack(spacing: 24) {
                    Spacer(minLength: 72)

                    ZStack {
                        Circle()
                            .fill(MausPalette.color("blue").opacity(0.12))
                            .frame(width: 112, height: 112)
                        Image(systemName: MobileChatButton.connection == nil ? "laptopcomputer.and.iphone" : "bubble.left.and.bubble.right.fill")
                            .font(.system(size: 42, weight: .medium))
                            .foregroundStyle(MausPalette.color("blue"))
                    }
                    .accessibilityHidden(true)

                    if MobileChatButton.connection != nil {
                        AccountChatIntro().font(.title3)
                    } else {
                        VStack(spacing: 8) {
                            Text("Connect when you're ready")
                                .font(.title2.bold())
                                .multilineTextAlignment(.center)
                            Text("Pair this device with StartupBot to see your chats and respond to your bots.")
                                .foregroundStyle(Color.primary.opacity(0.78))
                                .multilineTextAlignment(.center)
                                .fixedSize(horizontal: false, vertical: true)
                        }

                        Text("On your computer, open StartupBot → Settings → Phone.")
                            .font(.footnote)
                            .foregroundStyle(Color.primary.opacity(0.78))
                            .multilineTextAlignment(.center)
                    }

                    NavigationLink { PhoneTwinChatView() } label: { Text("On-device AI Twin", tableName: "PhoneTwin") }
                    Spacer(minLength: 30)
                }
                .padding(24)
                .frame(maxWidth: 560)
                .frame(maxWidth: .infinity)
            }
            .safeAreaInset(edge: .bottom) {
                OnboardingActions {
                    PhoneStartActions(computerTitle: "Connect computer", onConnect: onConnect)
                }
            }
            .navigationTitle("StartupBot")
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
                        .font(.largeTitle.bold())
                        .multilineTextAlignment(.center)
                    Text("Get alerts while StartupBot is open or was recently in the background. Alerts stop after iOS fully suspends or closes the app.")
                        .font(.title3)
                        .foregroundStyle(Color.primary.opacity(0.78))
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, 18)

                VStack(alignment: .leading, spacing: 14) {
                    Label("Approvals that are waiting for you", systemImage: "checkmark.circle")
                    Label("Finished work and important updates", systemImage: "sparkles")
                }
                .font(.headline)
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
