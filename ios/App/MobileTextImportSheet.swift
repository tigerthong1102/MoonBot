import CompanionCore
import SwiftUI
import UniformTypeIdentifiers

struct MobileTextImportSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var choosing = false
    @State private var file: URL?
    @State private var pdf: MobilePDFPage?
    @State private var page = 0
    @State private var request = UUID()
    @State private var text: String?
    @State private var image: CGImage?
    @State private var busy = false
    @State private var showingOriginal = false
    @State private var error: Text?
    private let sizeError: Text
    private let add: (String, String) throws -> Void

    init(add: @escaping (String) throws -> Void) {
        sizeError = Text("The file and draft together must fit within 8 KiB.")
        self.add = { _, text in try add(text) }
    }

    init(addNamed: @escaping (String, String) throws -> Void) {
        sizeError = Text("Attachments exceed the limit. Remove a file or use smaller photos.", tableName: "DirectChat")
        self.add = addNamed
    }

    var body: some View {
        NavigationStack {
            Form {
                Button("Choose text file or PDF") { choosing = true }
                if let pdf {
                    Picker("PDF page", selection: Binding(get: { page }, set: { value in
                        page = value
                        invalidate()
                    })) {
                        ForEach(0..<pdf.pageCount, id: \.self) { index in Text(verbatim: String(index + 1)).tag(index) }
                    }
                }
                if busy { ProgressView() }
                if let error { error.foregroundStyle(.red) }
                if let text {
                    if let image {
                        Section("Original page") {
                            Button { showingOriginal = true } label: {
                                VStack {
                                    Image(decorative: image, scale: 1).resizable().scaledToFit()
                                    Label("Enlarge original page", systemImage: "magnifyingglass")
                                }
                            }
                            Text("The text may omit information or change column order. Check it against the original page before adding it.")
                        }
                    }
                    Section("Preview") { Text(verbatim: text) }
                    Button {
                        guard let file else { return }
                        let label = file.lastPathComponent + (pdf == nil ? "" : " · " + String(page + 1))
                        do { try add(label, text) }
                        catch { show(error) }
                    } label: {
                        if image != nil { Text("Add text from page \(page + 1) to draft") }
                        else { Text("Add to draft") }
                    }
                }
            }
            .navigationTitle("Import text")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .sheet(isPresented: $showingOriginal) {
                if let image { OriginalPDFPage(image: image) }
            }
            .fileImporter(isPresented: $choosing, allowedContentTypes: [.plainText, .commaSeparatedText, .pdf, UTType(filenameExtension: "md") ?? .plainText]) { result in
                switch result {
                case .success(let url):
                    file = url
                    pdf = nil
                    page = 0
                    invalidate()
                case .failure(let failure):
                    if (failure as NSError).code != NSUserCancelledError { show(failure) }
                }
            }
            .task(id: request) {
                let token = request
                guard let file else { return }
                defer { if token == request { busy = false } }
                do {
                    if file.pathExtension.lowercased() == "pdf" {
                        let document: MobilePDFPage
                        if let pdf { document = pdf } else { document = try await MobilePDFPage.open(file) }
                        try Task.checkCancellation()
                        guard request == token else { return }
                        pdf = document
                        let result = try await document.preview(index: page)
                        try Task.checkCancellation()
                        guard request == token else { return }
                        image = result.image
                        text = result.text
                    } else {
                        let result = try await MobileTextDraft.read(file)
                        try Task.checkCancellation()
                        if request == token { text = result }
                    }
                } catch {
                    if !Task.isCancelled && request == token { show(error) }
                }
            }
        }
    }

    private func invalidate() {
        text = nil
        image = nil
        error = nil
        busy = true
        request = UUID()
    }

    private func show(_ failure: Error) {
        if let issue = failure as? MobilePDFPage.Problem {
            switch issue {
            case .invalid: error = Text("Choose a readable, unencrypted PDF that allows copying.")
            case .limit: error = Text("PDF limit exceeded. Choose a smaller document or page.")
            case .unsupportedPage: error = Text("This page could not be imported as text. Choose another page.")
            }
        } else if let problem = failure as? MobileTextDraft.Problem, problem == .tooLarge {
            error = sizeError
        } else if file?.pathExtension.lowercased() == "pdf" {
            error = Text("Choose a readable, unencrypted PDF that allows copying.")
        } else {
            error = Text("Choose a nonempty UTF-8 .txt, .md or .csv file.")
        }
    }
}

private struct OriginalPDFPage: View {
    @Environment(\.dismiss) private var dismiss
    @State private var zoom: CGFloat = 1
    @State private var initialZoom: CGFloat = 1
    let image: CGImage

    var body: some View {
        NavigationStack {
            GeometryReader { geometry in
                ScrollView([.horizontal, .vertical]) {
                    Image(decorative: image, scale: 1)
                        .resizable()
                        .frame(width: geometry.size.width * zoom,
                               height: geometry.size.width * zoom * CGFloat(image.height) / CGFloat(image.width))
                        .simultaneousGesture(MagnificationGesture()
                            .onChanged { zoom = min(6, max(1, initialZoom * $0)) }
                            .onEnded { _ in initialZoom = zoom })
                }
            }
            .navigationTitle("Original page")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton { dismiss() } } }
        }
    }
}
