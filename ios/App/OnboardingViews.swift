// Modified for StartupBot; original copyright and license retained.
import SwiftUI

private struct PhoneStartActions: View {
    @State private var showingInbox = false
    let computerTitle: LocalizedStringKey
    let onConnect: () -> Void

    var body: some View {
        let connect = Button(action: onConnect) {
            Text(computerTitle).frame(maxWidth: .infinity)
        }.controlSize(.large)
        if MobileChatButton.connection != nil {
            MobileChatButton(prominent: true)
            connect.buttonStyle(.bordered)
        } else {
            connect.buttonStyle(.borderedProminent)
        }
        if let origin = PersonalInboxView.origin {
            Button { showingInbox = true } label: {
                Label("Messages", systemImage: "bubble.left.and.bubble.right").frame(maxWidth: .infinity)
            }
            .controlSize(.large)
            .buttonStyle(.bordered)
            .accessibilityIdentifier("open-personal-inbox")
            .sheet(isPresented: $showingInbox) {
                NavigationStack {
                    PersonalInboxView(origin: origin)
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
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct CompanionWelcomeView: View {
    @AppStorage(PrefKey.language) private var language = AppLanguage.system.rawValue
    let onConnect: () -> Void
    let onSkip: () -> Void

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                Menu {
                    Picker("Language", selection: $language) {
                        ForEach(AppLanguage.allCases) { option in
                            Text(option.label).tag(option.rawValue)
                        }
                    }
                } label: {
                    Label(AppLanguage.resolved(language).label, systemImage: "globe")
                        .font(.subheadline)
                        .frame(minHeight: 44)
                }
                .accessibilityIdentifier("welcome-language")

                ZStack {
                    RoundedRectangle(cornerRadius: 32, style: .continuous)
                        .fill(MausPalette.color("blue").opacity(0.12))
                        .frame(width: 120, height: 120)
                    MausAvatar(color: "blue", size: 92, state: .happy, animated: false)
                        .accessibilityHidden(true)
                }

                VStack(spacing: 12) {
                    Text(verbatim: "StartupBot")
                        .font(.largeTitle.bold())
                        .multilineTextAlignment(.center)
                    Text("Build Your AI Team")
                        .font(.title2.weight(.semibold))
                        .multilineTextAlignment(.center)
                    if MobileChatButton.connection != nil {
                        AccountChatIntro().font(.title3)
                    } else {
                        Text("Open chats, approve actions, and send new work from this device.")
                            .font(.title3)
                            .foregroundStyle(.secondary)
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
            .padding(.horizontal, 28)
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
            VStack(spacing: 10) {
                PhoneStartActions(computerTitle: "Connect my computer", onConnect: onConnect)
                Button("Not now", action: onSkip)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .padding(.horizontal, 24)
            .padding(.top, 14)
            .padding(.bottom, 8)
            .background(.ultraThinMaterial)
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
                .frame(width: 30, height: 30)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.headline)
                Text(detail)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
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
                            Text("Pair this device with StartupBot to see your chats and respond to your bots.")
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.center)
                                .fixedSize(horizontal: false, vertical: true)
                        }

                        Text("On your computer, open StartupBot → Settings → Phone.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }

                    NavigationLink { PhoneTwinChatView() } label: { Text("On-device AI Twin", tableName: "PhoneTwin") }
                    Spacer(minLength: 30)
                }
                .padding(28)
                .frame(maxWidth: 520)
                .frame(maxWidth: .infinity)
            }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 10) {
                    PhoneStartActions(computerTitle: "Connect computer", onConnect: onConnect)
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 14)
                .background(.ultraThinMaterial)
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
                    Text("Get alerts while StartupBot is open or was recently in the background. Alerts stop after iOS fully suspends or closes the app.")
                        .font(.title3)
                        .foregroundStyle(.secondary)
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
            .padding(28)
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity)
        }
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 10) {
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
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(enabling)

                Button("Not now", action: onContinue)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                    .disabled(enabling)
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 14)
            .background(.ultraThinMaterial)
        }
    }
}
