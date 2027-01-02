import CompanionCore
import Foundation
import SwiftUI
import XCTest
@testable import StartupBot

@MainActor
final class CompanyMemoryDraftTests: XCTestCase {
    private let scope = AccountWorkspaceScope(identity: .init(connectionID: "one", clientRevision: UUID(),
                                                             historyRevision: UUID()), liveRevision: UUID())

    private func draft(_ item: CompanyMemoryItem? = nil) -> CompanyMemoryDraft {
        CompanyMemoryDraft(scope: scope, owner: CompanyOwner(account: "owner", historyGeneration: 1),
                           companyID: "one", item: item)
    }

    func testInterruptedImportReloadsTheMissingListOnceOnlyInTheOriginalLiveScope() throws {
        let list = try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
        {"id":"one","companies":[{"id":"one","name":"Studio","paused":false,"work":[]}],"items":[]}
        """.utf8))
        let file = try CompanyMemoryAttachment(name: "hours.txt", bytes: Data("Weekdays".utf8))
        for finishBeforeResume in [true, false] {
            var form = draft()
            form.value.title = "Local edit"
            form.attach(file)
            let id = form.editID
            var index: CompanyMemoryIndex? = list
            var reads = 0
            var loading = false
            func update(_ phase: ScenePhase, _ current: AccountWorkspaceScope?, importing: Bool, failed: Bool = false) {
                switch CompanyMemoryActivity(phase: phase, scope: scope, current: current, busy: loading || importing,
                                             needsList: index == nil && !failed) {
                case .suspended: index = nil
                case .visible: break
                case .loadList: reads += 1; loading = true
                }
            }
            update(.active, scope, importing: true)
            update(.inactive, scope, importing: true)
            XCTAssertNil(index)
            if finishBeforeResume { update(.inactive, scope, importing: false) }
            else { update(.active, scope, importing: true) }
            XCTAssertEqual(reads, 0)
            update(.active, scope, importing: false)
            update(.active, scope, importing: false)
            XCTAssertEqual(reads, 1)
            index = list
            loading = false
            XCTAssertEqual(form.reconcile(in: list, scope: scope), .editable)
            XCTAssertEqual(form.editID, id)
            XCTAssertEqual(form.value.title, "Local edit")
            XCTAssertEqual(form.attachment, file)
            update(.active, scope, importing: false)
            update(.active, nil, importing: false)
            update(.active, .init(identity: scope.identity, liveRevision: UUID()), importing: false)
            update(.active, scope, importing: false, failed: true)
            XCTAssertEqual(reads, 1)
        }
    }

    func testDuplicateFilesUseTheSameOrdinalInSearchAndDeletionWithOnlyAffectedCompanies() throws {
        let index = try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
        {"id":"one","companies":[
          {"id":"one","name":"Shop","paused":false,"work":[]},
          {"id":"two","name":"Shop","paused":false,"work":[]},
          {"id":"other","name":"Unrelated","paused":false,"work":[]}],
         "items":[
          {"key":"22222222-2222-4222-8222-222222222222","revision":1,"kind":"file","title":"Manual",
           "note":"","location":"","approved":false,"companyIds":["one"],"workIds":[],
           "file":{"name":"manual.pdf","type":"application/pdf","size":42}},
          {"key":"11111111-1111-4111-8111-111111111111","revision":1,"kind":"file","title":"Manual",
           "note":"","location":"","approved":false,"companyIds":["one","two"],"workIds":[],
           "file":{"name":"manual.pdf","type":"application/pdf","size":42}},
          {"key":"33333333-3333-4333-8333-333333333333","revision":1,"kind":"note","title":"Manual · #1",
           "note":"Separate item","location":"","approved":false,"companyIds":["one"],"workIds":[]}]}
        """.utf8))
        let rows = index.memoryRows(matching: "")
        XCTAssertEqual(rows.map(\.title), ["Manual · #3", "Manual · #2", "Manual · #1"])
        let matches = index.memoryRows(matching: "#2")
        XCTAssertEqual(matches.count, 1)
        let chosen = try XCTUnwrap(matches.first)
        XCTAssertEqual(chosen.item, index.items[1])
        XCTAssertEqual(chosen.title, "Manual · #2")
        XCTAssertEqual(index.deletionSummary(for: chosen.item), "Manual · #2\nShop · #1\nShop · #2")
        XCTAssertEqual(index.deletionSummary(for: index.items[0]), "Manual · #3\nShop · #1")
        XCTAssertEqual(index.deletionSummary(for: index.items[2]), "Manual · #1\nShop · #1")
        var stale = chosen.item
        stale.companyIds.append("other")
        XCTAssertNil(index.deletionSummary(for: stale))
    }

    func testOnlyConfirmedSizeRejectionUnlocksTheSubmittedDraftForCorrection() throws {
        let index = try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
        {"id":"one","companies":[{"id":"one","name":"Shop","paused":false,"work":[{"id":"hours","title":"Hours"}]}],"items":[]}
        """.utf8))
        var form = draft()
        let file = try CompanyMemoryAttachment(name: "hours.txt", bytes: Data(String(repeating: "界", count: 1500).utf8))
        form.attach(file)
        form.allWork = false
        form.value.workIds = ["hours"]
        form.value.approved = true
        let submitted = form.value
        XCTAssertGreaterThan(submitted.note.utf8.count, 4000)
        let limit = APIError.status(code: 409, message: "opc_limit")
        let uploading = CompanyMemoryDraft.SaveStage.uploading(form.editID)
        XCTAssertNil(form.rejectedLimit(limit, during: nil))
        XCTAssertNil(form.rejectedLimit(limit, during: .uploading(draft().editID)))
        XCTAssertNil(form.rejectedLimit(APIError.status(code: 503, message: "opc_limit"), during: uploading))
        XCTAssertEqual(form.rejectedLimit(limit, during: uploading), .upload)
        XCTAssertEqual(form.value, submitted)
        XCTAssertEqual(form.attachment, file)
        XCTAssertTrue(form.ready(in: index))

        try form.beginSave(in: index, scope: scope)
        let saving = CompanyMemoryDraft.SaveStage.submitting(form.editID)
        XCTAssertNil(form.rejectedLimit(limit, during: uploading))
        XCTAssertNil(form.rejectedLimit(limit, during: .submitting(draft().editID)))
        XCTAssertNil(form.rejectedLimit(APIError.status(code: 503, message: "opc_limit"), during: saving))
        XCTAssertNil(form.rejectedLimit(APIError.status(code: 409, message: "opc_changed"), during: saving))
        XCTAssertFalse(form.ready(in: index))
        XCTAssertThrowsError(try form.beginSave(in: index, scope: scope))

        XCTAssertEqual(form.rejectedLimit(limit, during: saving), .text)
        XCTAssertEqual(form.value, submitted)
        XCTAssertEqual(form.attachment, file)
        XCTAssertTrue(form.ready(in: index))
        form.value.note = "Weekdays"
        try form.beginSave(in: index, scope: scope)
        XCTAssertFalse(form.ready(in: index))
    }

    func testDismissedEditorCannotRestoreOrOverwriteAnotherDraft() throws {
        let initial = draft()
        var pending: CompanyMemoryDraft? = initial
        let editor = initial.editorBinding(in: Binding(get: { pending }, set: { pending = $0 }))
        editor.wrappedValue.value.title = "First"
        XCTAssertEqual(pending?.value.title, "First")
        pending?.value.title = "Edited"
        XCTAssertEqual(editor.wrappedValue.value.title, "Edited")

        pending = nil
        XCTAssertEqual(editor.wrappedValue.value.title, initial.value.title)
        editor.wrappedValue.value.title = "Late"
        XCTAssertNil(pending)

        pending = CompanyMemoryDraft(
            scope: AccountWorkspaceScope(identity: initial.identity, liveRevision: UUID()),
            owner: initial.owner, companyID: initial.companyID
        )
        pending?.value.title = "Second"
        XCTAssertNotEqual(editor.wrappedValue.value.title, "Second")
        editor.wrappedValue.value.title = "Late"
        XCTAssertEqual(try XCTUnwrap(pending).value.title, "Second")
    }

    func testReselectingTheSameScopesInAnotherOrderDoesNotCreateAnEdit() {
        var item = CompanyMemoryItem(companyID: "one")
        item.companyIds = ["one", "two"]
        item.workIds = ["goal:one", "goal:two"]
        var form = draft(item)
        form.value.companyIds.reverse()
        form.value.workIds.reverse()
        XCTAssertFalse(form.dirty)
        form.value.workIds[0] = "another"
        XCTAssertTrue(form.dirty)
        form.value.workIds = item.workIds
        form.value.title = "Updated"
        XCTAssertTrue(form.dirty)
    }

    func testConflictingMemoryExposesOnlyTypedChangesAfterOwnerAndCompanyVerification() throws {
        func page(revision: Int) throws -> CompanyMemoryIndex {
            try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
            {"id":"one","companies":[{"id":"one","name":"Studio","paused":false,"work":[]}],
             "items":[{"key":"11111111-1111-4111-8111-111111111111","revision":\(revision),"kind":"note",
               "title":"Private title","note":"Existing text","location":"Address","approved":false,
               "companyIds":["one"],"workIds":[]}]}
            """.utf8))
        }
        let before = try page(revision: 1)
        let fresh = try page(revision: 2)
        var form = draft(try XCTUnwrap(before.items.first))
        let scope = AccountWorkspaceScope(identity: form.identity, liveRevision: UUID())
        form.value.note = "My typed change"
        XCTAssertNil(form.conflictText(in: before, scope: scope, owner: form.owner, companyID: "one"))
        XCTAssertEqual(form.reconcile(in: fresh, scope: scope), .conflict)
        let local = try XCTUnwrap(form.conflictText(in: fresh, scope: scope, owner: form.owner, companyID: "one"))
        XCTAssertEqual(local.note, "My typed change")
        XCTAssertNil(local.title)
        XCTAssertNil(local.location)
        var spaced = form
        spaced.value.title = " Private title "
        spaced.value.location = " Address "
        let comparison = try XCTUnwrap(spaced.conflictText(in: fresh, scope: scope, owner: spaced.owner, companyID: "one"))
        XCTAssertNil(comparison.title)
        XCTAssertNil(comparison.location)
        XCTAssertEqual(comparison.note, "My typed change")
        spaced.value.location = ""
        XCTAssertEqual(spaced.conflictText(in: fresh, scope: scope, owner: spaced.owner, companyID: "one")?.location, "")
        var unchanged = draft(try XCTUnwrap(before.items.first))
        unchanged.value.title = " Private title "
        XCTAssertFalse(unchanged.dirty)
        XCTAssertNil(form.conflictText(in: fresh, scope: scope, owner: form.owner, companyID: "two"))
        for owner in [CompanyOwner(account: "other", historyGeneration: 1), .init(account: "owner", historyGeneration: 2)] {
            XCTAssertNil(form.conflictText(in: fresh, scope: scope, owner: owner, companyID: "one"))
        }
        let changed = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: UUID())
        XCTAssertNil(form.conflictText(in: fresh, scope: .init(identity: changed, liveRevision: UUID()),
                                       owner: form.owner, companyID: "one"))
        XCTAssertThrowsError(try form.beginSave(in: fresh, scope: scope))
        XCTAssertFalse(form.ready(in: fresh))
        XCTAssertEqual(form.value.revision, 1)

        var imported = draft()
        let initial = try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
        {"id":"one","companies":[{"id":"one","name":"Studio","paused":false,"work":[]}],"items":[]}
        """.utf8))
        let importedScope = AccountWorkspaceScope(identity: imported.identity, liveRevision: UUID())
        imported.attach(try CompanyMemoryAttachment(name: "Private.txt", bytes: Data("Imported text".utf8)))
        var padded = imported
        padded.value.title = " Private "
        padded.value.note = "Imported text\n"
        try padded.beginSave(in: initial, scope: importedScope)
        XCTAssertEqual(padded.reconcile(in: fresh, scope: importedScope), .conflict)
        XCTAssertNil(padded.conflictText(in: fresh, scope: importedScope, owner: padded.owner, companyID: "one"))
        try imported.beginSave(in: initial, scope: importedScope)
        XCTAssertEqual(imported.reconcile(in: fresh, scope: importedScope), .conflict)
        XCTAssertNil(imported.conflictText(in: fresh, scope: importedScope, owner: imported.owner, companyID: "one"))
        XCTAssertFalse(imported.ready(in: fresh))
    }

    func testLostMemoryEditRequiresExactNextRevisionAndAnUnrejectedDispatch() throws {
        func page(_ revision: Int, note: String = "Weekends", paused: Bool = false,
                  approved: Bool = true, companyIDs: String = #""two","one""#) throws -> CompanyMemoryIndex {
            try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
            {"id":"one","companies":[
               {"id":"one","name":"Studio","paused":false,"work":[{"id":"stock","title":"Stock"}]},
               {"id":"two","name":"Shop","paused":\(paused),"work":[{"id":"desk","title":"Desk"}]}],
             "items":[{"key":"11111111-1111-4111-8111-111111111111","revision":\(revision),"kind":"file",
               "title":"Hours","note":"\(note)","location":"HQ","approved":\(approved),
               "companyIds":[\(companyIDs)],"workIds":["desk","stock"],
               "file":{"name":"Hours.txt","type":"text/plain","size":3}}]}
            """.utf8))
        }
        let before = try page(1, note: "Weekdays", approved: false, companyIDs: #""one","two""#)
        let committed = try page(2)
        var form = draft(try XCTUnwrap(before.items.first))
        form.value.note = " Weekends\n"
        form.value.approved = true
        form.value.workIds.reverse()
        XCTAssertEqual(form.reconcile(in: committed, scope: scope), .conflict)
        let ticket = UUID()
        try form.beginSave(in: before, scope: scope, ticket: ticket)
        XCTAssertFalse(form.ready(in: before))
        let rejection = APIError.status(code: 409, message: "opc_changed")
        for code in [408, 503] {
            var pending = form
            pending.recordFailure(APIError.status(code: code, message: nil), ticket: ticket)
            pending.recordFailure(rejection, ticket: UUID())
            XCTAssertEqual(pending.reconcile(in: committed, scope: scope), .saved)
        }
        var refused = form
        refused.recordFailure(rejection, ticket: ticket)
        XCTAssertEqual(refused.reconcile(in: committed, scope: scope), .conflict)
        XCTAssertEqual(form.reconcile(in: try page(2, note: "Other"), scope: scope), .conflict)
        XCTAssertEqual(form.reconcile(in: try page(2, approved: false), scope: scope), .conflict)
        XCTAssertEqual(form.reconcile(in: try page(2, paused: true), scope: scope), .conflict)
        XCTAssertEqual(form.reconcile(in: try page(3), scope: scope), .conflict)
        XCTAssertEqual(form.reconcile(in: committed, scope: .init(identity: scope.identity, liveRevision: UUID())), .conflict)
        var edited = form
        edited.value.note = "Newer draft"
        XCTAssertEqual(edited.reconcile(in: committed, scope: scope), .conflict)
        XCTAssertEqual(form.reconcile(in: before, scope: scope), .editable)
        XCTAssertTrue(form.ready(in: before))
        form.attach(try CompanyMemoryAttachment(name: "Hours.txt", bytes: Data("ABC".utf8)))
        form.value.approved = true
        XCTAssertTrue(try XCTUnwrap(committed.items.first).confirmsSavedText(form.value, companyID: "one"))
        try form.beginSave(in: before, scope: scope)
        XCTAssertEqual(form.reconcile(in: committed, scope: scope), .conflict)
        XCTAssertNotNil(form.attachment)
    }

    func testUnavailableDraftCompaniesCanBeRemovedWithoutExpandingWorkOrSharing() throws {
        let index = try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
        {"id":"one","companies":[
          {"id":"one","name":"Studio","paused":false,"work":[{"id":"stock","title":"Stock"}]},
          {"id":"two","name":"Shop","paused":true,"work":[{"id":"desk","title":"Desk"}]},
          {"id":"four","name":"Bakery","paused":false,"work":[{"id":"bread","title":"Bread"}]}],
         "items":[]}
        """.utf8))
        let file = try CompanyMemoryAttachment(name: "Hours.txt", bytes: Data("Weekdays".utf8))
        var form = draft()
        form.attach(file)
        form.value.companyIds = ["one", "two", "three", "four"]
        form.value.workIds = ["stock", "desk", "gone", "bread"]
        form.allWork = false
        form.value.approved = true
        XCTAssertEqual(form.unavailableCompanies(in: index), ["two", "three"])
        XCTAssertFalse(form.ready(in: index))
        var limited = form
        limited.value.workIds = ["desk", "gone"]
        limited.removeUnavailableCompanies(in: index)
        XCTAssertEqual(limited.value.workIds, ["gone"])
        XCTAssertFalse(limited.ready(in: index))
        limited.value.workIds.removeAll()
        XCTAssertTrue(limited.value.workIds.isEmpty)
        XCTAssertFalse(limited.allWork)
        XCTAssertFalse(limited.ready(in: index))

        form.removeUnavailableCompanies(in: index)
        XCTAssertEqual(form.value.companyIds, ["one", "four"])
        XCTAssertEqual(form.value.workIds, ["stock", "gone", "bread"])
        XCTAssertFalse(form.ready(in: index))
        XCTAssertThrowsError(try form.beginSave(in: index, scope: scope))
        form.value.workIds.removeAll { $0 == "gone" }
        XCTAssertEqual(form.value.workIds, ["stock", "bread"])
        XCTAssertFalse(form.value.approved)
        XCTAssertEqual(form.value.note, "Weekdays")
        XCTAssertEqual(form.attachment, file)
        XCTAssertTrue(form.ready(in: index))
        form.value.approved = true
        form.removeUnavailableCompanies(in: index)
        XCTAssertTrue(form.value.approved)
    }

    func testRemovingAPausedDraftCompanyPreservesHiddenSavedWorkUntilExplicitlyRemoved() throws {
        let index = try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
        {"id":"one","companies":[
          {"id":"one","name":"Studio","paused":false,"work":[{"id":"stock","title":"Stock"}]},
          {"id":"two","name":"Shop","paused":true,"work":[{"id":"desk","title":"Desk"}]}],
         "items":[{"key":"11111111-1111-4111-8111-111111111111","revision":1,"kind":"note",
           "title":"Hours","note":"Weekdays","location":"","approved":true,"companyIds":["one"],
           "workIds":["stock","hidden","deselected"]}]}
        """.utf8))
        let prior = try XCTUnwrap(index.items.first)
        var unsaved = draft()
        unsaved.value.title = "Hours"
        unsaved.value.note = "Weekends"
        unsaved.value.companyIds.append("two")
        unsaved.allWork = false
        unsaved.value.workIds = ["stock", "new-hidden", "desk"]
        unsaved.value.approved = true
        unsaved.removeUnavailableCompanies(in: index)
        XCTAssertEqual(unsaved.value.workIds, ["stock", "new-hidden"])
        XCTAssertFalse(unsaved.value.approved)
        XCTAssertFalse(unsaved.ready(in: index))
        unsaved.value.workIds.removeAll { $0 == "new-hidden" }
        XCTAssertTrue(unsaved.ready(in: index))

        var form = draft(prior)
        form.value.companyIds.append("two")
        form.value.workIds = ["stock", "hidden", "desk"]
        form.value.note = "Weekends"
        form.removeUnavailableCompanies(in: index)
        XCTAssertEqual(form.value.companyIds, ["one"])
        XCTAssertEqual(form.value.workIds, ["stock", "hidden"])
        XCTAssertFalse(form.value.approved)
        XCTAssertFalse(form.allWork)
        XCTAssertFalse(form.ready(in: index))
        XCTAssertThrowsError(try form.beginSave(in: index, scope: scope))
        form.value.workIds.removeAll { $0 == "hidden" }
        XCTAssertTrue(form.ready(in: index))
        XCTAssertFalse(form.value.approved)
        XCTAssertEqual(form.value.note, "Weekends")
    }

    func testOnlyDefinitePausedOrBusyRejectionsAllowRecoveryWithAnUnrelatedNewItem() throws {
        let start = try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
        {"id":"one","companies":[{"id":"one","name":"Studio","paused":false,"work":[]},
          {"id":"two","name":"Shop","paused":false,"work":[]}],"items":[]}
        """.utf8))
        let fresh = try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
        {"id":"one","companies":[{"id":"one","name":"Studio","paused":false,"work":[]},
          {"id":"two","name":"Shop","paused":true,"work":[]}],
         "items":[{"key":"11111111-1111-4111-8111-111111111111","revision":1,"kind":"note",
           "title":"Hours","note":"Other","location":"","approved":false,"companyIds":["one"],"workIds":[]}]}
        """.utf8))
        for reason in ["opc_paused", "opc_busy"] {
            var form = draft()
            form.value.title = "Hours"
            form.value.note = "Weekdays"
            form.value.companyIds.append("two")
            form.value.approved = true
            try form.beginSave(in: start, scope: scope)
            let stage = CompanyMemoryDraft.SaveStage.submitting(form.editID)
            let rejected = APIError.status(code: 409, message: reason)
            XCTAssertFalse(form.rejectedWhileLocked(rejected, during: .submitting(UUID())))
            XCTAssertFalse(form.rejectedWhileLocked(rejected, during: .uploading(form.editID)))
            XCTAssertFalse(form.rejectedWhileLocked(APIError.status(code: 503, message: reason), during: stage))
            XCTAssertFalse(form.rejectedWhileLocked(APIError.status(code: 409, message: "opc_changed"), during: stage))
            XCTAssertEqual(form.reconcile(in: fresh, scope: scope), .conflict)
            XCTAssertFalse(form.ready(in: fresh))
            XCTAssertTrue(form.rejectedWhileLocked(rejected, during: stage))
            XCTAssertEqual(form.reconcile(in: fresh, scope: scope), .editable)
            XCTAssertFalse(form.ready(in: fresh))
            form.removeUnavailableCompanies(in: fresh)
            XCTAssertTrue(form.ready(in: fresh))
            XCTAssertEqual(form.value.note, "Weekdays")
            XCTAssertEqual(form.value.companyIds, ["one"])
            XCTAssertFalse(form.value.approved)
        }
    }

    func testRetiredWorkAllowsOnlyWithdrawalOfTheCurrentApproval() throws {
        func page(revision: Int = 1, paused: Bool = false, approved: Bool = true) throws -> CompanyMemoryIndex {
            try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
            {"id":"one","companies":[{"id":"one","name":"Studio","paused":false,"work":[{"id":"new","title":"Current"}]},
              {"id":"two","name":"Shop","paused":\(paused),"work":[]}],
             "items":[{"key":"11111111-1111-4111-8111-111111111111","revision":\(revision),"kind":"note",
               "title":"Hours","note":"Weekdays","location":"HQ","approved":\(approved),
               "companyIds":["one","two"],"workIds":["retired-one","retired-two"],
               "file":{"name":"note.txt","type":"text/plain","size":3}}]}
            """.utf8))
        }
        let index = try page()
        let prior = try XCTUnwrap(index.items.first)
        var form = draft(prior)
        form.value.approved = false
        let withdrawn = form.value
        XCTAssertTrue(index.validWork(withdrawn))
        XCTAssertTrue(form.ready(in: index))
        XCTAssertEqual(index.prepared(withdrawn, attachment: nil), withdrawn)
        XCTAssertEqual(withdrawn.workIds, prior.workIds)
        XCTAssertFalse(form.ready(in: try page(revision: 2)))
        XCTAssertNil(try page(revision: 2).prepared(withdrawn, attachment: nil))
        let paused = try page(paused: true)
        XCTAssertNil(paused.prepared(withdrawn, attachment: nil))
        XCTAssertTrue(form.unavailableCompanies(in: paused).isEmpty)
        form.removeUnavailableCompanies(in: paused)
        XCTAssertEqual(form.value, withdrawn)
        XCTAssertNil(try page(approved: false).prepared(prior, attachment: nil))

        form.value.companyIds.reverse()
        form.value.workIds.reverse()
        XCTAssertTrue(form.ready(in: index))
        form.value.workIds[0] = "other"
        XCTAssertFalse(form.ready(in: index))
        form.value = withdrawn
        form.value.companyIds.removeLast()
        XCTAssertFalse(form.ready(in: index))
        form.value = withdrawn
        form.value.note = "Changed"
        XCTAssertFalse(form.ready(in: index))
        form.value = withdrawn
        let replacement = try CompanyMemoryAttachment(name: "note.txt", bytes: Data("ABC".utf8))
        XCTAssertFalse(index.validWork(withdrawn, attachment: replacement))
        XCTAssertNil(index.prepared(withdrawn, attachment: replacement))
    }

    func testReplacementRefreshesGeneratedFieldsAndRemovalRestoresEmptyDraft() throws {
        var form = draft()
        form.attach(try CompanyMemoryAttachment(name: "A.txt", bytes: Data("Old prices".utf8)))
        form.value.approved = true
        let second = try CompanyMemoryAttachment(name: "B.txt", bytes: Data("New prices".utf8))
        form.attach(second)
        XCTAssertEqual(form.attachment, second)
        XCTAssertEqual(form.value.title, "B")
        XCTAssertEqual(form.value.note, "New prices")
        XCTAssertFalse(form.value.approved)

        form.attach(try CompanyMemoryAttachment(name: "Shop.jpg", bytes: Data([0xff, 0xd8, 0xff])))
        XCTAssertEqual(form.value.kind, .image)
        XCTAssertEqual(form.value.note, "")
        form.attach(second)
        XCTAssertEqual(form.value.kind, .file)
        XCTAssertEqual(form.value.note, "New prices")
        form.value.approved = true
        form.removeAttachment()
        XCTAssertNil(form.attachment)
        XCTAssertFalse(form.dirty)
    }

    func testReplacingAnImageWithAPDFDoesNotStrandTheDraftOrChangeTheSavedKind() throws {
        let index = try JSONDecoder().decode(CompanyMemoryIndex.self, from: Data("""
        {"id":"one","companies":[{"id":"one","name":"Studio","paused":false,"work":[] }],
         "items":[{"key":"11111111-1111-4111-8111-111111111111","revision":1,"kind":"image",
           "title":"Certificate","note":"Original","location":"","approved":false,"companyIds":["one"],
           "workIds":[],"file":{"name":"Original.jpg","type":"image/jpeg","size":3}}]}
        """.utf8))
        let saved = try XCTUnwrap(index.items.first)
        var form = draft(saved)
        form.value.approved = true
        form.attach(try CompanyMemoryAttachment(name: "New.pdf", bytes: Data("%PDF-1.7\n".utf8)))
        XCTAssertEqual(form.value.kind, .file)
        XCTAssertFalse(form.value.approved)
        XCTAssertTrue(form.ready(in: index))
        form.removeAttachment()
        XCTAssertEqual(form.value, saved)
        XCTAssertFalse(form.dirty)
        form.attach(try CompanyMemoryAttachment(name: "Second.pdf", bytes: Data("%PDF-1.7\n".utf8)))
        form.value.kind = .license
        form.removeAttachment()
        XCTAssertEqual(form.value.kind, .license)
    }

    func testManualChangesSurviveReplacementAndRemovalIndependently() throws {
        var form = draft()
        form.attach(try CompanyMemoryAttachment(name: "A.txt", bytes: Data("First".utf8)))
        form.value.title = "My title"
        form.attach(try CompanyMemoryAttachment(name: "B.txt", bytes: Data("Second".utf8)))
        XCTAssertEqual(form.value.title, "My title")
        XCTAssertEqual(form.value.note, "Second")
        form.value.note = "My notes"
        form.value.kind = .license
        form.attach(try CompanyMemoryAttachment(name: "C.txt", bytes: Data("Third".utf8)))
        form.removeAttachment()
        XCTAssertEqual(form.value.title, "My title")
        XCTAssertEqual(form.value.note, "My notes")
        XCTAssertEqual(form.value.kind, .license)
    }

    func testClearedNoteAndExistingTitleAreNotRegenerated() throws {
        var item = CompanyMemoryItem(companyID: "one")
        item.title = "A"
        var form = draft(item)
        form.attach(try CompanyMemoryAttachment(name: "A.txt", bytes: Data("First".utf8)))
        form.value.note = ""
        form.attach(try CompanyMemoryAttachment(name: "B.txt", bytes: Data("Second".utf8)))
        XCTAssertEqual(form.value.title, "A")
        XCTAssertEqual(form.value.note, "")
        form.removeAttachment()
        XCTAssertEqual(form.value, item)
    }
}
