import AVFoundation
import Speech

@MainActor
final class InboxVoiceCaption {
    private var recognizer: SFSpeechRecognizer?
    private var task: SFSpeechRecognitionTask?
    private var permission: Task<Void, Never>?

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
        guard permission == nil, task == nil, !language.isEmpty,
              language.utf8.count <= 35, pcm.utf8.count <= 2_645_336,
              let data = Data(base64Encoded: pcm), !data.isEmpty, data.count.isMultiple(of: 2),
              let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(data.count / 2)),
              let samples = buffer.int16ChannelData?[0] else { return false }
        buffer.frameLength = buffer.frameCapacity
        data.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples, count: data.count))
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized:
            return recognize(language: language, buffer: buffer, complete: complete)
        case .notDetermined:
            requestPermission(using: SpeechDictation.requestSpeechAuthorization) { [weak self] allowed in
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
        let options = Self.candidates(language, supported: SFSpeechRecognizer.supportedLocales())
        guard let engine = options.lazy.compactMap({ SFSpeechRecognizer(locale: $0) }).first(where: {
            $0.isAvailable && $0.supportsOnDeviceRecognition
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
        permission?.cancel()
        permission = nil
        task?.cancel()
        task = nil
        recognizer = nil
    }
}
