import SwiftUI
import CompanionCore

@MainActor
struct PageReviewRequestView: View {
    @EnvironmentObject private var session: Session
    let hint: PageReviewHint
    let thread: String
    let message: String
    let connectionID: String?
    let revision: UUID
    let stream: UInt64
    var publishing = false

    var body: some View {
        if let connectionID, let bot = session.state.bots.first(where: { $0.threadId == thread }) {
            let source = PageReviewSource(connectionID: connectionID, revision: revision, stream: stream,
                                          botID: bot.id, thread: thread, message: message, hint: hint, publishing: publishing)
            PageReviewControls(source: source).id(source)
        }
    }
}

@MainActor
private struct PageReviewControls: View {
    @EnvironmentObject private var session: Session
    let source: PageReviewSource
    @State private var page: PageReviewCandidate?
    @State private var probed = false
    @State private var probing = false
    @State private var probeFailed = false
    @State private var choosing = false
    @State private var replacingExpired: UUID?

    private var publishing: Bool { source.publishing }
    private var request: PageReviewRequest? { session.pageReviewRequests[source] }
    private var requestLabel: LocalizedStringKey { publishing ? "private_publish_request" : "page_review_request" }
    private var checkLabel: LocalizedStringKey { publishing ? "private_publish_check" : "page_review_check" }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            if let receipt = request?.receipt {
                Text(statusLabel(receipt.state), tableName: "PageReview").font(.footnote)
                if ["pending", "reviewing", "executing"].contains(receipt.state) {
                    Button {
                        Task { await session.performPageReview(.check(receipt.id), for: source) }
                    } label: { Text(checkLabel, tableName: "PageReview") }
                } else if receipt.state == "expired" {
                    Button {
                        Task { await probe(showFailure: true, replacing: receipt.id) }
                    } label: { Text(requestLabel, tableName: "PageReview") }
                }
            } else if let page, request == nil || request?.manifest == page.manifest {
                Button {
                    replacingExpired = nil
                    choosing = true
                } label: { Text(requestLabel, tableName: "PageReview") }
            } else if probed {
                Button { Task { await probe(showFailure: true) } } label: { Text(checkLabel, tableName: "PageReview") }
            }
            if probeFailed || request?.failed == true {
                Text("page_review_unavailable", tableName: "PageReview").font(.footnote)
            }
        }
        .confirmationDialog(Text(requestLabel, tableName: "PageReview"),
                            isPresented: $choosing, titleVisibility: .visible, presenting: page) { candidate in
            // A fresh request needs a new audience decision. An uncertain POST retains its audience.
            let expired = replacingExpired
            if expired != nil || request == nil || request?.visibility == .owner {
                Button {
                    Task { await session.performPageReview(.submit(candidate, .owner, replacingExpired: expired), for: source) }
                } label: { Text("page_review_owner", tableName: "PageReview") }
            }
            if !publishing && (expired != nil || request == nil || request?.visibility == .shared) {
                Button {
                    Task { await session.performPageReview(.submit(candidate, .shared, replacingExpired: expired), for: source) }
                } label: { Text("page_review_public", tableName: "PageReview") }
            }
        } message: { candidate in
            let version = NSLocalizedString("page_review_version", tableName: "PageReview", comment: "")
            let note = NSLocalizedString(publishing ? "private_publish_note" : "page_review_note",
                                         tableName: "PageReview", comment: "")
            Text(verbatim: [candidate.title, String(format: version, candidate.rev), note].joined(separator: "\n"))
        }
        .disabled(probing || request?.busy == true)
        .accessibilityIdentifier(publishing ? "transcript.privatePublish" : "transcript.pageReview")
        .task { await probe(showFailure: false) }
    }

    private func probe(showFailure: Bool, replacing id: UUID? = nil) async {
        guard !probing, request?.receipt?.id == id else { return }
        probing = true
        defer { probing = false }
        let candidate = await session.pageReviewCandidate(source, replacingExpired: id)
        guard !Task.isCancelled else { return }
        probed = true
        page = candidate
        probeFailed = showFailure && (candidate == nil || (id == nil && request != nil && request?.manifest != candidate?.manifest))
        if let id, candidate != nil {
            replacingExpired = id
            choosing = true
        }
    }

    private func statusLabel(_ state: String) -> LocalizedStringKey {
        switch state {
        case "pending", "reviewing", "executing": return publishing ? "private_publish_pending" : "page_review_pending"
        case "published": return "private_publish_published"
        case "uncertain": return "private_publish_uncertain"
        case "reviewed": return "page_review_reviewed"
        default: return publishing ? "private_publish_closed" : "page_review_closed"
        }
    }
}
