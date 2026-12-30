import CompanionCore
import Foundation
import SwiftUI
import XCTest
@testable import StartupBot

@MainActor
final class CompanyMemoryDraftTests: XCTestCase {
    private func draft(_ item: CompanyMemoryItem? = nil) -> CompanyMemoryDraft {
        let identity = AccountWorkspaceIdentity(connectionID: "one", clientRevision: UUID(), historyRevision: UUID())
        return CompanyMemoryDraft(scope: AccountWorkspaceScope(identity: identity, liveRevision: UUID()),
                                  owner: CompanyOwner(account: "owner", historyGeneration: 1),
                                  companyID: "one", item: item)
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

        try form.beginSave(in: index)
        let saving = CompanyMemoryDraft.SaveStage.submitting(form.editID)
        XCTAssertNil(form.rejectedLimit(limit, during: uploading))
        XCTAssertNil(form.rejectedLimit(limit, during: .submitting(draft().editID)))
        XCTAssertNil(form.rejectedLimit(APIError.status(code: 503, message: "opc_limit"), during: saving))
        XCTAssertNil(form.rejectedLimit(APIError.status(code: 409, message: "opc_changed"), during: saving))
        XCTAssertFalse(form.ready(in: index))
        XCTAssertThrowsError(try form.beginSave(in: index))

        XCTAssertEqual(form.rejectedLimit(limit, during: saving), .text)
        XCTAssertEqual(form.value, submitted)
        XCTAssertEqual(form.attachment, file)
        XCTAssertTrue(form.ready(in: index))
        form.value.note = "Weekdays"
        try form.beginSave(in: index)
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
        XCTAssertNil(try page(paused: true).prepared(withdrawn, attachment: nil))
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
