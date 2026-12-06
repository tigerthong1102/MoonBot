import CompanionCore
import SwiftUI
import UniformTypeIdentifiers

struct MobileTextImportSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var choosing = false
    @State private var selection: URL?
    @State private var preview: String?
    @State private var error: LocalizedStringKey?
    let add: (String) throws -> Void

    var body: some View {
        NavigationStack {
            Form {
                Button("Choose text file") { choosing = true }
                if let error { Text(error).foregroundStyle(.red) }
                if let preview {
                    Section("Preview") { Text(verbatim: preview) }
                    Button("Add to draft") {
                        do { try add(preview) }
                        catch { show(error) }
                    }
                } else if selection != nil {
                    ProgressView()
                }
            }
            .navigationTitle("Import text")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .fileImporter(isPresented: $choosing, allowedContentTypes: [.plainText, .commaSeparatedText, UTType(filenameExtension: "md") ?? .plainText]) { result in
                switch result {
                case .success(let url):
                    error = nil
                    preview = nil
                    selection = url
                case .failure(let failure):
                    if (failure as NSError).code != NSUserCancelledError { show(failure) }
                }
            }
            .task(id: selection) {
                guard let url = selection else { return }
                do {
                    let text = try await MobileTextDraft.read(url)
                    try Task.checkCancellation()
                    preview = text
                } catch {
                    if !Task.isCancelled { show(error) }
                }
                if !Task.isCancelled { selection = nil }
            }
        }
    }

    private func show(_ failure: Error) {
        if let problem = failure as? MobileTextDraft.Problem, problem == .tooLarge {
            error = "The file and draft together must fit within 8 KiB."
        } else {
            error = "Choose a nonempty UTF-8 .txt, .md or .csv file."
        }
    }
}
