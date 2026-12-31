import AVFoundation
import Speech
import UIKit

@MainActor
final class InboxVoiceCaption {
    private var recognizer: SFSpeechRecognizer?
    private var task: SFSpeechRecognitionTask?
    private var permission: Task<Void, Never>?
    private var processing: Task<Void, Never>?
    private var requestID: UUID?
    private let transcribe: @MainActor (String, Data) async -> String?

    var requestingPermission: Bool { permission != nil }

    init(transcribe: @escaping @MainActor (String, Data) async -> String? = { tag, pcm in
        guard UserDefaults.standard.object(forKey: TinyDictation.preference) as? Bool != false else { return nil }
        return try? await TinyDictation.caption(tag: tag, pcm: pcm)
    }) {
        self.transcribe = transcribe
    }

    static func candidates(_ language: String, supported: Set<Locale>) -> [Locale] {
        let locale = Locale(identifier: language)
        guard let code = locale.language.languageCode, !language.isEmpty else { return [] }
        let preferred = [locale, Locale.current, Locale(identifier: "en-US")]
        let matches: (Locale) -> Bool = {
            $0.language.languageCode == code && $0.language.script == locale.language.script
        }
        return preferred.filter(matches) + supported.filter(matches).sorted { $0.identifier < $1.identifier }
    }

    func start(language: String, pcm: String, complete: @escaping @MainActor (String?) -> Void) -> Bool {
        guard pcm.utf8.count <= 2_645_336, let data = Data(base64Encoded: pcm) else { return false }
        return start(language: language, samples: data, complete: complete)
    }

    func start(language: String, samples: Data, complete: @escaping @MainActor (String?) -> Void) -> Bool {
        guard requestID == nil, permission == nil, !language.isEmpty, language.utf8.count <= 35,
              !samples.isEmpty, samples.count.isMultiple(of: 2), samples.count <= 62 * 32_000 else { return false }
        let tag = TinyDictation.selectedTag(device: language, choice: UserDefaults.standard.string(forKey: TinyDictation.languagePreference))
        let id = UUID()
        requestID = id
        let finish: @MainActor (String?) -> Void = { [weak self] text in
            guard let self, requestID == id else { return }
            stop()
            complete(text)
        }
        processing = Task { [weak self, transcribe] in
            guard !Task.isCancelled else { return }
            let text = await transcribe(tag, samples)?.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !Task.isCancelled, let self, requestID == id else { return }
            processing = nil
            if let text, !text.isEmpty { finish(text) }
            else if !fallback(language: TinyDictation.systemTag(tag), data: samples, complete: finish) { finish(nil) }
        }
        return true
    }

    private func fallback(language: String, data: Data, complete: @escaping @MainActor (String?) -> Void) -> Bool {
        guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(data.count / 2)),
              let samples = buffer.int16ChannelData?[0] else { return false }
        buffer.frameLength = buffer.frameCapacity
        data.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples, count: data.count))
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized:
            return recognize(language: language, buffer: buffer, complete: complete)
        case .notDetermined:
            requestPermission(using: {
                let status = await SpeechDictation.requestSpeechAuthorization()
                let ready = await SpeechDictation.permissionReturnedToForeground(state: { UIApplication.shared.applicationState })
                return ready ? status : .denied
            }) { [weak self] allowed in
                guard let self else { return }
                if !allowed || !recognize(language: language, buffer: buffer, complete: complete) {
                    complete(nil)
                }
            }
            return true
        default:
            return false
        }
    }

    func requestPermission(using request: @escaping @MainActor () async -> SFSpeechRecognizerAuthorizationStatus,
                           then resume: @escaping @MainActor (Bool) -> Void) {
        permission = Task { [weak self] in
            guard !Task.isCancelled else { return }
            let result = await request()
            guard !Task.isCancelled, let self else { return }
            permission = nil
            resume(result == .authorized)
        }
    }

    private func recognize(language: String, buffer: AVAudioPCMBuffer,
                           complete: @escaping @MainActor (String?) -> Void) -> Bool {
        let expected = Locale(identifier: language).language
        let options = Self.candidates(language, supported: SFSpeechRecognizer.supportedLocales())
        guard let engine = options.lazy.compactMap({ SFSpeechRecognizer(locale: $0) }).first(where: {
            $0.isAvailable && $0.supportsOnDeviceRecognition &&
            $0.locale.language.languageCode == expected.languageCode && $0.locale.language.script == expected.script
        }) else { return false }
        // A voice attachment must never be submitted to a remote transcription service.
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        request.addsPunctuation = true
        recognizer = engine
        task = engine.recognitionTask(with: request) { result, error in
            guard error != nil || result?.isFinal == true else { return }
            let text = error == nil ? result?.bestTranscription.formattedString : nil
            Task { @MainActor in complete(text) }
        }
        request.append(buffer)
        request.endAudio()
        return true
    }

    func stop() {
        requestID = nil
        processing?.cancel()
        processing = nil
        permission?.cancel()
        permission = nil
        task?.cancel()
        task = nil
        recognizer = nil
    }
}
