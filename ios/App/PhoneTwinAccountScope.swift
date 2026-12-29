import Foundation
import CryptoKit
import CompanionCore

/// The gateway returns the stable mobile account ID only after authentication, bound to issuer and account.
struct PhoneTwinOwner: Hashable {
    let directoryKey: String

    init?(connection: Connection) {
        guard connection.id.range(of: "^mobile-[a-f0-9]{64}$", options: .regularExpression) != nil,
              let environment = connection.serverEnvironmentId,
              environment.hasPrefix("startupbot-mobile:"),
              let issuer = URL(string: String(environment.dropFirst("startupbot-mobile:".count))),
              let endpoint = connection.baseURL,
              Self.origin(issuer) != nil, Self.origin(issuer) == Self.origin(endpoint) else { return nil }
        directoryKey = SHA256.hash(data: Data(("phone-twin-account-v1\0" + environment + "\0" + connection.id).utf8))
            .map { String(format: "%02x", $0) }.joined()
    }

    private static func origin(_ url: URL) -> String? {
        guard url.scheme == "https", let host = url.host, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, url.path.isEmpty || url.path == "/" else { return nil }
        return host.lowercased() + ":" + String(url.port ?? 443)
    }

    func database(in applicationSupport: URL) throws -> URL {
        var folder = applicationSupport.appendingPathComponent("PhoneTwin/accounts/" + directoryKey, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                               attributes: [.protectionKey: FileProtectionType.complete])
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try folder.setResourceValues(flags)
        return folder.appendingPathComponent("chat.sqlite")
    }

    nonisolated func chatReferences(_ question: String, chief: Bool) throws -> [DeviceSource] {
        let root = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
        let path = root.appendingPathComponent("PhoneTwin/accounts/" + directoryKey + "/chat.sqlite").path
        guard FileManager.default.fileExists(atPath: path) else { return [] }
        return try PhoneTwinChat(path: path).references(for: question, scope: chief ? "ken" : "personal")
    }

    static func hasUnassignedLegacyData(in applicationSupport: URL) -> Bool {
        // Metadata check only; never open, export, migrate or delete this unassigned database.
        FileManager.default.fileExists(atPath:
            applicationSupport.appendingPathComponent("PhoneTwin/chat.sqlite").path)
    }
}

struct PhoneTwinScope: Hashable {
    let owner: PhoneTwinOwner
    let clientRevision: UUID
}

struct LinkedAIComputer: Equatable {
    let computer: Connection
    let scope: PhoneTwinScope
    let liveRevision: UUID

    private static func storageKey(_ machine: Connection) -> String? {
        guard let id = machine.localPairingId, UUID(uuidString: id) != nil else { return nil }
        return "startupbot.pairedAI." + id
    }

    static func binding(_ machine: Connection, owner: PhoneTwinOwner) -> String? {
        guard let key = storageKey(machine), let endpoint = machine.activeEndpoint,
              endpoint.protectsCredentials, machine.allowsEndpoint(endpoint),
              let origin = machine.baseURL, origin.scheme == "https",
              machine.serverEnvironmentId?.hasPrefix("startupbot-mobile:") != true,
              !machine.id.isEmpty else { return nil }
        let identity: String
        if let environment = machine.serverEnvironmentId {
            guard !environment.isEmpty, machine.companionDeviceId == nil,
                  machine.canAdminister else { return nil }
            identity = "server:" + environment
        } else {
            guard let device = machine.companionDeviceId, !device.isEmpty else { return nil }
            identity = "device:" + device
        }
        let parts = [owner.directoryKey, machine.id, key, origin.absoluteString, identity]
        guard let data = try? JSONEncoder().encode(parts) else { return nil }
        let fingerprint = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        return owner.directoryKey + "." + fingerprint
    }

    static func remember(_ machine: Connection, for owner: PhoneTwinOwner) {
        guard let key = storageKey(machine), let value = binding(machine, owner: owner) else { return }
        try? OpenMausSharedKeychain.save(value, for: key)
    }

    static func forget(_ machine: Connection) {
        if let key = storageKey(machine) { _ = OpenMausSharedKeychain.remove(key) }
    }

    static func unlink(_ connection: Connection, from machines: [Connection],
                       read: (String) throws -> String? = { try OpenMausSharedKeychain.token(for: $0) },
                       remove: (Connection) -> Void = { forget($0) }) {
        guard let owner = PhoneTwinOwner(connection: connection) else {
            remove(connection)
            return
        }
        for machine in machines {
            guard let key = storageKey(machine), let link = try? read(key),
                  link.hasPrefix(owner.directoryKey + ".") else { continue }
            remove(machine)
        }
    }

    static func unique(_ machines: [Connection], owner: PhoneTwinOwner,
                       read: (String) throws -> String? = { try OpenMausSharedKeychain.token(for: $0) }) throws -> Connection? {
        let matching = try machines.filter { machine in
            guard let key = storageKey(machine), let value = binding(machine, owner: owner) else { return false }
            return try read(key) == value
        }
        return matching.count == 1 ? matching.first : nil
    }

    static func available(_ snapshot: ProviderDiagnostics, now: Double = Date.now.timeIntervalSince1970 * 1_000) -> Bool {
        let fresh = (now - 900_000)...(now + 5_000)
        guard fresh.contains(snapshot.cachedAt) else { return false }
        return snapshot.providers.contains { provider in
            guard provider.healthState == .available, let checked = provider.healthAt else { return false }
            return checked <= snapshot.cachedAt && fresh.contains(checked)
        }
    }

    func verifiedRotation(for saved: Connection) -> CandidateRotation? {
        guard saved == computer, let route = saved.activeEndpoint,
              Self.binding(saved, owner: scope.owner) != nil else { return nil }
        return CandidateRotation(endpoints: [route] + saved.orderedEndpoints)
    }

    func isCurrent(account: PhoneTwinScope?, revision: UUID, computers: [Connection]) -> Bool {
        account == scope && revision == liveRevision && computers.contains(computer)
    }
}

extension Session {
    var liveAIAccount: PhoneTwinScope? {
        guard accountWorkspaceScope != nil, !state.planOnly else { return nil }
        return phoneTwinScope
    }

    func linkedAIComputer(for scope: PhoneTwinScope) async -> LinkedAIComputer? {
        guard liveAIAccount == scope, !Task.isCancelled,
              let computer = try? LinkedAIComputer.unique(connections, owner: scope.owner),
              let credential = try? Keychain.token(for: computer.id), !credential.isEmpty,
              !credential.hasPrefix("sb_mobile_"), computer.pairedWithServer == credential.hasPrefix("omb_sess_") else { return nil }
        let match = LinkedAIComputer(computer: computer, scope: scope, liveRevision: workspaceLiveRevision)
        let paired = CompanionClient(connection: computer, token: credential, requestTimeout: 5)
        do {
            let diagnostics = try await paired.providerDiagnostics { [weak self] in
                guard await self?.isLinked(match) == true else { throw CancellationError() }
            }
            guard !Task.isCancelled, isLinked(match), LinkedAIComputer.available(diagnostics) else { return nil }
            return match
        } catch APIError.status(code: 401, message: _) {
            if !Task.isCancelled && isLinked(match) { LinkedAIComputer.forget(computer) }
        } catch {}
        return nil
    }

    func isLinked(_ match: LinkedAIComputer) -> Bool {
        match.isCurrent(account: liveAIAccount, revision: workspaceLiveRevision, computers: connections)
            && (try? LinkedAIComputer.unique(connections, owner: match.scope.owner)) == match.computer
    }
}
