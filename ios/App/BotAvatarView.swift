// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import UIKit
import CompanionCore

/// An agent identity image fetched from the paired computer with the device
/// bearer token. The mascot is deterministic fallback for missing, stale, or
/// undecodable attachments, so identity never becomes an empty placeholder.
struct BotAvatarView: View {
    let bot: Bot
    let size: CGFloat
    var state: MausState = .idle
    var animated = false
    var comets = false

    @EnvironmentObject private var session: Session
    @ObservedObject private var chiefAvatarPreferences = ChiefAvatarPreferences.shared
    @ObservedObject private var looks = PhoneBotLooks.shared
    private struct LocalID: Hashable {
        let file: BotLookFile?
        let version: Int
    }
    private var localID: LocalID { LocalID(file: session.botLookFile(bot), version: looks.version) }
    @State private var local: (id: LocalID, photo: UIImage?, mascot: String?)?
    @State private var image: UIImage?
    @State private var loadedScope: AvatarImageScope?
    @State private var failed = false

    private var style: AgentAvatarStyle {
        chiefAvatarPreferences.style(for: bot, identity: session.chiefAvatarIdentity(for: bot),
                                     mobile: session.isMobileAccount)
    }
    private var scope: AvatarImageScope? { session.avatarScope(for: bot, style: style) }
    private var crop: AvatarCrop { style.crop }
    private var currentImage: UIImage? {
        guard let scope, loadedScope == scope else { return nil }
        return image
    }
    private var outcome: BotAvatarOutcome {
        resolveBotAvatarOutcome(
            crop: crop, hasUrl: style.url != nil, imageDecoded: currentImage != nil,
            failed: loadedScope == scope && failed)
    }

    var body: some View {
        Group {
            if let local, local.id == localID, let image = local.photo {
                Image(uiImage: image).resizable().scaledToFill().frame(width: size, height: size).clipShape(Circle())
            } else if let local, local.id == localID, let body = local.mascot {
                MausAvatar(color: style.color, size: size, bodyId: body, state: state, animated: animated, comets: comets)
            } else {
                switch outcome {
                case .flatImage: flatImage
                case .gradientMascot: mascot
                }
            }
        }
        .frame(width: size, height: size)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(bot.name) avatar")
        .task(id: localID) { [identity = localID] in
            local = nil
            guard let file = identity.file else { return }
            let result = await Task.detached(priority: .utility) { file.read() }.value
            guard !Task.isCancelled, identity == localID, let result else { return }
            local = (identity, result.photo.flatMap { UIImage(data: $0) }, result.mascot)
        }
        .task(id: scope) { [request = scope] in
            image = nil
            loadedScope = nil
            failed = false
            guard let request, request == scope, request.style.crop != .mascot,
                  request.style.url != nil else { return }
            let data = await session.avatarData(for: bot)
            guard !Task.isCancelled, scope == request else { return }
            loadedScope = request
            guard let data, let decoded = Self.decode(data) else {
                failed = true
                return
            }
            image = decoded
        }
    }

    @ViewBuilder
    private func attachment(_ image: UIImage) -> some View {
        if image.images == nil {
            Image(uiImage: image)
                .resizable()
                .scaledToFill()
        } else {
            AnimatedAttachmentView(image: image)
        }
    }

    private static func decode(_ data: Data) -> UIImage? {
        if let animation = AnimatedImageDecoder.decode(data) {
            let frames = animation.frames.map { UIImage(cgImage: $0) }
            if let animated = UIImage.animatedImage(with: frames, duration: animation.duration) {
                return animated
            }
        }
        return UIImage(data: data)
    }

    @ViewBuilder private var flatImage: some View {
        if let image = currentImage {
            attachment(image)
                .frame(width: size, height: size)
                .clipShape(mask)
        }
    }

    private var mascot: some View {
        MausAvatar(
            color: style.color, size: size, bodyId: style.body,
            state: state, animated: animated, comets: comets)
    }

    private var mask: AnyShape {
        switch crop {
        case .circle: AnyShape(Circle())
        case .rounded: AnyShape(RoundedRectangle(cornerRadius: size * 0.22, style: .continuous))
        case .square, .mascot: AnyShape(Rectangle())
        }
    }
}

private struct AnimatedAttachmentView: UIViewRepresentable {
    let image: UIImage

    func makeUIView(context: Context) -> UIImageView {
        let view = UIImageView(image: image)
        view.contentMode = .scaleAspectFill
        view.clipsToBounds = true
        view.isAccessibilityElement = false
        for axis in [NSLayoutConstraint.Axis.horizontal, .vertical] {
            view.setContentHuggingPriority(.defaultLow, for: axis)
            view.setContentCompressionResistancePriority(.defaultLow, for: axis)
        }
        view.startAnimating()
        return view
    }

    func updateUIView(_ view: UIImageView, context: Context) {
        guard view.image !== image else { return }
        view.image = image
        view.startAnimating()
    }
}

struct ChatAvatarView: View {
    let chat: Chat
    let size: CGFloat
    var state: MausState = .idle
    var animated = false
    var comets = false

    var body: some View {
        switch chat {
        case let .bot(bot):
            BotAvatarView(bot: bot, size: size, state: state, animated: animated, comets: comets)
        case .room:
            MausAvatar(color: "blue", size: size, state: state, animated: animated, comets: comets)
        }
    }
}
