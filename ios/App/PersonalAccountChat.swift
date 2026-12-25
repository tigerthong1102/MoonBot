import CompanionCore

extension Chat {
    var personalOpenAI: Bool {
        guard case let .bot(bot) = self else { return false }
        return bot.currentTaskModelSelection.instanceId == "openai-personal"
    }
}
