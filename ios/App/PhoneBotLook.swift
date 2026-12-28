import CompanionCore
import CoreTransferable
import ImageIO
import UniformTypeIdentifiers
import PhotosUI
import SwiftUI
import UIKit

private struct SelectedPortrait: Transferable {
    let value: PhoneBotLook?

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .image) { file in
            let handle = try FileHandle(forReadingFrom: file.file)
            defer { try? handle.close() }
            let data = try handle.read(upToCount: PhoneBotLook.limit + 1) ?? Data()
            guard data.count <= PhoneBotLook.limit else { return Self(value: nil) }
            return try Self(value: PhoneBotLook.portrait(data))
        }
    }
}

struct PhoneBotLook: Codable, Equatable, Sendable {
    static let limit = 10 * 1024 * 1024
    var mascot: String?
    var photo: Data?

    static func portrait(_ source: Data) throws -> PhoneBotLook {
        guard source.count <= limit,
              let file = CGImageSourceCreateWithData(source as CFData, nil),
              let thumb = CGImageSourceCreateThumbnailAtIndex(file, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 384
              ] as CFDictionary),
              let jpeg = UIImage(cgImage: thumb).jpegData(compressionQuality: 0.88) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return PhoneBotLook(photo: jpeg)
    }
}

struct BotLookFile: Hashable, Sendable {
    let url: URL
    let revision: UUID

    static var root: URL { URL.applicationSupportDirectory.appending(path: "BotPortraits", directoryHint: .isDirectory) }

    init(_ identity: ChiefAvatarIdentity, revision: UUID, root: URL = Self.root) {
        self.revision = revision
        self.url = root.appending(path: identity.preferenceKey, directoryHint: .isDirectory).appending(path: identity.botKey)
    }

    func read() -> PhoneBotLook? {
        guard let bytes = try? Data(contentsOf: url), bytes.count < 1_000_000 else { return nil }
        return try? JSONDecoder().decode(PhoneBotLook.self, from: bytes)
    }

    func save(_ look: PhoneBotLook?) throws {
        let files = FileManager.default
        guard let look else {
            if files.fileExists(atPath: url.path) { try files.removeItem(at: url) }
            return
        }
        var folder = url.deletingLastPathComponent()
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        try JSONEncoder().encode(look).write(to: url, options: [.atomic, .completeFileProtection])
    }
}

extension Session {
    func botLookFile(_ bot: Bot) -> BotLookFile? {
        guard isMobileAccount, status != .unauthorized, status != .unpaired, let connection,
              let current = state.bot(bot.id), current.chiefOfStaff == false, current.hidden != true,
              homeChief?.id != current.id else { return nil }
        return BotLookFile(ChiefAvatarIdentity(connection: connection, botID: current.id), revision: clientRevision)
    }
}

@MainActor final class PhoneBotLooks: ObservableObject {
    static let shared = PhoneBotLooks()
    @Published private(set) var version = 0

    func save(_ look: PhoneBotLook?, in file: BotLookFile) throws {
        try file.save(look)
        version += 1
    }

    func forget(_ connection: Connection) {
        let identity = ChiefAvatarIdentity(connection: connection, botID: "")
        try? FileManager.default.removeItem(at: BotLookFile.root.appending(path: identity.preferenceKey))
        version += 1
    }
}

struct PhoneBotLookEditor: View {
    @EnvironmentObject private var session: Session
    @ObservedObject private var looks = PhoneBotLooks.shared
    let bot: Bot
    let file: BotLookFile
    @Binding var saving: Bool
    @State private var tooLarge = false
    @State private var value: PhoneBotLook?
    @State private var choice: PhotosPickerItem?
    @State private var picking = false
    @State private var failed = false

    private func save(_ newValue: PhoneBotLook?) {
        guard file == session.botLookFile(bot) else { return }
        do {
            try looks.save(newValue, in: file)
            value = newValue
            tooLarge = false
            failed = false
        } catch { failed = true }
    }

    var body: some View {
        Section {
            HStack {
                Spacer()
                BotAvatarView(bot: bot, size: 96)
                Spacer()
            }
            Button { picking = true } label: {
                Label { Text(verbatim: AnimalCatalog.title(AppLanguage.currentLocale)) } icon: { Image(systemName: "pawprint.fill") }
            }
            .accessibilityIdentifier("agent-choose-mascot")
            .sheet(isPresented: $picking) {
                AnimalPicker(selected: value?.photo == nil ? value?.mascot ?? bot.mascotBody : nil) { id in
                    picking = false
                    if AnimalCatalog.ids.contains(id) { save(PhoneBotLook(mascot: id)) }
                }
            }
            PhotosPicker(selection: $choice, matching: .images) {
                Label { Text("reading_photo", tableName: "Reading") } icon: { Image(systemName: "photo") }
            }
            .accessibilityIdentifier("agent-choose-photo")
            if value != nil { Button("Default") { save(nil) }.accessibilityIdentifier("agent-reset-look") }
            if tooLarge { Text("That image is larger than 10 MB.").foregroundStyle(.red) }
            if failed { Text("reading_error", tableName: "Reading").foregroundStyle(.red) }
        } header: { Label("Avatar", systemImage: "iphone") }
        .disabled(choice != nil || file != session.botLookFile(bot))
        .task(id: looks.version) {
            let result = await Task.detached(priority: .utility) { [file] in file.read() }.value
            if !Task.isCancelled, file == session.botLookFile(bot) { value = result }
        }
        .task(id: choice) {
            guard let item = choice else { return }
            saving = true
            tooLarge = false
            failed = false
            defer { if choice == item { choice = nil; saving = false } }
            do {
                guard let selected = try await item.loadTransferable(type: SelectedPortrait.self) else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                try Task.checkCancellation()
                guard let value = selected.value else { tooLarge = true; return }
                save(value)
            } catch { if !Task.isCancelled { failed = true } }
        }
    }
}
