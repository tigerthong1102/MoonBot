import CompanionCore
import SwiftUI
import UIKit

private struct SourceSelection: UIViewRepresentable {
    let text: String
    @Binding var range: NSRange
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: SourceSelection
        init(_ parent: SourceSelection) { self.parent = parent }
        func textViewDidChangeSelection(_ textView: UITextView) { parent.range = textView.selectedRange }
    }
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.text = text
        view.delegate = context.coordinator
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.parent = self
        if view.text != text { view.text = text }
    }
}

private struct CitationText: UIViewRepresentable {
    let content: String
    let range: NSRange

    func makeUIView(context: Context) -> UILabel {
        let label = UILabel()
        label.numberOfLines = 0
        label.adjustsFontForContentSizeCategory = true
        return label
    }

    func updateUIView(_ label: UILabel, context: Context) {
        let body = UIFont.preferredFont(forTextStyle: .body)
        let text = NSMutableAttributedString(string: content, attributes: [.font: body])
        text.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: range)
        label.attributedText = text
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UILabel, context: Context) -> CGSize? {
        guard let width = proposal.width else { return nil }
        return uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
    }
}

struct NativeExcerptsView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    let connectionID: String
    let thread: String
    let messages: [Message]
    @State private var account: CompanionClient.MobileHistoryScope?
    @State private var list: CompanionClient.ExcerptList?
    @State private var prepared: CompanionClient.ExcerptSource?
    @State private var unavailableTurns: Set<String> = []
    @State private var originTurn = ""
    @State private var originPart = ""
    @State private var selection = NSRange(location: 0, length: 0)
    @State private var citation: CompanionClient.Citation?
    @State private var deletion: CompanionClient.Excerpt?
    @State private var failed = false
    @State private var operation: Task<Void, Never>?

    private func clear() {
        selection = NSRange(location: 0, length: 0)
        list = nil
        prepared = nil
        deletion = nil
        citation = nil
        account = nil
    }

    private func reload(revalidate: Bool = false) async throws {
        if !revalidate { clear() }
        let scope = try await session.excerptRequest(connectionID: connectionID) { try await $0.mobileHistoryScope() }
        guard scope.savedExcerpts == true else { throw CancellationError() }
        if scope.account != account?.account || scope.historyGeneration != account?.historyGeneration { clear() }
        let rows = try await session.excerptRequest(connectionID: connectionID) { try await $0.excerpts(scope: scope) }
        if !rows.preservesPresentation(of: list, scope: scope, previousScope: account) { clear() }
        if let displayed = prepared {
            do {
                let valid = try await session.excerptRequest(connectionID: connectionID) {
                    try await $0.revalidateExcerptSource(scope: scope, thread: thread, turn: originTurn, part: originPart, displayed: displayed)
                }
                if !valid { throw CancellationError() }
            } catch {
                unavailableTurns.insert(originTurn)
                clear()
                throw error
            }
        }
        account = scope
        list = rows
    }

    private func run(_ action: @escaping @MainActor () async throws -> Void) {
        guard operation == nil else { return }
        failed = false
        operation = Task { @MainActor in
            defer { operation = nil }
            do { try await action() }
            catch {
                guard !Task.isCancelled else { return }
                failed = true
                try? await reload()
            }
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if failed {
                    Text("Could not confirm this action. Refresh and check the source before trying again.")
                    Button("Refresh excerpts") { run { try await reload() } }
                }
                if let account, let list {
                    if let deletion {
                        Text(verbatim: deletion.quote)
                        Button("Confirm deletion of this saved excerpt", role: .destructive) {
                            run {
                                try await session.excerptRequest(connectionID: connectionID) {
                                    try await $0.forgetExcerpt(scope: account, id: deletion.id, revision: list.revision)
                                }
                                try await reload()
                            }
                        }
                        Button("Cancel") { self.deletion = nil }
                    } else if let citation {
                        Text(verbatim: citation.quote).bold()
                        if let range = MobileExcerptSelection.citationRange(in: citation.content, start: citation.start, end: citation.end, quote: citation.quote) {
                            CitationText(content: citation.content, range: range)
                        }
                        Button("Back to excerpts") { self.citation = nil }
                    } else if let prepared {
                        Text("Select up to 2,000 UTF-16 units of source text to save.")
                        SourceSelection(text: prepared.content, range: $selection).frame(minHeight: 220)
                        if let selected = MobileExcerptSelection.text(in: prepared.content, range: selection) {
                            Text(verbatim: selected)
                            Button("Save selected excerpt") {
                                let range = selection
                                run {
                                    try await session.excerptRequest(connectionID: connectionID) {
                                        try await $0.saveExcerpt(scope: account, thread: thread, turn: originTurn, part: originPart,
                                                                 source: prepared, range: range)
                                    }
                                    try await reload()
                                }
                            }
                        }
                        Button("Cancel") { self.prepared = nil }
                    } else {
                        ForEach(list.items) { item in
                            Section {
                                Text(verbatim: item.quote)
                                Button("View source") { run {
                                    let source = try await session.excerptRequest(connectionID: connectionID) { try await $0.citation(scope: account, id: item.id) }
                                    guard MobileExcerptSelection.citationRange(in: source.content, start: source.start, end: source.end, quote: source.quote) != nil else { throw CancellationError() }
                                    citation = source
                                } }
                                Button("Delete excerpt", role: .destructive) { deletion = item }
                            } header: { Text(verbatim: item.title) }
                        }
                        Section("Choose a message from this conversation") {
                            ForEach(messages.filter { $0.historyGeneration == account.historyGeneration && $0.kind == .text && $0.text?.isEmpty == false }) { message in
                                let prompt = message.role == .user
                                if let turn = prompt ? message.id : message.parentId, !unavailableTurns.contains(turn) {
                                    Button {
                                        run {
                                            originTurn = turn
                                            originPart = prompt ? "prompt" : "answer"
                                            selection = NSRange(location: 0, length: 0)
                                            let result = try await session.excerptRequest(connectionID: connectionID) {
                                                try await $0.excerptSource(scope: account, thread: thread, turn: turn, part: originPart)
                                            }
                                            guard result.content.utf16.elementsEqual((message.text ?? "").utf16) else { throw CancellationError() }
                                            prepared = result
                                        }
                                    } label: { Text(verbatim: message.text ?? "").lineLimit(2) }
                                }
                            }
                        }
                    }
                }
            }
            .disabled(operation != nil)
            .navigationTitle("Saved excerpts")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
            .task {
                do { try await reload() } catch { clear(); failed = true }
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(15)) } catch { break }
                    if operation == nil {
                        run {
                            do { try await reload(revalidate: true) }
                            catch { clear(); throw error }
                        }
                    }
                }
            }
            .onDisappear { operation?.cancel() }
        }
    }
}
