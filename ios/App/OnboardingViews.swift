// Modified for StartupBot; original copyright and license retained.
import SwiftUI

struct CompanionWelcomeView: View {
    let onConnect: () -> Void
    let onSkip: () -> Void

    private var connectButton: some View {
        Button(action: onConnect) {
            Text("Connect my computer")
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .fixedSize(horizontal: false, vertical: true)
        }
        .controlSize(.large)
    }

    var body: some View {
        let standalone = MobileChatButton.configuredConnection != nil
        ScrollView {
            VStack(spacing: 20) {
                MausAvatar(color: "blue", size: 80, state: .happy, animated: false)
                    .accessibilityHidden(true)

                VStack(spacing: 12) {
                    Text("Welcome to StartupBot")
                        .font(.largeTitle.bold())
                        .accessibilityAddTraits(.isHeader)
                    Group {
                        if standalone {
                            Text("Sign in with your email to chat with AI on this phone.")
                        } else {
                            Text("Open chats, approve actions, and send new work from this device.")
                        }
                    }
                    .font(.title3)
                    .foregroundStyle(.secondary)
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)

                VStack(spacing: 12) {
                    if standalone {
                        MobileChatButton(prominent: true)
                        Text("You can also connect a computer to use its chats and review approvals.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .fixedSize(horizontal: false, vertical: true)
                        connectButton.buttonStyle(.bordered)
                    } else {
                        connectButton.buttonStyle(.borderedProminent)
                    }
                    Button(action: onSkip) {
                        Text("Not now")
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .foregroundStyle(.secondary)
                }

                if !standalone {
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
            }
            .padding(24)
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

    private var connectButton: some View {
        Button(action: onConnect) {
            Text("Connect computer")
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .fixedSize(horizontal: false, vertical: true)
        }
        .controlSize(.large)
    }

    var body: some View {
        let standalone = MobileChatButton.configuredConnection != nil
        NavigationStack {
            ScrollView {
                VStack(spacing: 24) {
                    Spacer(minLength: 36)
                    ZStack {
                        Circle()
                            .fill(MausPalette.color("blue").opacity(0.12))
                            .frame(width: 112, height: 112)
                        Image(systemName: standalone ? "bubble.left.and.bubble.right" : "laptopcomputer.and.iphone")
                            .font(.system(size: 42, weight: .medium))
                            .foregroundStyle(MausPalette.color("blue"))
                    }
                    .accessibilityHidden(true)

                    Group {
                        if standalone { Text("Welcome to StartupBot") }
                        else { Text("Connect when you're ready") }
                    }
                        .font(.title2.bold())
                        .accessibilityAddTraits(.isHeader)
                    if standalone {
                        Text("Sign in with your email to chat with AI on this phone.")
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        MobileChatButton(prominent: true)
                        Text("You can also connect a computer to use its chats and review approvals.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        connectButton.buttonStyle(.bordered)
                    } else {
                        Text("Pair this device with StartupBot to see your chats and respond to your bots.")
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        Text("On your computer, open StartupBot → Settings → Phone.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 30)
                }
                .multilineTextAlignment(.center)
                .padding(28)
                .frame(maxWidth: 560)
                .frame(maxWidth: .infinity)
            }
            .safeAreaInset(edge: .bottom) {
                if !standalone {
                    connectButton
                        .buttonStyle(.borderedProminent)
                        .padding(.horizontal, 24)
                        .padding(.vertical, 14)
                        .background(.ultraThinMaterial)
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
