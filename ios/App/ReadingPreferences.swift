import ImageIO
import PhotosUI
import SwiftUI

enum ReadingSize: String, CaseIterable {
    case system, large, xl, xxl

    func adjusted(_ current: DynamicTypeSize) -> DynamicTypeSize {
        let sizes = DynamicTypeSize.allCases
        guard let index = sizes.firstIndex(of: current) else { return current }
        let steps = switch self {
        case .system: 0
        case .large: 1
        case .xl: 2
        case .xxl: 3
        }
        return sizes[min(index + steps, sizes.count - 1)]
    }

    static func web(_ size: DynamicTypeSize) -> String {
        switch size {
        case .xLarge: "large"
        case .xxLarge: "xl"
        case .xxxLarge, .accessibility1, .accessibility2, .accessibility3, .accessibility4, .accessibility5: "xxl"
        default: ""
        }
    }
}

enum ReadingWidth: String, CaseIterable {
    case standard, wide, full
    var maximum: CGFloat {
        switch self {
        case .standard: 760
        case .wide: 1000
        case .full: .infinity
        }
    }
    var inset: CGFloat {
        switch self {
        case .standard: 16
        case .wide: 10
        case .full: 6
        }
    }
    func gap(_ standard: CGFloat) -> CGFloat {
        switch self {
        case .standard: standard
        case .wide: 24
        case .full: 8
        }
    }
}

enum ChatPaper: String, CaseIterable {
    case standard, blue, green, purple, pink, photo
    var tint: Color {
        switch self {
        case .blue: .blue
        case .green: .green
        case .purple: .purple
        case .pink: .pink
        default: .clear
        }
    }
    static var folder: URL { URL.applicationSupportDirectory.appending(path: "ChatPaper", directoryHint: .isDirectory) }
    static var url: URL { folder.appending(path: "background.jpg") }

    @MainActor static let cache: NSCache<NSNumber, UIImage> = {
        let cache = NSCache<NSNumber, UIImage>()
        cache.countLimit = 1
        return cache
    }()

    static func pixelLimit(width: Double, height: Double) -> Int {
        let longest = max(width, height)
        let scale = min(1, 3840 / longest, sqrt(8_294_400 / (width * height)))
        return max(1, Int(longest * scale))
    }

    static func displaySize(_ pixels: CGSize, in bounds: CGSize) -> CGSize {
        guard pixels.width > bounds.width, pixels.height > bounds.height else { return pixels }
        let fromHeight = bounds.height * pixels.width
        let fromWidth = bounds.width * pixels.height
        if fromHeight == fromWidth { return bounds }
        if fromHeight > fromWidth {
            return CGSize(width: fromHeight / pixels.height, height: bounds.height)
        }
        return CGSize(width: bounds.width, height: fromWidth / pixels.width)
    }

    static func save(_ data: Data) throws {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = info[kCGImagePropertyPixelWidth] as? NSNumber, width.doubleValue > 0,
              let height = info[kCGImagePropertyPixelHeight] as? NSNumber, height.doubleValue > 0,
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: pixelLimit(width: width.doubleValue, height: height.doubleValue),
            ] as CFDictionary),
              let jpg = UIImage(cgImage: image).jpegData(compressionQuality: 0.92) else { throw CocoaError(.fileReadCorruptFile) }
        var directory = folder
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try directory.setResourceValues(flags)
        try jpg.write(to: url, options: [.atomic, .completeFileProtection])
    }
}

struct ChatPaperView: View {
    @AppStorage("reading.paper") private var paper = ChatPaper.standard
    @AppStorage("reading.revision") private var revision = 0
    @State private var loaded: (revision: Int, image: UIImage)?

    private var image: UIImage? {
        if let loaded, loaded.revision == revision { return loaded.image }
        return ChatPaper.cache.object(forKey: NSNumber(value: revision))
    }

    var body: some View {
        if paper != .standard {
            GeometryReader { proxy in
                ZStack {
                    Color(uiColor: .systemBackground)
                    if paper == .photo, let image {
                        let size = ChatPaper.displaySize(image.size, in: proxy.size)
                        Image(uiImage: image).resizable().interpolation(.high)
                            .frame(width: size.width, height: size.height)
                            .frame(width: proxy.size.width, height: proxy.size.height)
                            .clipped()
                    } else {
                        paper.tint
                    }
                }
            }
            .accessibilityHidden(true)
            .allowsHitTesting(false)
            .task(id: revision) {
                guard paper == .photo else { loaded = nil; return }
                let key = revision
                if let cached = ChatPaper.cache.object(forKey: NSNumber(value: key)) {
                    loaded = (key, cached)
                    return
                }
                let decoded = await Task.detached {
                    guard let photo = UIImage(contentsOfFile: ChatPaper.url.path) else { return nil as UIImage? }
                    return photo.preparingForDisplay() ?? photo
                }.value
                guard !Task.isCancelled, key == revision, paper == .photo, let decoded else { return }
                ChatPaper.cache.setObject(decoded, forKey: NSNumber(value: key))
                loaded = (key, decoded)
            }
        }
    }
}

private struct AccountMascotRow: View {
    @EnvironmentObject private var session: Session
    @State private var editing = false

    var body: some View {
        if session.isMobileAccount && session.homeChief == nil {
            Button { editing = true } label: {
                HStack {
                    MausFaceStill(color: "chrome", size: 36, bodyId: session.accountMascot,
                                  at: Date(timeIntervalSinceReferenceDate: 0))
                    Text(verbatim: "Ken · " + AnimalCatalog.title(AppLanguage.currentLocale))
                }
            }
            .disabled(session.status != .live || session.iconSync.saving)
            .sheet(isPresented: $editing) { [revision = session.clientRevision] in
                AnimalPicker(selected: session.accountMascot) { id in
                    guard revision == session.clientRevision, session.status == .live else { return }
                    session.saveIcon(home: false, value: id)
                    editing = false
                }
            }
            .onChange(of: session.clientRevision) { _, _ in editing = false }
            if let snapshot = session.iconSync.snapshot, !snapshot.mascot.isEmpty {
                Button("Default") { session.saveIcon(home: false, value: "") }
                    .disabled(session.status != .live || session.iconSync.saving)
            }
            if session.iconSync.failed { Label("Offline", systemImage: "icloud.slash") }
        }
    }
}

struct ReadingSettings: View {
    @AppStorage("reading.size") private var size = ReadingSize.system
    @AppStorage("reading.width") private var width = ReadingWidth.standard
    @AppStorage("reading.paper") private var paper = ChatPaper.standard
    @AppStorage("reading.revision") private var revision = 0
    @State private var choice: PhotosPickerItem?
    @State private var failed = false
    @State private var saving = false

    var body: some View {
        Section {
            AppearanceSettingsRow()
            RegionalHomeIconSettingsRow()
            AccountMascotRow()
            Picker(selection: $size) {
                Text("reading_default", tableName: "Reading").tag(ReadingSize.system)
                Text("reading_large", tableName: "Reading").tag(ReadingSize.large)
                Text(verbatim: "XL").tag(ReadingSize.xl)
                Text(verbatim: "XXL").tag(ReadingSize.xxl)
            } label: { Text("reading_text", tableName: "Reading") }
            Picker(selection: $width) {
                ForEach(ReadingWidth.allCases, id: \.self) { value in
                    Text(LocalizedStringKey("reading_" + value.rawValue), tableName: "Reading").tag(value)
                }
            } label: { Text("reading_width", tableName: "Reading") }
            VStack(alignment: .leading, spacing: 8) {
                Text("reading_canvas", tableName: "Reading")
                HStack {
                    ForEach([ChatPaper.blue, .green, .purple, .pink], id: \.self) { color in
                        Button { select(color) } label: {
                            Circle().fill(color.tint).frame(width: 30, height: 30)
                                .overlay {
                                    if paper == color { Image(systemName: "checkmark.circle.fill").symbolRenderingMode(.palette).foregroundStyle(.white, .black) }
                                }.frame(width: 44, height: 44)
                        }
                        .accessibilityLabel(Text(LocalizedStringKey("reading_" + color.rawValue), tableName: "Reading"))
                        .accessibilityAddTraits(paper == color ? .isSelected : [])
                    }
                }
                PhotosPicker(selection: $choice, matching: .images) {
                    Label { Text("reading_photo", tableName: "Reading") } icon: { Image(systemName: "photo") }
                        .frame(minHeight: 44)
                }
                if saving { ProgressView() }
                if failed { Text("reading_error", tableName: "Reading").foregroundStyle(.secondary) }
                Text("reading_preview", tableName: "Reading")
                    .font(.body).padding(12)
                    .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, width.inset)
                    .padding(.trailing, width.gap(44))
                    .padding(.vertical, 16)
                    .background { ChatPaperView().opacity(0.45) }
                    .clipShape(RoundedRectangle(cornerRadius: 16))
            }
            .buttonStyle(.borderless)
            .disabled(saving)
            .task(id: choice) {
                guard let selected = choice else { return }
                saving = true
                defer { saving = false; choice = nil }
                do {
                    guard let data = try await selected.loadTransferable(type: Data.self) else { throw CocoaError(.fileReadCorruptFile) }
                    try Task.checkCancellation()
                    try await Task.detached { try ChatPaper.save(data) }.value
                    select(.photo)
                } catch { failed = true }
            }
            Button { size = .system; width = .standard; select(.standard) } label: {
                Text("reading_reset", tableName: "Reading")
            }.disabled(saving || (paper == .standard && size == .system && width == .standard))
        } header: { Text("reading_title", tableName: "Reading") }
    }

    private func select(_ value: ChatPaper) {
        if value != .photo { try? FileManager.default.removeItem(at: ChatPaper.url) }
        ChatPaper.cache.removeAllObjects()
        paper = value
        revision += 1
        failed = false
    }
}
