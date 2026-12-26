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
                }
            } else if let page, request == nil || request?.manifest == page.manifest {
                // An uncertain POST can be repeated only via explicit confirmation of its original audience.
                Button { choosing = true } label: { Text(requestLabel, tableName: "PageReview") }
                    .confirmationDialog(Text(requestLabel, tableName: "PageReview"),
                                        isPresented: $choosing, titleVisibility: .visible) {
                        if request == nil || request?.visibility == .owner {
                            Button {
                                Task { await session.performPageReview(.submit(page, .owner), for: source) }
                            } label: { Text("page_review_owner", tableName: "PageReview") }
                        }
                        if !publishing && (request == nil || request?.visibility == .shared) {
                            Button {
                                Task { await session.performPageReview(.submit(page, .shared), for: source) }
                            } label: { Text("page_review_public", tableName: "PageReview") }
                        }
                    } message: {
                        let version = NSLocalizedString("page_review_version", tableName: "PageReview", comment: "")
                        let note = NSLocalizedString(publishing ? "private_publish_note" : "page_review_note",
                                                     tableName: "PageReview", comment: "")
                        Text(verbatim: [page.title, String(format: version, page.rev), note].joined(separator: "\n"))
                    }
            } else if probed {
                Button { Task { await probe(showFailure: true) } } label: { Text(checkLabel, tableName: "PageReview") }
            }
            if probeFailed || request?.failed == true {
                Text("page_review_unavailable", tableName: "PageReview").font(.footnote)
            }
        }
        .disabled(probing || request?.busy == true)
        .accessibilityIdentifier(publishing ? "transcript.privatePublish" : "transcript.pageReview")
        .task { await probe(showFailure: false) }
    }

    private func probe(showFailure: Bool) async {
        guard !probing, request?.receipt == nil else { return }
        probing = true
        defer { probing = false }
        let candidate = await session.pageReviewCandidate(source)
        guard !Task.isCancelled else { return }
        probed = true
        page = candidate
        probeFailed = showFailure && (candidate == nil || (request != nil && request?.manifest != candidate?.manifest))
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
