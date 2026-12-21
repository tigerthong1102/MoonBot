import UserNotifications
import CompanionCore
import SwiftUI

struct UpdatesShortcut: View {
    let connectionID: String
    @Environment(\.locale) private var locale
    @State private var expanded = false
    private var vietnamese: Bool { locale.language.languageCode?.identifier == "vi" }

    var body: some View {
        Button { expanded.toggle() } label: {
            Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(vietnamese ? "Có gì mới" : "What’s new")
        .accessibilityIdentifier("updates-shortcut")
        .sheet(isPresented: $expanded) {
            NavigationStack {
                PersonalUpdatesView(connectionID: connectionID)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button { expanded = false } label: {
                                Image(systemName: "xmark")
                            }.accessibilityLabel(vietnamese ? "Đóng" : "Close")
                        }
                    }
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
    }
}

struct PersonalUpdatesView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    @Environment(\.locale) private var locale
    let connectionID: String

    var body: some View {
        Group {
            if phase == .active && session.isMobileAccount && session.connection?.id == connectionID && session.status != .unauthorized {
                UpdateList(connectionID: connectionID, language: locale.identifier.replacingOccurrences(of: "_", with: "-"))
                    .id(session.clientRevision).id(session.credentialEntryResetGeneration)
            }
        }.navigationTitle(locale.language.languageCode?.identifier == "vi" ? "Có gì mới" : "What’s new")
    }
}

private struct UpdateList: View {
    @EnvironmentObject private var session: Session
    @Environment(\.openURL) private var openURL
    let connectionID: String
    let language: String
    @State private var data: CompanionClient.Updates?
    @State private var edit: CompanionClient.UpdatePreferences?
    @State private var site = "blog"
    @State private var personalizing = false
    @State private var decided = false
    @State private var failed = false
    @State private var busy = false
    @State private var operation: Task<Void, Never>?

    private func copy(_ en: String, _ vi: String) -> String { language.hasPrefix("vi") ? vi : en }

    var body: some View {
        List {
            if failed {
                Button(copy("Refresh updates", "Tải lại bản tin")) { perform(nil) }
            } else if let snapshot = data {
                Picker(copy("Source", "Nguồn"), selection: $site) {
                    Text("Blog").tag("blog")
                    Text(copy("News","Tin tức")).tag("news")
                }.pickerStyle(.segmented)
                if site == "blog", let tip = snapshot.tip {
                    DisclosureGroup(copy("Tip for you","Mẹo cho bạn")) { Text(tip).font(.subheadline) }
                }
                ForEach(site == "blog" ? snapshot.blog : snapshot.news, id: \.href) { item in
                    if let url = URL(string: item.href), url.scheme == "https", url.host == "\(site).startupbot.ai",
                       url.user == nil, url.password == nil, url.port == nil, url.query == nil, url.fragment == nil,
                       url.pathComponents.count == 4, url.pathComponents[2] == site {
                        Button(item.title) {
                            let consent = snapshot.settings
                            if consent.enabled && (consent.learn || consent.measure) && snapshot.topics[item.topic] != nil {
                                Task {
                                    try? await session.mobileAccountRequest(connectionID: connectionID) { client in
                                        try await client.changeUpdates(snapshot, action: "signal", topic: item.topic)
                                    }
                                }
                            }
                            openURL(url)
                        }.foregroundStyle(.primary).lineLimit(2).font(.subheadline)
                    }
                }
                Button {
                    personalizing.toggle()
                } label: {
                    Label(copy("Personalize","Cá nhân hóa"), systemImage: "slider.horizontal.3")
                }
                if personalizing, let preferences = edit {
                    Section(copy("Topics on this account","Chủ đề của tài khoản")) {
                        ForEach(snapshot.topics.keys.sorted(), id: \.self) { topic in
                            Picker(snapshot.topics[topic] ?? topic, selection: Binding(get: {
                                preferences.follow.contains(topic) ? 1 : preferences.mute.contains(topic) ? 2 : 0
                            }, set: { value in
                                edit?.follow.removeAll { $0 == topic }
                                edit?.mute.removeAll { $0 == topic }
                                if value == 1 { edit?.follow.append(topic) }
                                if value == 2 { edit?.mute.append(topic) }
                                let hasTopics = edit?.follow.isEmpty == false
                                edit?.alerts = hasTopics && (preferences.alerts || !decided)
                            })) {
                                Text(copy("Default","Mặc định")).tag(0)
                                Text(copy("Follow","Theo dõi")).tag(1)
                                Text(copy("Hide","Ẩn")).tag(2)
                            }
                        }
                    }
                    Section {
                        if !preferences.follow.isEmpty {
                            Toggle(copy("Notify me about new articles on followed topics while using StartupBot",
                                        "Báo tôi khi có bài mới về chủ đề đã theo dõi trong lúc dùng StartupBot"),
                                   isOn: Binding(get: { preferences.alerts }, set: { decided = true; edit?.alerts = $0 }))
                        }
                        Toggle(copy("Learn from article opens and feature use","Học từ bài tôi mở và tính năng tôi dùng"),
                               isOn: Binding(get: { preferences.learn }, set: { edit?.learn = $0 }))
                        Toggle(copy("Include my activity in editorial statistics","Góp hoạt động vào thống kê biên tập"),
                               isOn: Binding(get: { preferences.measure }, set: { edit?.measure = $0 }))
                        Text(copy("Each option syncs daily topic signals for 30 days. No chats, files or keys. Turning off erases them.",
                                  "Mỗi lựa chọn đồng bộ tín hiệu chủ đề theo ngày trong 30 ngày. Không dùng nội dung chat, tệp hay khóa. Tắt để xóa."))
                            .font(.footnote).foregroundStyle(.secondary)
                        Button(preferences.alerts ? copy("Save and enable alerts","Lưu và bật thông báo") : copy("Save and sync","Lưu và đồng bộ")) { perform("save") }
                        if snapshot.settings.enabled {
                            Button(copy("Clear activity","Xóa hoạt động")) { perform("clear") }
                            Button(copy("Turn off and erase","Tắt và xóa sở thích"),role: .destructive) { perform("disable") }
                        }
                    }
                }
            } else { ProgressView() }
        }
        .disabled(busy)
        .task { await load(nil) }
        .onDisappear { operation?.cancel() }
    }

    private func perform(_ action: String?) {
        guard !busy else { return }
        operation = Task { await load(action) }
    }

    @MainActor private func load(_ action: String?) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        failed = false
        do {
            if let action, let data {
                let choices = action == "save" ? edit : nil
                try await session.mobileAccountRequest(connectionID: connectionID) { client in
                    try await client.changeUpdates(data, action: action, choices: choices)
                }
            }
            let result = try await session.mobileAccountRequest(connectionID: connectionID) { client in
                try await client.updates(language: language)
            }
            let decidedAtStart = data?.settings.alerts == true
            data = result
            let requestPermission = action == "save" && result.settings.alerts && !decidedAtStart
            edit = result.settings
            decided = !result.settings.follow.isEmpty
            personalizing = false
            if requestPermission, await NotificationCoordinator.shared.authorizationStatus() == .notDetermined {
                _ = await NotificationCoordinator.shared.requestAuthorization()
            }
        } catch {
            if !Task.isCancelled { data = nil; edit = nil; failed = true }
        }
    }
}

func articleURL(_ raw: String) -> URL? {
    guard let url = URL(string: raw), url.scheme == "https", url.user == nil, url.password == nil,
          url.query == nil, url.fragment == nil, url.port == nil, url.pathComponents.count == 4,
          ["blog", "news"].contains(url.pathComponents[2]), url.host == url.pathComponents[2] + ".startupbot.ai"
    else { return nil }
    return url
}

struct ArticleAlertDelivery: ViewModifier {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    @Environment(\.locale) private var locale
    @State private var story: CompanionClient.UpdateItem?

    func body(content: Content) -> some View {
        content.overlay(alignment: .top) {
            if phase == .active, let story, let url = articleURL(story.href) {
                HStack {
                    Link(story.title, destination: url).lineLimit(2).font(.subheadline)
                    Button { self.story = nil } label: {
                        Image(systemName: "xmark").frame(width: 44, height: 44)
                    }.accessibilityLabel(locale.language.languageCode?.identifier == "vi" ? "Đóng" : "Close")
                }.padding(.horizontal, 12).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
                 .padding(12).task(id: story.href) {
                    try? await Task.sleep(for: .seconds(12))
                    if !Task.isCancelled { self.story = nil }
                 }
            }
        }.task(id: phase == .active && session.isMobileAccount && session.status != .unauthorized ? session.connection?.id : nil) {
            story = nil
            guard phase == .active, session.isMobileAccount, let id = session.connection?.id, session.status != .unauthorized else { return }
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .seconds(5))
                    let language = locale.identifier
                    let alert = try await session.mobileAccountRequest(connectionID: id) { client in
                        try await client.nextArticle(language: language)
                    }
                    try Task.checkCancellation()
                    if let item = alert.story, let url = articleURL(item.href) {
                        let center = UNUserNotificationCenter.current()
                        let status = await center.notificationSettings().authorizationStatus
                        guard !Task.isCancelled, session.connection?.id == id else { return }
                        if status == .authorized || status == .provisional {
                            let content = UNMutableNotificationContent()
                            content.title = "StartupBot"
                            content.body = item.title
                            content.userInfo = ["startupbotArticle": url.absoluteString]
                            do {
                                try await center.add(UNNotificationRequest(identifier:"startupbot.article",content:content,trigger:nil))
                            } catch { story = item }
                        } else { story = item }
                    }
                } catch is CancellationError { return } catch { }
                do { try await Task.sleep(for: .seconds(55)) } catch { return }
            }
        }
    }
}
