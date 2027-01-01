import SwiftUI
import CompanionCore

struct ReviewShelfButton: View {
    @EnvironmentObject private var session: Session
    let connectionID: String
    let open: (Chat) -> Void
    @State private var presented = false

    var body: some View {
        Button { presented = true } label: {
            HStack {
                Label("Pinned", systemImage: "pin")
                Image(systemName: "circle.fill").font(.system(size: 3))
                Text("Notes")
            }.frame(minHeight: 44)
        }
        .sheet(isPresented: $presented) {
            ReviewShelf(connectionID: connectionID) { chat in
                presented = false
                open(chat)
            }
        }
    }
}

private struct ReviewShelf: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    let connectionID: String
    let open: (Chat) -> Void
    @State private var board: WorkspaceReview?
    @State private var busy = false
    @State private var failed = false
    @State private var draft = ""
    @State private var confirmDiscard = false
    private var edited: Bool { draft != (editing?.text ?? "") }
    @State private var editing: WorkspaceReview.Note?
    @State private var submitted: WorkspaceReview.Note?

    private var hasDraft: Bool { editing != nil || !draft.isEmpty }

    private func sync(_ change: WorkspaceReview? = nil) async {
        guard !busy, session.connection?.id == connectionID else { return }
        busy = true
        defer { busy = false }
        do {
            let result = try await session.workspaceReview(connectionID: connectionID, change: change)
            board = result
            failed = false
            if let sent = submitted {
                submitted = nil
                if let saved = result.notes.first(where: { $0.id == sent.id }) {
                    if saved == sent && draft == sent.text {
                        draft = ""
                        editing = nil
                    } else if saved == sent || editing == nil {
                        editing = sent
                    }
                }
            }
        } catch APIError.status(let code, _) where code == 401 || code == 403 {
            board = nil
            editing = nil
            submitted = nil
            draft = ""
            dismiss()
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }

    private func update(_ current: WorkspaceReview,
                        _ modify: (inout WorkspaceReview) -> Void) {
        guard !failed, !busy, current.revision == board?.revision else { return }
        var next = current
        modify(&next)
        Task { await sync(next) }
    }

    private func destination(_ pin: WorkspaceReview.Pin) -> Chat? {
        let thread = session.state.bots.first { $0.hidden != true && "bot:" + $0.id == pin.key }?.threadId
            ?? session.state.rooms.first { "group:" + $0.id == pin.key }?.threadId
        return thread.flatMap { session.state.chat(forThread: $0) }
    }

    @ViewBuilder private func pins(_ current: WorkspaceReview) -> some View {
        Section {
            Button { update(current) { $0.folded.toggle() } } label: {
                Label("Pinned", systemImage: current.folded ? "chevron.forward" : "chevron.down")
            }
            if !current.folded {
                ForEach(current.pins) { pin in
                    HStack {
                        if let chat = destination(pin) {
                            Button { open(chat) } label: { Text(verbatim: pin.label) }
                                .disabled(hasDraft)
                        } else { Text(verbatim: pin.label) }
                        Spacer()
                        Menu {
                            ForEach([-1, 1], id: \.self) { step in
                                Button { update(current) { $0 = $0.moving(pin, by: step) } } label: {
                                    Label(step < 0 ? "↑" : "↓", systemImage: step < 0 ? "arrow.up" : "arrow.down")
                                }.disabled(current.moving(pin, by: step) == current)
                            }
                            Button("Remove", role: .destructive) { update(current) { $0.pins.removeAll { $0.id == pin.id } } }
                        } label: { Label("Edit", systemImage: "ellipsis.circle").labelStyle(.iconOnly) }
                    }.buttonStyle(.borderless)
                }
            }
            let options = WorkspaceReview.choices(session.state).filter { item in
                !current.pins.contains { $0.key == item.key }
            }
            if !options.isEmpty && current.pins.count < 64 {
                Menu {
                    ForEach(options) { item in
                        Button { update(current) { $0.pins.append(item); $0.folded = false } } label: {
                            Text(verbatim: item.label)
                        }
                    }
                } label: { Label("Pinned", systemImage: "plus") }
            }
        }
    }

    @ViewBuilder private func notes(_ current: WorkspaceReview) -> some View {
        Section("Notes") {
            TextField("Notes", text: $draft, axis: .vertical).lineLimit(1...6).disabled(busy)
            let index = editing.flatMap { current.notes.firstIndex(of: $0) }
            HStack {
                Button("Save") {
                    update(current) { value in
                        var sent = editing ?? WorkspaceReview.Note(text: draft)
                        sent.text = draft
                        submitted = sent
                        if let index { value.notes[index] = sent }
                        else { value.notes.append(sent) }
                    }
                }
                .disabled(busy || failed || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.utf16.count > 2048 ||
                          (editing == nil ? current.notes.count >= 24 : index == nil))
                if hasDraft {
                    Button("Cancel") { editing = nil; draft = ""; submitted = nil }
                        .disabled(busy)
                }
                Spacer()
                Text(verbatim: "\(draft.utf16.count)/2048").font(.caption)
            }.buttonStyle(.borderless)
            if editing != nil && index == nil { Text("Failed") }
            ForEach(current.notes) { note in
                VStack(alignment: .leading) {
                    Text(verbatim: note.text).textSelection(.enabled).strikethrough(note.done)
                    HStack {
                        Button { update(current) { value in
                            if let i = value.notes.firstIndex(of: note) { value.notes[i].done.toggle() }
                        } } label: {
                            Label("Done", systemImage: note.done ? "checkmark.circle.fill" : "circle").frame(minHeight: 44)
                        }
                        .accessibilityIdentifier("review-note-completion")
                        .accessibilityAddTraits(note.done ? .isSelected : [])
                        Spacer()
                        Button { editing = note; draft = note.text } label: {
                            Label("Edit", systemImage: "pencil").labelStyle(.iconOnly)
                                .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }.disabled(hasDraft)
                        Button("Delete", role: .destructive) {
                            update(current) { $0.notes.removeAll { $0.id == note.id } }
                        }
                    }.buttonStyle(.borderless).disabled(busy || failed || editing?.id == note.id)
                }
            }
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if busy { ProgressView() }
                if failed { Text("Failed").foregroundStyle(.red) }
                if let board {
                    pins(board).disabled(busy || failed)
                    notes(board)
                }
            }
            .navigationTitle("Notes")
            .toolbar {
                Button { Task { await sync() } } label: { Label("Refresh", systemImage: "arrow.clockwise") }
                    .disabled(busy)
                SheetCloseButton {
                    if edited { confirmDiscard = true } else { dismiss() }
                }
                .disabled(busy)
                .confirmationDialog(Text("Discard unsaved changes?", tableName: "StartupBotMobile"),
                                    isPresented: $confirmDiscard, titleVisibility: .visible) {
                    Button(role: .destructive) {
                        if !busy { dismiss() }
                    } label: { Text("Discard changes", tableName: "StartupBotMobile") }
                    Button("Cancel", role: .cancel) {}
                }
            }
        }
        .interactiveDismissDisabled(busy || hasDraft)
        .task { await sync() }
        .onChange(of: phase) { _, next in
            if next == .active && !busy { Task { await sync() } }
        }
    }
}
