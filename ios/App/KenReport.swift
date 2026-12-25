import CompanionCore
import SwiftUI
import UIKit

struct KenReference: View {
    let title: LocalizedStringKey
    let value: String

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).font(.caption.bold()).foregroundStyle(.secondary)
                .textCase(.uppercase).tracking(0.5).accessibilityAddTraits(.isHeader)
            Text(verbatim: value).font(.callout).lineSpacing(3).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct KenReading: View {
    let source: String
    @State private var copied = false
    @ScaledMetric(relativeTo: .subheadline) private var headerWidth = 60

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(KenParagraph.read(source).enumerated()), id: \.offset) { _, part in
                if part.rows.isEmpty {
                    paragraph(part)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    ViewThatFits(in: .horizontal) {
                        table(part.rows, compact: false)
                        ScrollView(.horizontal) {
                            table(part.rows, compact: true)
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                }
            }
            Button {
                PlatformBridge.copyToPasteboard(source)
                copied = true
            } label: {
                Label(copied ? "Copied" : "Copy All", systemImage: copied ? "checkmark" : "doc.on.doc")
                    .font(.footnote.weight(.medium)).frame(minHeight: 44)
            }.buttonStyle(.borderless)
        }
        .onChange(of: source) { copied = false }
        .textSelection(.enabled)
    }

    private func table(_ rows: [[String]], compact: Bool) -> some View {
        Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
            ForEach(rows.indices, id: \.self) { i in
                GridRow {
                    ForEach(rows[i].indices, id: \.self) { j in
                        Text(verbatim: rows[i][j])
                            .fontWeight(i == 0 || j == 0 ? .semibold : .regular)
                            .fixedSize(horizontal: i != 0, vertical: true)
                            .frame(width: compact && i == 0 ? headerWidth : nil, alignment: .leading)
                            .padding(.horizontal, compact ? 5 : 8)
                            .padding(.vertical, 8)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                    }
                }
                .background(i == 0 ? Color.accentColor.opacity(0.10) : Color.secondary.opacity(i.isMultiple(of: 2) ? 0.06 : 0))
            }
        }
        .font(.subheadline.monospacedDigit())
        .fixedSize()
    }

    @ViewBuilder
    private func paragraph(_ part: KenParagraph) -> some View {
        let label = KenFormula(part.label)
        let line = label.appending(KenFormula(part.body))
        if line.display == line.source {
            (Text(verbatim: part.label).bold() + Text(verbatim: part.body))
                .font(.callout)
                .lineSpacing(3)
        } else {
            FormulaParagraph(line: line, labelLength: label.display.utf16.count)
        }
    }
}

final class KenFormulaTextView: UITextView, UITextDragDelegate {
    var formula: KenFormula? {
        didSet { textDragDelegate = self }
    }

    func textDraggableView(_ textDraggableView: UIView & UITextDraggable, itemsForDrag dragRequest: UITextDragRequest) -> [UIDragItem] {
        guard let original = dragText(in: dragRequest.dragRange), !original.isEmpty else { return [] }
        return [UIDragItem(itemProvider: NSItemProvider(object: original as NSString))]
    }

    func dragText(in range: UITextRange) -> String? {
        let start = offset(from: beginningOfDocument, to: range.start)
        let length = offset(from: range.start, to: range.end)
        return formula?.original(in: NSRange(location: start, length: length))
    }

    override func copy(_ sender: Any?) {
        guard let selection = formula?.original(in: selectedRange), !selection.isEmpty else { return }
        PlatformBridge.copyToPasteboard(selection)
    }
}

private struct FormulaParagraph: UIViewRepresentable {
    let line: KenFormula
    let labelLength: Int

    func makeUIView(context: Context) -> KenFormulaTextView {
        let view = KenFormulaTextView()
        view.backgroundColor = .clear
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }

    func updateUIView(_ view: KenFormulaTextView, context: Context) {
        let font = UIFont.preferredFont(forTextStyle: .callout, compatibleWith: view.traitCollection)
        let style = NSMutableParagraphStyle()
        style.lineSpacing = 3
        let text = NSMutableAttributedString(string: line.display, attributes: [
            .font: font, .foregroundColor: UIColor.label, .paragraphStyle: style
        ])
        if labelLength > 0, let bold = font.fontDescriptor.withSymbolicTraits(.traitBold) {
            text.addAttribute(.font, value: UIFont(descriptor: bold, size: font.pointSize), range: NSRange(location: 0, length: labelLength))
        }
        view.formula = line
        view.accessibilityLabel = line.source
        if view.attributedText != text { view.attributedText = text }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: KenFormulaTextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite else { return nil }
        return uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
    }
}

struct KenReport: View {
    let position: Int
    let title: LocalizedStringKey
    let answer: PlanTeamReview.Answer
    let latest: Bool

    var body: some View {
        if latest {
            VStack(alignment: .leading, spacing: 12) {
                heading
                content
            }.padding(.vertical, 6)
        } else {
            DisclosureGroup {
                content.padding(.vertical, 10)
            } label: { heading }
        }
    }

    private var heading: some View {
        HStack(spacing: 10) {
            Text(verbatim: String(format: "%02d", position))
                .font(.caption.bold().monospacedDigit())
                .foregroundStyle(latest ? Color.accentColor : Color.secondary)
                .padding(7)
                .background((latest ? Color.accentColor : Color.secondary).opacity(0.10), in: RoundedRectangle(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 3) {
                if let name = answer.department {
                    Text(verbatim: name).font(.headline)
                } else {
                    Text(title, tableName: "StartupBotMobile")
                        .font(.subheadline.bold()).textCase(.uppercase).tracking(0.6)
                }
                if let model = answer.usedModel {
                    Text(verbatim: model).font(.caption).foregroundStyle(.secondary)
                }
            }
            .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 4)
        }
    }

    private var content: some View {
        KenReading(source: answer.text)
    }
}
