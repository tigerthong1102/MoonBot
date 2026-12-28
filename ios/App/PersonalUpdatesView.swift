import UserNotifications
import CompanionCore
import SwiftUI

enum UpdatesTitle {
    private static let titles: [String: String] = {
        guard let file = Bundle.main.url(forResource: "titles", withExtension: "json", subdirectory: "discovery"),
              let data = try? Data(contentsOf: file) else { return [:] }
        return (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:]
    }()

    static func localized(_ locale: Locale) -> String {
        var tag = locale.identifier.replacingOccurrences(of: "_", with: "-").lowercased()
        while true {
            if let title = titles[tag] { return title }
            guard let dash = tag.lastIndex(of: "-") else { return titles["en"] ?? "What's new" }
            tag.removeSubrange(dash...)
        }
    }
}

struct UpdatesShortcut: View {
    let connectionID: String
    @Environment(\.locale) private var locale
    @State private var expanded = false

    var body: some View {
        Button { expanded.toggle() } label: {
            Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(UpdatesTitle.localized(locale))
        .accessibilityIdentifier("updates-shortcut")
        .sheet(isPresented: $expanded) {
            NavigationStack {
                PersonalUpdatesView(connectionID: connectionID, closeSheet: { expanded = false })
                    .navigationBarTitleDisplayMode(.inline)
            }
            .presentationDetents([.fraction(0.618), .large])
            .presentationDragIndicator(.visible)
        }
    }
}

struct PersonalUpdatesView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    @Environment(\.locale) private var locale
    let connectionID: String
    var closeSheet: (() -> Void)? = nil

    var body: some View {
        Group {
            if phase == .active && session.isMobileAccount && session.connection?.id == connectionID && session.status != .unauthorized {
                UpdateList(connectionID: connectionID, language: locale.identifier.replacingOccurrences(of: "_", with: "-"), closeSheet: closeSheet)
                    .id(session.clientRevision).id(session.credentialEntryResetGeneration).id(locale.identifier)
            } else if let closeSheet {
                SheetCloseButton(close: closeSheet)
            }
        }.navigationTitle(UpdatesTitle.localized(locale))
    }
}

struct UpdateHeadline: View {
    let title: String
    let pinnedLabel: String?
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: 8) {
            Text(title)
                .fontWeight(pinnedLabel == nil ? .regular : .semibold)
                .lineLimit(typeSize >= .xxLarge ? nil : (pinnedLabel == nil ? 2 : 3))
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let pinnedLabel {
                Image(systemName: "pin.fill")
                    .foregroundStyle(.tint)
                    .accessibilityLabel(pinnedLabel)
            }
        }
        .font(.subheadline)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
}

private extension CompanionClient.UpdatePreferences {
    var savedPreferences: Self {
        var result = self
        result.enabled = true
        result.less = less ?? []
        result.questions = questions ?? false
        return result
    }
}

private struct UpdateList: View {
    @EnvironmentObject private var session: Session
    @Environment(\.openURL) private var openURL
    let connectionID: String
    let language: String
    let closeSheet: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @State private var confirming = false
    private var dirty: Bool { edit != nil && edit != data?.settings }

    private func exit() {
        if let closeSheet { closeSheet() } else { dismiss() }
    }

    @State private var data: CompanionClient.Updates?
    @State private var edit: CompanionClient.UpdatePreferences?
    @State private var submitted: CompanionClient.UpdatePreferences?
    @State private var personalizing = false
    @State private var decided = false
    @State private var failed = false
    @State private var busy = false
    @State private var operation: Task<Void, Never>?

    private func copy(_ en: String, _ vi: String) -> String { language.hasPrefix("vi") ? vi : en }

    var body: some View {
        List {
            if failed && dirty { Text("Try again").foregroundStyle(.red) }
            if failed && !dirty {
                Button(copy("Refresh updates", "Tải lại bản tin")) { perform(nil) }
                if let url = URL(string: "https://news.startupbot.ai/" + (language.hasPrefix("vi") ? "vi/" : "")) {
                    Link("news.startupbot.ai", destination: url)
                }
            }
            if let snapshot = data {
                if !dirty && !snapshot.headlines.contains(where: { item in
                    guard let url = articleURL(item.href) else { return false }
                    return snapshot.edition == nil || snapshot.edition == url.pathComponents[1]
                }) {
                    Text(copy("No articles to show.", "Chưa có bài viết để hiển thị."))
                }
                if !personalizing && !failed && edit == snapshot.settings {
                    Button(copy("Refresh updates", "Tải lại bản tin")) { perform(nil) }
                }
                if !dirty, let tip = snapshot.tip {
                    DisclosureGroup(copy("Tip for you","Mẹo cho bạn")) {
                        Text(tip).font(.subheadline).textSelection(.enabled)
                        if snapshot.settings.questions == true {
                            Button(copy("Copy tip for AI Twin", "Sao chép gợi ý cho AI Twin")) {
                                UIPasteboard.general.string = tip
                            }.buttonStyle(.borderless)
                        }
                    }
                }
                ForEach(dirty ? [] : snapshot.headlines, id: \.href) { item in
                    if let url = articleURL(item.href), snapshot.edition == nil || snapshot.edition == url.pathComponents[1] {
                        Button {
                            let consent = snapshot.settings
                            if !failed && consent.enabled && (consent.learn || consent.measure) && snapshot.topics[item.topic] != nil {
                                Task {
                                    try? await session.mobileAccountRequest(connectionID: connectionID) { client in
                                        try await client.changeUpdates(snapshot, action: "signal", topic: item.topic)
                                        if consent.measure, let stamp = item.guide {
                                            try await client.changeUpdates(snapshot, action: "guide", guide: stamp, language: language)
                                        }
                                    }
                                }
                            }
                            openURL(url)
                        } label: {
                            UpdateHeadline(title: item.title, pinnedLabel: item.pinned == true ? copy("Pinned", "Đã ghim") : nil)
                        }.foregroundStyle(.primary)
                        .contextMenu {
                            if snapshot.settings.enabled, let label = snapshot.topics[item.topic] {
                                Text(label + " · " + (item.reason == "activity" ? copy("Recent activity","Hoạt động gần đây") : item.reason == "follow" ? copy("Following","Đang theo dõi") : item.reason == "explore" ? copy("Discover","Khám phá") : copy("Recent","Mới đăng")))
                                Button(copy("More like this","Xem thêm")) { adjust(snapshot.settings, item.topic, 1) }
                                Button(copy("Less like this","Xem ít hơn")) { adjust(snapshot.settings, item.topic, 3) }
                                Button(copy("Hide topic","Ẩn chủ đề")) { adjust(snapshot.settings, item.topic, 2) }
                            }
                        }
                    }
                }
                if !dirty {
                    Button {
                        personalizing.toggle()
                    } label: {
                        Label(copy("Personalize","Cá nhân hóa"), systemImage: "slider.horizontal.3")
                    }
                }
                if personalizing, let preferences = edit {
                    Section(copy("Topics on this account","Chủ đề của tài khoản")) {
                        ForEach(snapshot.topics.keys.sorted(), id: \.self) { topic in
                            Picker(snapshot.topics[topic] ?? topic, selection: Binding(get: {
                                preferences.follow.contains(topic) ? 1 : preferences.mute.contains(topic) ? 2 : preferences.less?.contains(topic) == true ? 3 : 0
                            }, set: { value in
                                edit?.less = (preferences.less ?? []).filter { $0 != topic } + (value == 3 ? [topic] : [])
                                edit?.follow.removeAll { $0 == topic }
                                edit?.mute.removeAll { $0 == topic }
                                if value == 1 { edit?.follow.append(topic) }
                                if value == 2 { edit?.mute.append(topic) }
                                let hasTopics = edit?.follow.isEmpty == false
                                edit?.alerts = hasTopics && (preferences.alerts || !decided)
                            })) {
                                Text(copy("Default","Mặc định")).tag(0)
                                Text(copy("Less","Xem ít hơn")).tag(3)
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
                        Toggle(copy("Match short questions on this device. Sync only topic counts for 30 days. Turn off to erase.",
                                    "Nhận diện chủ đề câu hỏi ngắn trên thiết bị này. Chỉ đồng bộ số lần theo chủ đề trong 30 ngày. Tắt để xóa."),
                               isOn: Binding(get: { preferences.questions == true }, set: { edit?.questions = $0 }))
                        Toggle(copy("Learn from article opens and feature use","Học từ bài tôi mở và tính năng tôi dùng"),
                               isOn: Binding(get: { preferences.learn }, set: { edit?.learn = $0 }))
                        Toggle(copy("Include my region, guides and feature usage in group statistics","Góp dữ liệu khu vực, hướng dẫn và tính năng tôi dùng vào thống kê tổng hợp"),
                               isOn: Binding(get: { preferences.measure }, set: { edit?.measure = $0 }))
                        Text(copy("Each option syncs daily topic signals for 30 days. No chat text, files or keys are synced for suggestions. Turning off erases them.",
                                  "Mỗi lựa chọn đồng bộ tín hiệu chủ đề theo ngày trong 30 ngày. Không đồng bộ nội dung chat, tệp hay khóa cho gợi ý. Tắt để xóa."))
                            .font(.footnote).foregroundStyle(.secondary)
                        if failed && dirty {
                            Button(copy("Refresh updates", "Tải lại bản tin")) { perform(nil) }
                        } else {
                            Button(preferences.alerts ? copy("Save and enable alerts","Lưu và bật thông báo") : copy("Save and sync","Lưu và đồng bộ")) { perform("save") }
                        }
                        if !dirty && snapshot.settings.enabled {
                            Button(copy("Clear activity","Xóa hoạt động")) { perform("clear") }
                            Button(copy("Turn off and erase","Tắt và xóa sở thích"),role: .destructive) { perform("disable") }
                        }
                    }
                }
            } else if !failed { ProgressView() }
        }
        .disabled(busy)
        .interactiveDismissDisabled(dirty)
        .navigationBarBackButtonHidden(dirty)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                if closeSheet != nil {
                    SheetCloseButton { if dirty { confirming = true } else { exit() } }.disabled(dirty && busy)
                } else if dirty {
                    SheetBackButton { confirming = true }.disabled(busy)
                }
            }
        }
        .confirmationDialog(Text("Discard unsaved changes?", tableName: "StartupBotMobile"), isPresented: $confirming, titleVisibility: .visible) {
            Button(role: .destructive, action: exit) { Text("Discard changes", tableName: "StartupBotMobile") }
            Button("Cancel", role: .cancel) {}
        }
        .refreshable {
            guard !personalizing, edit == data?.settings else { return }
            await load(nil)
        }
        .task { await load(nil) }
        .onDisappear { operation?.cancel() }
    }

    private func adjust(_ current: CompanionClient.UpdatePreferences, _ key: String, _ choice: Int) {
        let editing = personalizing || edit != current
        let preferences = edit ?? current
        var next = preferences
        next.follow = preferences.follow.filter { $0 != key } + (choice == 1 ? [key] : [])
        next.less = (preferences.less ?? []).filter { $0 != key } + (choice == 3 ? [key] : [])
        next.mute = preferences.mute.filter { $0 != key } + (choice == 2 ? [key] : [])
        if next.follow.isEmpty { next.alerts = false }
        edit = next
        if editing { personalizing = true } else { perform("save") }
    }

    private func perform(_ action: String?) {
        guard !busy else { return }
        operation = Task { await load(action) }
    }

    @MainActor private func load(_ action: String?) async {
        guard !busy else { return }
        let recovering = failed && dirty && action == nil
        busy = true
        defer { busy = false }
        failed = false
        do {
            if let action, let data {
                session.questionConsent = nil
                let choices = action == "save" ? edit : nil
                submitted = choices?.savedPreferences
                try await session.mobileAccountRequest(connectionID: connectionID) { client in
                    try await client.navigationReader.changeUpdates(data, action: action, choices: choices)
                }
            }
            let result = try await session.mobileAccountRequest(connectionID: connectionID) { client in
                try await client.navigationReader.updates(language: language)
            }
            guard !Task.isCancelled, session.connection?.id == connectionID else { return }
            if result.settings.enabled && result.settings.questions == true {
                session.questionConsent = (session.clientRevision, result.profile)
            } else { session.questionConsent = nil }
            let decidedAtStart = data?.settings.alerts == true
            let sameOwner = data?.owner == result.owner
            let confirmed = sameOwner && submitted == result.settings
            submitted = nil
            let retainDraft = recovering && sameOwner && edit?.savedPreferences != result.settings
            data = result
            if retainDraft { personalizing = true; return }
            let requestPermission = confirmed && result.settings.alerts && !decidedAtStart
            edit = result.settings
            decided = !result.settings.follow.isEmpty
            personalizing = false
            if requestPermission, await NotificationCoordinator.shared.authorizationStatus() == .notDetermined {
                _ = await NotificationCoordinator.shared.requestAuthorization()
            }
        } catch {
            guard !Task.isCancelled else { return }
            let offline = (error as? URLError).map { [.notConnectedToInternet, .timedOut, .networkConnectionLost].contains($0.code) } == true
            if !offline || (action != nil && action != "save") || session.connection?.id != connectionID {
                data = nil
                edit = nil
                submitted = nil
            } else if dirty {
                personalizing = true
            }
            failed = true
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
                    SheetCloseButton { self.story = nil }
                }.padding(.horizontal, 12).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
                 .padding(12).task(id: story.href) {
                    try? await Task.sleep(for: .seconds(12))
                    if !Task.isCancelled { self.story = nil }
                 }
            }
        }.task(id: phase == .active && session.isMobileAccount && session.status != .unauthorized ? session.clientRevision : nil) {
            story = nil
            guard phase == .active, session.isMobileAccount, let id = session.connection?.id, session.status != .unauthorized else { return }
            let revision = session.clientRevision
            defer { if session.questionConsent?.revision == revision { session.questionConsent = nil } }
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .seconds(5))
                    let language = locale.identifier
                    let alert = try await session.mobileAccountRequest(connectionID: id) { client in
                        try await client.nextArticle(language: language)
                    }
                    try Task.checkCancellation()
                    guard session.connection?.id == id, revision == session.clientRevision else { return }
                    session.questionConsent = nil
                    if let profile = alert.profile, profile.settings.enabled, profile.settings.questions == true {
                        session.questionConsent = (revision, profile)
                    }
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
                } catch is CancellationError { return } catch { if session.questionConsent?.revision == revision { session.questionConsent = nil } }
                do { try await Task.sleep(for: .seconds(55)) } catch { return }
            }
        }
    }
}
