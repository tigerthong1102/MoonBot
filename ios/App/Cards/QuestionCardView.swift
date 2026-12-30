// Modified for StartupBot.
import SwiftUI
import CompanionCore

struct StructuredQuestionCardView: View {
    let chat: Chat
    let card: OptionCard
    let request: QuestionRequestCardData
    let key: QuestionSelections.Key
    let disclosure: Text
    @EnvironmentObject private var session: Session
    @State private var form = QuestionAnswerForm()
    @State private var answering = false
    @State private var sent = false
    @State private var submissionGeneration = UUID()

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if request.isSupported {
                ForEach(request.questions.indices, id: \.self) { index in
                    let question = request.questions[index]
                    VStack(alignment: .leading, spacing: 8) {
                        Text(verbatim: question.header ?? AppLanguage.message("Question \(index + 1)")).font(.caption).foregroundStyle(Color.primary.opacity(0.76))
                        Text(question.question).font(.body).fixedSize(horizontal: false, vertical: true)
                        ForEach(question.options, id: \.label) { option in
                            Button {
                                form.choose(option.label, at: index, in: request)
                                remember()
                            } label: {
                                HStack(alignment: .top, spacing: 8) {
                                    Image(systemName: form.selected[index]?.contains(option.label) == true ? "checkmark.circle.fill" : "circle")
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(option.label)
                                        if let detail = option.description { Text(detail).font(.caption).foregroundStyle(Color.primary.opacity(0.76)) }
                                    }
                                    Spacer(minLength: 0)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.vertical, 8)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(option.label)
                            .accessibilityValue(form.selected[index]?.contains(option.label) == true ? "Selected" : "Not selected")
                        }
                        if question.allowsCustom {
                            TextField("Other answer", text: Binding(
                                get: { form.custom[index] ?? "" },
                                set: {
                                    form.setCustom($0, at: index, in: request)
                                    remember()
                                }
                            ), axis: .vertical)
                            .textFieldStyle(.roundedBorder)
                            .lineLimit(1...5)
                            .accessibilityIdentifier("question-custom-\(index)")
                            if (form.custom[index]?.utf16.count ?? 0) > 2_000 {
                                Text("Keep this answer under 2,000 characters.").font(.caption).foregroundStyle(.red)
                            }
                        }
                    }
                    .disabled(answering || sent)
                }
                let revision = session.clientRevision
                let needsConsent = !session.allowsAI
                if needsConsent && !sent {
                    disclosure
                        .font(CompanionType.detail)
                        .foregroundStyle(Color.primary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Button {
                    guard revision == session.clientRevision, !answering, !sent else { return }
                    if needsConsent { session.allowAI(true, for: revision) }
                    guard session.allowsAI else { return }
                    session.questionSelections.clear(key)
                    answering = true
                    let generation = submissionGeneration
                    Task { [form, chat, card] in
                        guard submissionGeneration == generation else { return }
                        let accepted = await session.answerQuestions(chat: chat, card: card, form: form, expectedRevision: revision)
                        guard submissionGeneration == generation else { return }
                        answering = false
                        if accepted { sent = true }
                    }
                } label: {
                    if sent { Text("Answer sent") }
                    else if needsConsent { ProductPrivacyCopy.allowAndSend }
                    else { Text("Send answers") }
                }
                .buttonStyle(.borderedProminent)
                .tint(ComputerHelp.buttonBlue)
                .foregroundStyle(.white)
                .disabled(answering || sent || form.answer(in: request) == nil)
                .accessibilityIdentifier("question-submit")
            } else {
                Text("This question format is not supported. Open it on your computer.").foregroundStyle(.secondary)
            }
        }
        .onChange(of: key, initial: true) { restore() }
        .onChange(of: card.requestId) { restore() }
        .onChange(of: request) { restore() }
    }

    private func remember() {
        guard !answering, !sent, card.isPending else { return }
        session.questionSelections.remember(form, key: key, id: card.requestId, request: request)
    }

    private func restore() {
        submissionGeneration = UUID()
        form = session.questionSelections.restored(key: key, id: card.requestId, request: request)
        answering = false
        sent = false
    }
}
