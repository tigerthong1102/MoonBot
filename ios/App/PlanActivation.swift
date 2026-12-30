// Only a completed usage lookup can confirm that an account has no managed plan.
struct ManagedPlanCheck {
    let scope: AccountWorkspaceScope
    let name: String?

    static func suggestSetup(in scope: AccountWorkspaceScope?, after check: Self?) -> Bool {
        guard let scope else { return true }
        return check?.scope == scope && check?.name == nil
    }
}

@MainActor
enum PlanActivation {
    static func observe<Value>(
        while current: () -> Bool,
        read: () async -> Value,
        needsRetry: (Value) async -> Bool,
        sleep: (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) async {
        for seconds in [0, 5, 15, 40, 60] {
            guard !Task.isCancelled, current() else { return }
            if seconds > 0 {
                do { try await sleep(.seconds(seconds)) } catch { return }
            }
            guard !Task.isCancelled, current() else { return }
            let value = await read()
            guard !Task.isCancelled, current(), await needsRetry(value) else { return }
        }
    }
}
