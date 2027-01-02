#if DEBUG && MOBILE_CHAT_FIXTURE
import Foundation
import CompanionCore

final class CompanyPreview: @unchecked Sendable {
    static let shared = CompanyPreview(arguments: ProcessInfo.processInfo.arguments)
    private let lock = NSLock()
    private let arguments: [String]
    private var companies: [[String: String]]
    private var revisions: [String: Int] = [:]
    private var details: [String: (revision: Int, registration: Any)] = [:]
    private var generation = 1
    private var interruptedRename = false
    private var pausedCompany: String?
    private var interruptedSave = false
    private var memories: [[String: Any]] = []
    private var memoryCompany: String?
    private var interruptedLists = 0

    var historyGeneration: Int {
        lock.lock()
        defer { lock.unlock() }
        return generation
    }

    init(arguments: [String]) {
        self.arguments = arguments
        let count = arguments.contains("-company-count-0") ? 0 : arguments.contains("-company-count-1") ? 1 : 3
        let second = arguments.contains("-company-duplicates") ? "Maple Studio" : "River Studio"
        let third = arguments.contains("-company-duplicates") ? "Maple Studio · #1" : "Orchard Studio"
        companies = Array([["id": "one", "name": "Maple Studio"], ["id": "two", "name": second],
                           ["id": "three", "name": third]].prefix(count))
        if arguments.contains("-company-memory") || arguments.contains("-company-memory-limit") ||
            arguments.contains("-company-refresh-conflict") || arguments.contains("-company-pause-on-save") {
            memories = [["key": UUID().uuidString.lowercased(), "revision": 1, "kind": "note", "title": "Opening hours",
                         "note": "Weekdays only", "location": "", "approved": false, "companyIds": ["one"],
                         "workIds": ["goal:one"]]]
        }
    }

    func response(to command: [String: Any]) -> (Int, String) {
        lock.lock()
        defer { lock.unlock() }
        let invalid = (400, #"{"error":"opc_invalid"}"#)
        let changed = (409, #"{"error":"opc_changed"}"#)
        let disabled = (403, #"{"error":"opc_disabled"}"#)
        func json(_ object: [String: Any]) -> (Int, String) {
            guard let data = try? JSONSerialization.data(withJSONObject: object) else { return invalid }
            return (200, String(decoding: data, as: UTF8.self))
        }
        guard command["account"] as? String == "preview", let action = command["action"] as? String else { return invalid }
        guard !arguments.contains("-company-disabled") else { return disabled }
        let profileAccess = arguments.contains("-company-review-profiles")
        let review = profileAccess || arguments.contains("-company-review-only")
        let manage = !review || profileAccess
        let pauseOnSave = arguments.contains("-company-pause-on-save")
        func paused(_ id: String) -> Bool { arguments.contains("-company-paused") || pausedCompany == id }
        let locked = arguments.contains("-company-live-plan")
        let basic = locked || pauseOnSave || arguments.contains("-company-profiles-only") || arguments.contains("-company-rename-retry")
        func eraseHistory() {
            generation += 1
            companies.removeAll()
            details.removeAll()
            memories.removeAll()
            revisions.removeAll()
        }
        if action == "list", command.count == 2 {
            var index: [String: Any] = ["version": companies.count, "companies": companies, "reviewOnly": review, "profilesOnly": basic]
            if profileAccess { index["profileAccess"] = true }
            let result = json(index)
            if generation == 1 && arguments.contains("-company-erased-before-open") { eraseHistory() }
            return result
        }
        func record(_ id: String, _ name: String) -> (Int, String) {
            var value: [String: Any] = ["id": id, "name": name, "revision": revisions[id] ?? 7, "goal": "Sample goal", "paused": paused(id),
                  "revoked": false, "stale": false, "registrationAvailable": manage, "available": [], "tasks": [],
                  "profilesOnly": basic, "renameAvailable": (basic && !locked) || (profileAccess && id != "two"), "pauseAvailable": !locked,
                  "hasRemaining": false, "competitors": []]
            if profileAccess && id == "two" {
                value["tasks"] = [["id": "past", "kind": "brief", "status": "review", "output": "Stored draft"]]
            }
            if (arguments.contains("-company-memory") || arguments.contains("-company-memory-limit") || profileAccess), !basic {
                var offer: [String: Any] = ["period": "p", "limit": 10000, "available": 10000, "models": ["Sample"],
                                            "modelLimits": ["Sample": 1000], "windows": [],
                                            "recommended": ["decision": "Sample", "draft": "Sample"]]
                if arguments.contains("-company-memory-limit") { offer["slots"] = 6 }
                if let approved = memories.first(where: {
                    ($0["companyIds"] as? [String])?.contains(id) == true && $0["approved"] as? Bool == true
                }), let revision = approved["revision"] as? Int {
                    offer["memoryRevision"] = "preview-\(revision)"
                }
                value["ken"] = offer
            }
            return json(value)
        }
        if action == "create", manage, let profile = command["profile"] as? [String: Any],
           profile["approved"] as? Bool == true, profile["consent"] as? Bool == false, let name = profile["name"] as? String {
            guard command["version"] as? Int == companies.count else { return changed }
            let id = UUID().uuidString
            let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
            companies.append(["id": id, "name": title])
            return record(id, title)
        }
        guard let id = command["id"] as? String, let name = companies.first(where: { $0["id"] == id })?["name"]
        else { return invalid }
        if action == "read" {
            if basic || memoryCompany == id {
                guard command.count == 3 else { return invalid }
                memoryCompany = nil
            } else {
                guard command.count == 4 && command["recoverKen"] as? Bool == true else { return invalid }
            }
            return record(id, name)
        }
        guard manage else { return disabled }
        if pauseOnSave, !interruptedSave, action == "registrationSave" || action == "memorySave" {
            interruptedSave = true
            pausedCompany = id
            revisions[id, default: 7] += 1
            return (409, #"{"error":"opc_paused"}"#)
        }
        if action == "resume", pausedCompany == id, command.count == 4, command["revision"] as? Int == revisions[id] {
            pausedCompany = nil
            revisions[id, default: 7] += 1
            return record(id, name)
        }
        if action == "kenAsk", arguments.contains("-company-memory-limit"),
           command["memoryRevision"] as? String == "preview-2", command["question"] as? String == "What next?" {
            return (409, #"{"error":"opc_limit"}"#)
        }
        if action.hasPrefix("memory") {
            func assigned(_ item: [String: Any]) -> Bool { (item["companyIds"] as? [String])?.contains(id) == true }
            if action == "memoryList", command.count == 3 {
                if interruptedLists > 0 {
                    interruptedLists -= 1
                    return changed
                }
                memoryCompany = id
                let options = companies.map { company -> [String: Any] in
                    let key = company["id"] ?? ""
                    return ["id": key, "name": company["name"] ?? "", "paused": paused(key),
                            "work": [["id": "goal:" + key, "title": "Launch"]]]
                }
                return json(["id": id, "companies": options, "items": memories.filter(assigned)])
            }
            guard !paused(id) else { return changed }
            if action == "memoryDelete", let key = command["key"] as? String,
               let position = memories.firstIndex(where: { ($0["key"] as? String) == key && assigned($0) }),
               command["revision"] as? Int == memories[position]["revision"] as? Int {
                if arguments.contains("-company-refresh-conflict") { interruptedLists = 2 }
                memories.remove(at: position)
                return json(["id": id, "key": key, "deleted": true])
            }
            guard action == "memorySave", command.count == 4, var item = command["item"] as? [String: Any],
                  item.count == 9, let key = item["key"] as? String, assigned(item),
                  let revision = item["revision"] as? Int else { return invalid }
            item["revision"] = revision + 1
            if key.isEmpty && revision == 0 {
                item["key"] = UUID().uuidString.lowercased()
                memories.append(item)
            } else {
                guard let position = memories.firstIndex(where: { ($0["key"] as? String) == key && assigned($0) }),
                      memories[position]["revision"] as? Int == revision else { return changed }
                memories[position] = item
            }
            if arguments.contains("-company-refresh-conflict") { interruptedLists = 2 }
            return json(item)
        }
        if action == "rename", basic || (profileAccess && id != "two"), !locked, command.count == 5 {
            let revision = revisions[id] ?? 7
            guard command["revision"] as? Int == revision else { return changed }
            guard let title = command["name"] as? String, !title.isEmpty,
                  let row = companies.firstIndex(where: { $0["id"] == id }) else { return invalid }
            if arguments.contains("-company-rename-retry"), !interruptedRename {
                interruptedRename = true
                return (503, #"{"error":"unavailable"}"#)
            }
            companies[row]["name"] = title
            revisions[id] = revision + 1
            return record(id, title)
        }
        var value = details[id] ?? (revision: 0, registration: NSNull())
        switch action {
        case "registrationRead" where command.count == 3:
            if arguments.contains("-company-erased-before-save") { eraseHistory() }
        case "registrationSave" where command.count == 5:
            guard !paused(id) else { return (409, #"{"error":"opc_paused"}"#) }
            guard command["revision"] as? Int == value.revision, let replacement = command["registration"] else { return changed }
            if arguments.contains("-company-conflict"), value.revision == 0 {
                details[id] = (1, ["legalName": "Other edit", "number": "", "authority": "", "issuedOn": ""])
                return changed
            }
            if !(replacement is NSNull) {
                guard let fields = replacement as? [String: String], fields.count == 4,
                      let data = try? JSONSerialization.data(withJSONObject: fields),
                      let decoded = try? JSONDecoder().decode(CompanyRegistration.self, from: data),
                      decoded.normalized == decoded else { return invalid }
            }
            value = (value.revision + 1, replacement)
            details[id] = value
        default:
            return invalid
        }
        return json(["id": id, "revision": value.revision, "registration": value.registration])
    }
}
#endif
