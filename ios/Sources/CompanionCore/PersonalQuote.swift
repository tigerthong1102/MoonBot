import Foundation

public struct PersonalQuote: Decodable {
    public static let notice = "GPT-4o mini will receive this message and up to four recent exchanges. OpenAI bills your key, up to $0.020122 per send. StartupBot credits stay unchanged. Standard rate through Jan 11, 2027 UTC. Usage may remain pending."
    struct Tariff: Decodable { let id: String; let expiresAt, validFrom: Int64 }
    let model, provider, payer, confirmation, context, billing: String
    let reservedMicros: Int
    let tariff: Tariff

    func matches(_ selected: String) -> Bool {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        return model == "gpt-4o-mini-2024-07-18" && model == selected && provider == "openai-direct" && payer == "personal"
            && context == "current-and-up-to-four-recent-turns" && billing == "requires-reconciliation"
            && tariff.id == "standard-4om-v1" && tariff.validFrom <= now && tariff.expiresAt > now
            && reservedMicros == 20122 && confirmation.utf8.count == 64 && confirmation.allSatisfy(\.isHexDigit)
    }
}

struct PersonalReceipt: Decodable {
    let ok: Bool
    let threadId, id, model, provider, payer: String
}
