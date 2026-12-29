// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import SwiftUI
import ImageIO

struct AccountTranscriptView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    let connectionID: String
    let revision: UUID
    var thread: String?
    var threadTitle: String?
    @State private var before: String?
    @State private var page: CompanionClient.Transcript?
    @State private var failed = false
    @State private var refresh = 0

    private var active: Bool {
        phase == .active && session.clientRevision == revision && session.connection?.id == connectionID
    }

    var body: some View {
        List {
            if !active {
                EmptyView()
            } else if failed {
                Button("Retry") { refresh += 1 }
            } else if let page {
                if let threads = page.threads {
                    if threads.isEmpty { Text("Nothing to show yet") }
                    ForEach(threads) { row in
                        NavigationLink {
                            AccountTranscriptView(connectionID: connectionID, revision: revision, thread: row.id, threadTitle: row.title)
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: row.title).lineLimit(2).foregroundStyle(Color.primary)
                                if row.updated > 0 {
                                    Text(Date(timeIntervalSince1970: Double(row.updated) / 1000), format: .dateTime.month().day().hour().minute())
                                        .font(.caption).foregroundStyle(Color.primary.opacity(0.68))
                                }
                            }
                        }
                    }
                } else if let lines = page.messages {
                    if let thread, let url = CompanionClient.resumeURL(thread: thread) {
                        Link(destination: url) {
                            Label { Text("Open in browser", tableName: "StartupBotMobile") }
                                icon: { Image(systemName: "arrow.up.right.square") }
                        }
                    }
                    if let cursor = page.before {
                        Button("Load earlier messages") { before = cursor }
                    }
                    if before != nil { Button("Refresh") { before = nil } }
                    if lines.isEmpty { Text("Nothing to show yet") }
                    ForEach(lines) { line in
                        VStack(alignment: .leading, spacing: 8) {
                            Label {
                                Text(Date(timeIntervalSince1970: Double(line.at) / 1000), format: .dateTime.month().day().hour().minute())
                                if let name = line.name { Text(verbatim: name) }
                                else if line.role == "user" { Text("You", tableName: "DirectChat") }
                            } icon: { Image(systemName: line.role == "user" ? "person" : "sparkles") }
                            .font(.caption).foregroundStyle(.secondary)
                            Text(verbatim: line.text).textSelection(.enabled)
                            ForEach(line.photos ?? [], id: \.self) { photo in
                                TranscriptPhoto(connectionID: connectionID, revision: revision, photo: photo)
                            }
                        }
                    }
                }
            } else { ProgressView() }
        }
        .navigationTitle(active && page?.messages != nil
            ? (page?.title ?? threadTitle).map { Text(verbatim: $0) } ?? Text("Web chats", tableName: "ThreadShortcuts")
            : Text("Web chats", tableName: "ThreadShortcuts"))
        .refreshable { refresh += 1 }
        .task(id: "\(active)-\(before ?? "")-\(refresh)") {
            page = nil
            failed = false
            guard active else { return }
            repeat {
                do {
                    page = try await session.accountTranscript(connectionID: connectionID, revision: revision, thread: thread, before: before)
                    try await Task.sleep(for: .seconds(15))
                } catch {
                    if !Task.isCancelled { page = nil; failed = true }
                    return
                }
            } while !Task.isCancelled && before == nil
        }
    }
}

private struct TranscriptPhoto: View {
    @EnvironmentObject private var session: Session
    let connectionID: String
    let revision: UUID
    let photo: String
    @State private var picture: UIImage?
    @State private var failed = false
    @State private var refresh = 0

    var body: some View {
        Group {
            if let picture {
                Image(uiImage: picture).resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius: 12))
            } else if failed {
                Button("Retry") { refresh += 1 }
            } else { ProgressView() }
        }
        .task(id: refresh) {
            failed = false
            let page = try? await session.accountTranscript(connectionID: connectionID, revision: revision, photo: photo)
            guard !Task.isCancelled else { return }
            picture = page?.jpeg.flatMap { data -> UIImage? in
                guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                      let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                        kCGImageSourceCreateThumbnailFromImageAlways: true,
                        kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceThumbnailMaxPixelSize: 2048
                      ] as CFDictionary) else { return nil }
                return UIImage(cgImage: thumbnail)
            }
            failed = picture == nil
        }
    }
}
