import CompanionCore
import CryptoKit
import SwiftUI

private func scheduleMoney(_ value: Int64) -> String {
    "USD " + NSDecimalNumber(decimal: Decimal(value) / 1_000_000).stringValue
}

private func scheduleDate(_ value: Int64, _ zone: String) -> String {
    let formatter = DateFormatter()
    formatter.timeZone = TimeZone(identifier: zone)
    formatter.dateStyle = .medium
    formatter.timeStyle = .medium
    return formatter.string(from: Date(timeIntervalSince1970: Double(value) / 1000))
}

private func scheduleStatus(_ status: String) -> LocalizedStringKey {
    switch status {
    case "planned": return "Scheduled"
    case "reserved": return "Funds reserved"
    case "dispatched": return "Sent to provider"
    case "received": return "Awaiting settlement"
    case "skipped": return "Skipped"
    case "completed": return "Completed"
    case "incomplete": return "Incomplete"
    default: return "Outcome unconfirmed"
    }
}

private func receiptFile(_ key: String) throws -> URL {
    let base=try FileManager.default.url(for:.applicationSupportDirectory,in:.userDomainMask,appropriateFor:nil,create:true)
    let dir=base.appendingPathComponent("AI Schedule Receipts",isDirectory:true)
    try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
    return dir.appendingPathComponent(key)
}

struct ManagedAiSchedulesView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    let connectionID: String
    private struct Review: Identifiable {
        let id, account, key: String
        let input: CompanionClient.AiInstruction
        let quote: CompanionClient.AiQuote
    }
    @State private var account: String?
    @State private var list: CompanionClient.AiScheduleList?
    @State private var prompt = ""
    @State private var time = "09:00"
    @State private var runs = 1
    @State private var review: Review?
    @State private var message: LocalizedStringKey?
    @State private var busy = false
    @State private var generation = UUID()
    @State private var operation: Task<Void,Never>?
    private let zone = DailyReminderDraft(zone: TimeZone.current.identifier).zone

    var body: some View {
        Form {
            if phase == .active && session.connection?.id == connectionID && session.isMobileAccount {
                if let message { Text(message) }
                if let list, let account {
                    ForEach(list.schedules) { row in
                        Section {
                            Text(verbatim: row.prompt)
                            Text(verbatim: "\(row.time) · \(row.timeZone) · \(row.model) · \(scheduleMoney(row.cap))")
                            LabeledContent("Runs remaining",value:String(row.remaining))
                            LabeledContent("Authorization expires",value:scheduleDate(row.expires,row.timeZone))
                            let history = list.runs.filter { $0.routine == row.id }
                            ForEach(history,id: \.due) { run in
                                LabeledContent(scheduleStatus(run.status),value:scheduleDate(run.due,row.timeZone))
                                if run.status == "completed", let output=run.output { Text(verbatim:output) }
                            }
                            if row.active == 0 && row.remaining > 0 {
                                Button("Review schedule and cost") {
                                    prepare(account, previous: .init(prompt: row.prompt, time: row.time, timeZone: row.timeZone, runs: row.remaining))
                                }
                            }
                            if row.active == 1 &&
                                (row.remaining>0 || history.contains { ["planned","reserved"].contains($0.status) }) {
                                Button("Stop future runs",role:.destructive) {
                                    perform { ticket in
                                        let updated=try await session.mobileAccountRequest(connectionID:connectionID) { try await $0.revokeAiSchedule(account,row:row) }
                                        if current(ticket) { self.list=updated }
                                    }
                                }
                            }
                        }
                    }
                    Section {
                        TextField("Instruction for the AI",text:$prompt,axis:.vertical)
                        TextField("Daily time (HH:mm)",text:$time)
                        Text(verbatim:zone)
                        Stepper(value:$runs,in:1...30) { LabeledContent("Maximum runs",value:String(runs)) }
                        Button("Review schedule and cost") { prepare(account) }
                            .disabled(prompt.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || prompt.utf16.count>2000 ||
                                time.range(of: #"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$"#,options:.regularExpression)==nil)
                    }
                } else if message == nil { ProgressView() }
            }
        }
        .disabled(busy)
        .onAppear { ProductAnalytics.log(.automation) }
        .navigationTitle("Scheduled AI")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item:$review) { item in
            NavigationStack {
                Form {
                    Text("Allow StartupBot to send this instruction to the external AI provider and charge your wallet on schedule, even while your phone is offline? You can stop future runs here. Scheduled runs and charges continue after you sign out until you stop them or the approved limits are reached.")
                    Text(verbatim:item.input.prompt)
                    Text(verbatim:"\(item.input.time) · \(item.input.timeZone) · \(item.quote.model)")
                    LabeledContent("Maximum runs",value:String(item.input.runs))
                    LabeledContent("First scheduled run",value:scheduleDate(item.quote.nextAt,item.input.timeZone))
                    LabeledContent("Authorization expires",value:scheduleDate(item.quote.expires,item.input.timeZone))
                    LabeledContent("Maximum per run",value:scheduleMoney(item.quote.perRunMicros))
                    LabeledContent("Maximum total",value:scheduleMoney(item.quote.totalMicros))
                    Button("Authorize schedule") { enable(item) }
                }
                .navigationTitle("Scheduled AI")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel", role: .cancel) { review = nil }
                    }
                }
            }
        }
        .task(id:generation) {
            let ticket=generation
            while current(ticket) && !Task.isCancelled {
                if !busy {
                    do {
                        let result=try await session.mobileAccountRequest(connectionID:connectionID) { client in
                            let user=try await client.mobileHistoryScope().account
                            return (user,try await client.aiSchedules(user))
                        }
                        guard current(ticket), !Task.isCancelled else {return}
                        if let account, account != result.0 { clear();return }
                        account=result.0;list=result.1
                    } catch {
                        if current(ticket) && !Task.isCancelled { list=nil;review=nil;message="Could not confirm this action. Review the current schedule before retrying." }
                    }
                }
                try? await Task.sleep(for:.seconds(15))
            }
        }
        .onChange(of:session.clientRevision) { _,_ in clear() }
        .onChange(of:session.credentialEntryResetGeneration) { _,_ in clear() }
        .onDisappear { clear() }
        .onChange(of:phase) { _,_ in clear() }
    }
    private func current(_ ticket: UUID) -> Bool {
        generation==ticket && phase == .active && session.connection?.id==connectionID && session.isMobileAccount
    }
    private func clear() {
        operation?.cancel();operation=nil;generation=UUID()
        list=nil;account=nil;review=nil;prompt="";time="09:00";runs=1;busy=false;message=nil
    }
    private func perform(_ work: @escaping @MainActor (UUID) async throws -> Void) {
        guard !busy else {return}
        let ticket=generation
        busy=true;message=nil
        operation=Task { @MainActor in
            defer { if current(ticket) {busy=false} }
            do {try await work(ticket)}
            catch { if current(ticket) {message="Could not confirm this action. Review the current schedule before retrying."} }
        }
    }
    private func prepare(_ user: String, previous: CompanionClient.AiInstruction? = nil) {
        guard let origin=session.connection?.serverEnvironmentId else {return}
        let key="managed-ai-pending-"+SHA256.hash(data:Data((origin+"\u{0}"+user).utf8)).map { String(format:"%02x",$0) }.joined()
        let input=previous ?? CompanionClient.AiInstruction(prompt:prompt.trimmingCharacters(in:.whitespacesAndNewlines),time:time,timeZone:zone,runs:runs)
        perform { ticket in
            let file=try receiptFile(key)
            let pending=FileManager.default.fileExists(atPath:file.path) ? try String(contentsOf:file,encoding:.utf8) : nil
            if let pending {
                let receipt=try await session.mobileAccountRequest(connectionID:connectionID){try await $0.aiReceipt(user,id:pending)}
                guard current(ticket) else {return}
                if receipt.schedule != nil {
                    try FileManager.default.removeItem(at:file)
                    let updated=try await session.mobileAccountRequest(connectionID:connectionID){try await $0.aiSchedules(user)}
                    if current(ticket) {list=updated;message="An earlier request already saved the schedule. Review the list."}
                    return
                }
            }
            let quote=try await session.mobileAccountRequest(connectionID:connectionID){try await $0.aiQuote(user,input:input)}
            if current(ticket) {review=Review(id:pending ?? UUID().uuidString,account:user,key:key,input:input,quote:quote)}
        }
    }
    private func enable(_ item: Review) {
        review=nil
        perform { ticket in
            guard current(ticket),account==item.account else {return}
            let file=try receiptFile(item.key)
            try Data(item.id.utf8).write(to:file, options:[.atomic,.completeFileProtection])
            let updated=try await session.mobileAccountRequest(connectionID:connectionID){
                try await $0.enableAiSchedule(item.account,input:item.input,id:item.id,quote:item.quote)
            }
            guard current(ticket) else {return}
            try FileManager.default.removeItem(at:file);list=updated;prompt=""
        }
    }
}
