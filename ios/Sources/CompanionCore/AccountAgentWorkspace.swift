import Foundation

/// The phone's native account workspace is intentionally distinct from a
/// paired computer's fleet. Unsupported or unknown contracts fail closed.
public struct AccountAgentRoster: Decodable, Sendable {
    public let contractVersion: Int
    public let bots: [Bot]
    public let separateAgentCreation: Bool
    public let groupConversationSupported: Bool
    public let groupResponderModes: [String]
    public let legacyFleetGroups: Bool
    public let durableGroupTurnState: Bool?
    public let groupConsentVersion: String?
    public let groupConsentScope: String?

    public var supported: Bool { contractVersion == 1 && !legacyFleetGroups }
    public var supportsGroups: Bool { supported && groupConversationSupported && groupResponderModes == ["member"] && durableGroupTurnState == true && AccountWorkspaceContract.supportsConsent(version: groupConsentVersion, scope: groupConsentScope) }
}

public struct AccountGroupDescriptor: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let createdAt: Double
    public let memberIds: [String]
    public let threadId: String
    public let defaultResponder: GroupResponder
    public let conversationSupported: Bool
    public let responderModes: [String]
    public let durableGroupTurnState: Bool?
    public let groupConsentVersion: String?
    public let groupConsentScope: String?
    public let busy: Bool
    public let busyBotId: String?
    /// New gateway field: only an authoritative active turn may be stopped.
    public let mobileTurnId: String?

    public var supported: Bool {
        AccountWorkspaceContract.validID(id) && AccountWorkspaceContract.validID(threadId) &&
        AccountWorkspaceContract.validName(name) != nil && conversationSupported && responderModes == ["member"] && durableGroupTurnState == true && AccountWorkspaceContract.supportsConsent(version: groupConsentVersion, scope: groupConsentScope) &&
        (2...12).contains(memberIds.count) && Set(memberIds).count == memberIds.count &&
        memberIds.allSatisfy(AccountWorkspaceContract.validID) && defaultResponder.kind == "member" &&
        defaultResponder.botId.map(memberIds.contains) == true && busyBotId.map(memberIds.contains) != false &&
        mobileTurnId.map(AccountWorkspaceContract.validID) != false
    }
}

public struct AccountGroupRoster: Decodable, Sendable {
    public let contractVersion: Int
    public let groups: [AccountGroupDescriptor]
    public let conversationSupported: Bool
    public let responderModes: [String]
    public let legacyFleetGroups: Bool
    public let durableGroupTurnState: Bool?
    public let groupConsentVersion: String?
    public let groupConsentScope: String?
    public var supported: Bool {
        contractVersion == 1 && !legacyFleetGroups && conversationSupported && responderModes == ["member"] && durableGroupTurnState == true && AccountWorkspaceContract.supportsConsent(version: groupConsentVersion, scope: groupConsentScope) &&
        groups.allSatisfy(\.supported) && Set(groups.map(\.id)).count == groups.count
    }
}

public struct AccountGroupPage: Decodable, Sendable {
    public let group: AccountGroupDescriptor
    public let messages: [Message]
    public let activeLeafId: String?
    public let hasMore: Bool
    /// Optional authenticated ledger state on group user rows. An absent or
    /// unknown value is deliberately not a durable receipt, even when the live
    /// in-memory gateway no longer reports a busy turn.
    public let userTurnStates: [String: String]

    private enum CodingKeys: String, CodingKey { case group, messages, activeLeafId, hasMore }
    private struct Wire: Decodable {
        let message: Message
        let mobileTurnState: String?
        private enum CodingKeys: String, CodingKey { case mobileTurnState }
        init(from decoder: Decoder) throws {
            message = try Message(from: decoder)
            let values = try decoder.container(keyedBy: CodingKeys.self)
            mobileTurnState = try? values.decodeIfPresent(String.self, forKey: .mobileTurnState)
        }
    }
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        group = try values.decode(AccountGroupDescriptor.self, forKey: .group)
        activeLeafId = try values.decodeIfPresent(String.self, forKey: .activeLeafId)
        hasMore = try values.decode(Bool.self, forKey: .hasMore)
        let rows = try values.decode([Wire].self, forKey: .messages)
        let decoded = rows.map(\.message)
        guard Set(decoded.map(\.id)).count == decoded.count else {
            throw DecodingError.dataCorruptedError(forKey: .messages, in: values, debugDescription: "Duplicate group message identity")
        }
        messages = decoded
        userTurnStates = Dictionary(uniqueKeysWithValues: rows.compactMap { row -> (String, String)? in
            guard row.message.role == .user, let state = row.mobileTurnState else { return nil }
            return (row.message.id, state)
        })
    }

    public func isTerminalUserTurn(_ id: String) -> Bool {
        ["complete", "limited", "stopped", "interrupted"].contains(userTurnStates[id] ?? "")
    }
}

public struct AccountAgentCreateReceipt: Decodable, Sendable { public let bot: Bot }
public struct AccountGroupCreateReceipt: Decodable, Sendable { public let group: AccountGroupDescriptor }
/// Versioned consent belongs to one group in the authenticated gateway session.
/// Revision is a compare-and-swap token, not a new permission or credential.
public struct AccountGroupConsentReceipt: Decodable, Sendable, Equatable {
    public let account: String
    public let groupId: String
    public let version: String
    public let revision: String
    public let accepted: Bool
    public let grantId: String?

    public func valid(for account: String, groupID: String) -> Bool {
        !account.isEmpty && self.account == account &&
        AccountWorkspaceContract.validID(groupID) && groupId == groupID &&
        version == AccountWorkspaceContract.groupConsentVersion &&
        AccountWorkspaceContract.validID(revision) &&
        (accepted ? grantId.map(AccountWorkspaceContract.validID) == true : grantId == nil)
    }
}
public struct AccountGroupSendReceipt: Decodable, Sendable { public let ok: Bool; public let threadId: String }
public struct AccountGroupStopReceipt: Decodable, Sendable { public let ok: Bool }

public enum AccountWorkspaceContract {
    public static let groupConsentVersion = "group-managed-ai-v2"
    static func supportsConsent(version: String?, scope: String?) -> Bool {
        version == groupConsentVersion && scope == "group"
    }
    public static func validID(_ value: String) -> Bool {
        guard let uuid = UUID(uuidString: value) else { return false }
        return uuid.uuidString.lowercased() == value
    }
    /// Mirrors the gateway's trimmed, <=80 Unicode UTF-16 code-unit name and
    /// control / directional-override rejection. No interpolation into paths.
    public static func validName(_ value: String) -> String? {
        let name = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...80).contains(name.utf16.count), !name.unicodeScalars.contains(where: { scalar in
            scalar.properties.generalCategory == .control || (0x202a...0x202e).contains(scalar.value) ||
                (0x2066...0x2069).contains(scalar.value)
        }) else { return nil }
        return name
    }
    public static func validText(_ value: String) -> Bool {
        !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && value.utf8.count <= 8192
    }
}
