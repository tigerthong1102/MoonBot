import Foundation

/// Session-local option positions only. A restored form still requires an explicit submission.
public struct QuestionSelections: Sendable {
    public struct Key: Hashable, Sendable {
        let revision: UUID
        let thread: String
        let message: String
        let at: Double
        public init(revision: UUID, thread: String, message: String, at: Double) {
            self.revision = revision
            self.thread = thread
            self.message = message
            self.at = at
        }
    }
    private struct Entry: Sendable {
        let id: String
        let request: QuestionRequestCardData
        let options: [[Int]]
    }
    private var entries: [Key: Entry] = [:]
    private var order: [Key] = []
    public init() {}

    public mutating func clear(_ key: Key) {
        entries[key] = nil
        order.removeAll { $0 == key }
    }

    public mutating func remember(_ form: QuestionAnswerForm, key: Key, id: String?, request: QuestionRequestCardData) {
        clear(key)
        guard let id, !id.isEmpty, request.isSupported, request.questions.count > 1 else { return }
        let picks = request.questions.enumerated().map { index, question in
            question.options.indices.filter { form.selected[index]?.contains(question.options[$0].label) == true }
        }
        guard picks.contains(where: { !$0.isEmpty }) else { return }
        if order.count >= 32, let first = order.first { clear(first) }
        entries[key] = Entry(id: id, request: request, options: picks)
        order.append(key)
    }

    public mutating func restored(key: Key, id: String?, request: QuestionRequestCardData) -> QuestionAnswerForm {
        var form = QuestionAnswerForm()
        guard let entry = entries[key], entry.id == id, entry.request == request else {
            clear(key)
            return form
        }
        for (index, picks) in entry.options.enumerated() {
            for position in picks {
                form.choose(request.questions[index].options[position].label, at: index, in: request)
            }
        }
        return form
    }
}
