// Modified for StartupBot.
import SwiftUI
import UIKit
import CompanionCore

struct NativeFileReviewView: View {
    let scope: NativeFileReviewScope
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var snapshot: NativeFileReviewSnapshot?
    @State private var selection = NSRange(location: 0, length: 0)
    @State private var note = ""
    @State private var pending: NativeFileReviewSend?
    @State private var attempts = 0
    @State private var loading = true
    @State private var sending = false
    @State private var failed = false
    @State private var invalid = false

    private var current: Bool { session.nativeFileReviewIsCurrent(scope) }
    private var candidate: NativeFileReviewSend? {
        guard let snapshot, selection.location != NSNotFound, selection.length <= 1000, selection.location <= snapshot.source.utf16.count - selection.length
        else { return nil }
        return snapshot.stage(start: selection.location, end: selection.location + selection.length, note: note)
    }
    private var priorAttempts: Int {
        guard let prepared = pending ?? candidate else { return attempts }
        return max(attempts, session.nativeFileReviewAttempts(prepared, scope: scope))
    }
    private var canSend: Bool {
        current && session.allowsAI && !sending && !loading && !invalid && priorAttempts < 2 && (pending != nil || candidate != nil)
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                if loading {
                    ProgressView().frame(maxWidth: .infinity)
                } else if invalid {
                    Text("Connection changed. Check the original conversation before retrying.", tableName: "NativeFileReview")
                        .foregroundStyle(.secondary)
                } else if let snapshot {
                    Text("Select text in the original file, then write a comment.", tableName: "NativeFileReview")
                        .font(CompanionType.detail).foregroundStyle(.secondary)
                    NativeReviewSelection(source: snapshot.source, selection: $selection, locked: pending != nil)
                        .frame(maxHeight: .infinity)
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.secondary.opacity(0.3)))
                    if let prepared = pending ?? candidate {
                        Text(verbatim: prepared.quote)
                            .font(CompanionType.detail)
                            .lineLimit(3)
                            .padding(8)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
                    }
                    Text("Your comment", tableName: "NativeFileReview").font(CompanionType.detail.weight(.semibold))
                    TextEditor(text: $note)
                        .frame(minHeight: 65, maxHeight: 110)
                        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.secondary.opacity(0.3)))
                        .disabled(pending != nil)
                    if !session.allowsAI {
                        Text("Allow AI sharing in Privacy first.", tableName: "NativeFileReview").font(CompanionType.detail)
                    }
                    if failed || priorAttempts > 0 && !sending {
                        Text("Review not confirmed. Check the conversation before retrying.", tableName: "NativeFileReview")
                            .foregroundStyle(.red).font(CompanionType.detail)
                    }
                    Button {
                        guard canSend, let prepared = pending ?? candidate else { return }
                        pending = prepared
                        attempts = priorAttempts + 1
                        failed = false
                        sending = true
                        Task {
                            let accepted = await session.sendNativeFileReview(prepared, scope: scope)
                            sending = false
                            if accepted { dismiss() }
                            else { failed = true }
                        }
                    } label: {
                        HStack {
                            if sending { ProgressView().controlSize(.small) }
                            if pending == nil && priorAttempts == 0 { Text("Send review to AI", tableName: "NativeFileReview") }
                            else { Text("Retry same review", tableName: "NativeFileReview") }
                        }.frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(!canSend)
                } else {
                    Text("This file cannot be reviewed. Open a linked Markdown or text file from an updated computer.", tableName: "NativeFileReview")
                }
                Spacer(minLength: 0)
            }
            .padding()
            .navigationTitle(Text("Review file", tableName: "NativeFileReview"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { SheetCloseButton { dismiss() }.disabled(sending) } }
        }
        .interactiveDismissDisabled(sending)
        .task {
            snapshot = await session.loadNativeFileReview(scope)
            invalid = !current
            loading = false
        }
        .onChange(of: current) { _, allowed in
            if !allowed {
                snapshot = nil; note = ""; pending = nil; selection = .init(location: 0, length: 0); invalid = true; loading = false
            }
        }
    }
}

private struct NativeReviewSelection: UIViewRepresentable {
    let source: String
    @Binding var selection: NSRange
    let locked: Bool
    func makeCoordinator() -> Coordinator { Coordinator(selection: $selection, source: source) }
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.font = UIFont.preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.text = source
        view.delegate = context.coordinator
        view.accessibilityLabel = String(localized: "Select text in the original file, then write a comment.", table: "NativeFileReview")
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.selection = $selection
        context.coordinator.source = source
        if !view.text.utf16.elementsEqual(source.utf16) { view.text = source }
        view.isUserInteractionEnabled = !locked && view.text.utf16.elementsEqual(source.utf16)
    }
    final class Coordinator: NSObject, UITextViewDelegate {
        var selection: Binding<NSRange>
        var source: String
        init(selection: Binding<NSRange>, source: String) { self.selection = selection; self.source = source }
        func textViewDidChangeSelection(_ textView: UITextView) {
            selection.wrappedValue = textView.text.utf16.elementsEqual(source.utf16)
                ? textView.selectedRange : NSRange(location: 0, length: 0)
        }
    }
}
