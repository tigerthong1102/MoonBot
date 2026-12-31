import AVFoundation
import CompanionCore
import SwiftUI

struct VoiceClip {
    static let duration = 60
    static let bytesPerSecond = 16_000 * 2
    static let limit = duration * bytesPerSecond
    private(set) var pcm = Data()

    mutating func append(_ frame: Data) {
        let count = min(Self.limit - pcm.count, frame.count)
        pcm.append(frame.prefix(count - count % 2))
    }

    func attachment() -> PendingMessageAttachment? {
        guard !pcm.isEmpty else { return nil }
        var wav = Data("RIFF".utf8)
        func write<T: FixedWidthInteger>(_ value: T) {
            withUnsafeBytes(of: value.littleEndian) { wav.append(contentsOf: $0) }
        }
        write(UInt32(pcm.count + 36))
        wav.append(contentsOf: "WAVEfmt ".utf8)
        write(UInt32(16))
        write(UInt16(1))
        write(UInt16(1))
        write(UInt32(16_000))
        write(UInt32(Self.bytesPerSecond))
        write(UInt16(2))
        write(UInt16(16))
        wav.append(contentsOf: "data".utf8)
        write(UInt32(pcm.count))
        wav.append(pcm)
        return .init(data: wav, name: "voice-\(UUID().uuidString.prefix(8)).wav", mime: "audio/wav", kind: .file)
    }

    static func draft(_ original: String, adding caption: String) -> String {
        let text = caption.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return original }
        return original + (original.last?.isWhitespace == false ? " " : "") + text
    }
}

@MainActor
final class VoiceMessage: ObservableObject, Identifiable {
    struct Owner: Equatable {
        let connection: String
        let revision: UUID
        let conversation: String
        let thread: String
        let draft: Data
        let attachments: [UUID]
    }

    enum Phase { case idle, preparing, recording, review, closed }

    let owner: Owner
    let preview = VoicePreviewPlayer()
    @Published private(set) var phase = Phase.idle
    @Published private(set) var seconds = 0
    @Published private(set) var transcribing = false
    @Published private(set) var hasTranscript = false
    @Published var transcript = ""
    @Published var exceedsLimit = false
    @Published var error: LocalizedStringKey?
    private(set) var attachment: PendingMessageAttachment?
    private var clip = VoiceClip()
    private let caption = InboxVoiceCaption()
    private var capture: Task<Void, Never>?
    private var timer: Task<Void, Never>?
    private var engine: AVAudioEngine?
    private var audioActive = false
    private var awaitingMicrophone = false

    init(owner: Owner) { self.owner = owner }

    var requestingPermission: Bool { awaitingMicrophone || caption.requestingPermission }

    func record(readiness: @escaping SpeechDictation.Check,
                permission: @escaping @MainActor () async -> Bool = { await AVAudioApplication.requestRecordPermission() }) {
        guard phase == .idle, readiness() == .ready else { return }
        error = nil
        phase = .preparing
        awaitingMicrophone = AVAudioApplication.shared.recordPermission == .undetermined
        capture = Task { [weak self] in
            guard !Task.isCancelled, let self else { return }
            let allowed = await permission()
            let ready = await SpeechDictation.permissionReturnedToForeground(
                state: { UIApplication.shared.applicationState }, readiness: readiness
            )
            guard !Task.isCancelled, phase == .preparing else { return }
            awaitingMicrophone = false
            guard allowed, ready else {
                phase = .idle
                error = allowed ? "Couldn't start the microphone." : SpeechDictation.micDeniedMessage
                return
            }
            do {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.record, mode: .measurement)
                try session.setActive(true)
                audioActive = true
                let input = AVAudioEngine()
                let format = input.inputNode.outputFormat(forBus: 0)
                guard format.channelCount > 0, format.sampleRate > 0 else { throw CancellationError() }
                let frames = AsyncThrowingStream<Data, Error>.makeStream(bufferingPolicy: .bufferingOldest(96))
                try TinyDictation.installTap(on: input.inputNode, format: format, queue: frames.continuation)
                engine = input
                input.prepare()
                try input.start()
                phase = .recording
                timer = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(VoiceClip.duration)) } catch { return }
                    self?.finish()
                }
                for try await frame in frames.stream {
                    guard !Task.isCancelled, phase == .recording else { return }
                    clip.append(frame)
                    let elapsed = clip.pcm.count / VoiceClip.bytesPerSecond
                    if seconds != elapsed { seconds = elapsed }
                    if clip.pcm.count == VoiceClip.limit { finish(); return }
                }
            } catch {
                guard !Task.isCancelled else { return }
                stopInput()
                clip = VoiceClip()
                seconds = 0
                phase = .idle
                self.error = "Couldn't start the microphone."
            }
        }
    }

    private func stopInput() {
        timer?.cancel()
        timer = nil
        capture?.cancel()
        capture = nil
        awaitingMicrophone = false
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        engine = nil
        if audioActive {
            audioActive = false
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    func finish() {
        guard phase == .recording else { return }
        stopInput()
        attachment = clip.attachment()
        seconds = (clip.pcm.count + VoiceClip.bytesPerSecond - 1) / VoiceClip.bytesPerSecond
        phase = attachment == nil ? .idle : .review
        if attachment == nil { error = "Couldn't start the microphone." }
    }

    func play() {
        guard phase == .review, let attachment else { return }
        if preview.player != nil { preview.stop(); return }
        error = nil
        do { try preview.play(attachment.data, request: preview.begin()) }
        catch { self.error = "The generated audio could not be played." }
    }

    func toggleCaption() {
        guard phase == .review, transcript.isEmpty else { return }
        if transcribing {
            caption.stop()
            transcribing = false
            return
        }
        error = nil
        transcribing = caption.start(language: TinyDictation.deviceLanguage, samples: clip.pcm) { [weak self] text in
            guard let self, phase == .review, transcribing else { return }
            transcribing = false
            guard transcript.isEmpty else { return }
            guard let text, !text.isEmpty else { error = "Couldn't transcribe that."; return }
            transcript = text
            hasTranscript = true
        }
        if !transcribing { error = "Couldn't transcribe that." }
    }

    func close() {
        phase = .closed
        stopInput()
        preview.stop()
        caption.stop()
        transcribing = false
        transcript = ""
        hasTranscript = false
        clip = VoiceClip()
        attachment = nil
    }
}

struct VoiceMessageSheet: View {
    @ObservedObject var message: VoiceMessage
    let readiness: SpeechDictation.Check
    let add: () -> Void
    let discard: () -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 22) {
                    Image(systemName: "waveform")
                        .font(.system(size: 48))
                        .foregroundStyle(message.phase == .recording ? Color.red : Color.accentColor)
                        .accessibilityHidden(true)
                    Text(verbatim: String(format: "%02d:%02d / 01:00", message.seconds / 60, message.seconds % 60))
                        .font(.title.monospacedDigit())
                    switch message.phase {
                    case .idle:
                        Button { message.record(readiness: readiness) } label: {
                            Label("Voice", systemImage: "record.circle")
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(.red)
                        .accessibilityIdentifier("voice-record")
                    case .preparing: ProgressView()
                    case .recording:
                        Text("Listening…")
                        Button { message.finish() } label: {
                            Label { Text("Stop", tableName: "AccountWorkspace") } icon: { Image(systemName: "stop.fill") }
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(.red)
                        .accessibilityIdentifier("voice-stop")
                    case .review: review
                    case .closed: EmptyView()
                    }
                    if message.exceedsLimit {
                        Text("Attachments exceed the limit. Remove a file or use smaller photos.", tableName: "DirectChat")
                    }
                    if let error = message.error {
                        Text(error).foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(24)
                .controlSize(.large)
            }
            .navigationTitle("Voice")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", role: .cancel, action: discard)
                }
            }
        }
        .onDisappear { message.close() }
    }

    private var review: some View {
        VStack(spacing: 18) {
            VoicePlayback(player: message.preview, play: message.play)
            if message.transcribing {
                ProgressView { Text("Transcript", tableName: "PhoneTwin") }
                Button(action: message.toggleCaption) { Text("Stop", tableName: "AccountWorkspace") }
            } else if !message.hasTranscript {
                Button(action: message.toggleCaption) {
                    Label { Text("Transcript", tableName: "PhoneTwin") } icon: { Image(systemName: "text.bubble") }
                }
                .accessibilityIdentifier("voice-transcribe")
            } else {
                TextField(text: $message.transcript, axis: .vertical) { Text("Transcript", tableName: "PhoneTwin") }
                    .lineLimit(2...6)
                    .textFieldStyle(.roundedBorder)
            }
            Button(action: add) { Label("Add to draft", systemImage: "paperclip") }
                .buttonStyle(.borderedProminent)
                .disabled(message.transcribing)
                .accessibilityIdentifier("voice-attach")
            Button(role: .destructive, action: discard) { Label("Delete", systemImage: "trash") }
        }
    }
}

private struct VoicePlayback: View {
    @ObservedObject var player: VoicePreviewPlayer
    let play: () -> Void

    var body: some View {
        Button(action: play) {
            if player.player == nil {
                Label("Preview voice", systemImage: "play.fill")
            } else {
                Label { Text("Stop", tableName: "AccountWorkspace") } icon: { Image(systemName: "stop.fill") }
            }
        }
        .buttonStyle(.bordered)
        .accessibilityIdentifier("voice-play")
    }
}
