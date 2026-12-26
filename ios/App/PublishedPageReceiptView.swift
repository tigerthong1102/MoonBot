import CompanionCore
import SwiftUI
import UIKit

struct PublishedPageReceiptView: View {
    let receipt: PublishedPagePreview
    let validSource: Bool
    let currentPublicURL: @MainActor () -> URL?
    @Environment(\.openURL) private var openURL
    @State private var copied: URL?
    @State private var failedToOpen: URL?

    private var status: LocalizedStringKey {
        guard validSource else { return "published_page_unavailable" }
        switch receipt.state {
        case .live: return receipt.ownerOnly ? "published_page_private" : "published_page_public"
        case .uncertain: return "published_page_pending"
        case .unpublished: return "published_page_removed"
        case .limit: return "published_page_limit"
        case .unavailable: return "published_page_unavailable"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if receipt.title.isEmpty { Text("published_page_title", tableName: "PublishedPage").font(.headline) }
            else { Text(verbatim: receipt.title).font(.headline) }
            Label {
                Text(status, tableName: "PublishedPage")
            } icon: { Image(systemName: validSource && receipt.ownerOnly ? "lock" : "doc.text") }
            .font(.subheadline).foregroundStyle(.secondary)
            if validSource && receipt.ownerOnly && receipt.state != .live {
                Text("published_page_private", tableName: "PublishedPage").font(.caption)
            }
            if validSource, let url = currentPublicURL(), url == receipt.publicURL {
                Text(verbatim: url.absoluteString).font(.footnote).foregroundStyle(.secondary)
                    .environment(\.layoutDirection, .leftToRight)
                ViewThatFits(in: .horizontal) {
                    HStack { actions(url) }
                    VStack(alignment: .leading) { actions(url) }
                }
                if failedToOpen == url { Text("published_page_unavailable", tableName: "PublishedPage").font(.caption) }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("transcript.publishedPage")
    }

    @ViewBuilder private func actions(_ url: URL) -> some View {
        Button {
            guard currentPublicURL() == url else { return }
            UIPasteboard.general.setItems([["public.utf8-plain-text": url.absoluteString]], options: [.localOnly: true])
            copied = url
        } label: { Text(copied == url ? "published_page_copied" : "published_page_copy", tableName: "PublishedPage") }
        .accessibilityIdentifier("publishedPage.copy")
        Button {
            guard currentPublicURL() == url else { return }
            openURL(url) { accepted in failedToOpen = accepted ? nil : url }
        } label: {
            Text("published_page_open", tableName: "PublishedPage")
        }
        .accessibilityIdentifier("publishedPage.open")
    }
}

extension Session {
    /// A saved connection is not proof of a live session. Re-check the exact row and connection
    /// generation at the point of use; a receipt may be withdrawn or a device revoked after render.
    func livePublishedPageURL(_ receipt: PublishedPagePreview, threadID: String, messageID: String, connectionID: String?, revision: UUID, streamEpoch: UInt64) -> URL? {
        guard let connectionID, isCurrentPairedReadScope(connectionID: connectionID, revision: revision, streamEpoch: streamEpoch), let url = receipt.publicURL,
              state.bot(forThread: threadID) != nil || state.room(forThread: threadID) != nil,
              let rows = state.messages[threadID]?.filter({ $0.id == messageID }), rows.count == 1, let current = rows.first,
              current.validPublicationSource, current.publishedPage == receipt else { return nil }
        return url
    }
}
