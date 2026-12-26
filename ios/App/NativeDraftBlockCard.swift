// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import CompanionCore

struct NativeDraftBlockCard: View {
    let block: DraftBlockCardData
    let canEdit: Bool
    let useText: ((String) -> Void)?
    let save: (String) async throws -> DraftBlockSaveReceipt
    @State private var edit: DraftBlockEditState
    @State private var saving = false
    @State private var failed = false
    @State private var copied = false

    init(block: DraftBlockCardData, canEdit: Bool, useText: ((String) -> Void)?, save: @escaping (String) async throws -> DraftBlockSaveReceipt) {
        self.block = block
        self.canEdit = canEdit
        self.useText = useText
        self.save = save
        _edit = State(initialValue: DraftBlockEditState(block.text, editedAt: block.editedAt))
    }

    private var text: String { edit.text }
    private var valid: Bool { DraftBlockCardData.accepts(text) }
    private var changed: Bool { text != edit.saved }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                if let title = block.title, !title.isEmpty {
                    Text(verbatim: title).font(.headline)
                } else {
                    Text("draft_block_title", tableName: "DraftBlock").font(.headline)
                }
                Spacer()
                if edit.editedAt != nil {
                    Text("draft_block_edited", tableName: "DraftBlock").font(.caption).foregroundStyle(.secondary)
                }
            }
            if canEdit {
                TextEditor(text: $edit.text)
                    .frame(minHeight: 110, maxHeight: 240)
                    .accessibilityLabel(Text("draft_block_title", tableName: "DraftBlock"))
                    .accessibilityIdentifier("native-draft-block-text")
                    .disabled(saving)
            } else {
                Text(verbatim: edit.saved).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if canEdit && changed {
                HStack {
                    Button("Save") {
                        let submitted = text
                        let baseline = edit
                        edit.beginSave()
                        saving = true
                        failed = false
                        Task {
                            defer { saving = false }
                            do {
                                let result = try await save(submitted)
                                if result.ok {
                                    if let authoritative = result.draftBlock, authoritative.botId == block.botId {
                                        edit.confirm(submitted: submitted, receipt: authoritative)
                                    } else if result.draftBlock == nil {
                                        edit.confirmLegacy(submitted: submitted, baseline: baseline)
                                    }
                                }
                                failed = !result.ok
                            }
                            catch is CancellationError {}
                            catch { failed = true }
                        }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(!valid || saving)
                    .accessibilityIdentifier("native-draft-block-save")
                    Button("Cancel") {
                        edit.cancel()
                        failed = false
                    }
                    .disabled(saving)
                    if saving { ProgressView().controlSize(.small) }
                }
            }
            ViewThatFits(in: .horizontal) {
                HStack { copyButton; insertButton }
                VStack(alignment: .leading) { copyButton; insertButton }
            }
            if failed {
                Text("draft_block_save_failed", tableName: "DraftBlock").font(.caption).foregroundStyle(.red)
            }
        }
        .padding(12)
        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 16))
        .onChange(of: block) { _, next in edit.observe(next.text, editedAt: next.editedAt) }
        .onChange(of: text) { _, _ in copied = false }
        .accessibilityIdentifier("native-draft-block")
    }

    private var copyButton: some View {
        Button(copied ? LocalizedStringKey("Copied") : LocalizedStringKey("Copy")) {
            PlatformBridge.copyToPasteboard(canEdit ? text : edit.saved)
            copied = true
        }
        .buttonStyle(.bordered)
    }

    @ViewBuilder private var insertButton: some View {
        if canEdit, let useText {
            Button {
                useText(text)
            } label: {
                Text("draft_block_use", tableName: "DraftBlock")
            }
            .buttonStyle(.bordered)
            .disabled(!valid || saving)
            .accessibilityIdentifier("native-draft-block-use")
        }
    }
}
