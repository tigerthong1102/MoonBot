import AVFoundation
import Speech

@MainActor
final class InboxVoiceCaption {
    private var recognizer: SFSpeechRecognizer?
    private var task: SFSpeechRecognitionTask?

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
        let authorization = SFSpeechRecognizer.authorizationStatus()
        guard authorization != .denied, authorization != .restricted, task == nil,
              language.utf8.count <= 35, pcm.utf8.count <= 2_645_336,
              let data = Data(base64Encoded: pcm), !data.isEmpty, data.count.isMultiple(of: 2),
              let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(data.count / 2)),
              let samples = buffer.int16ChannelData?[0] else { return false }
        buffer.frameLength = buffer.frameCapacity
        data.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples, count: data.count))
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
        task?.cancel()
        task = nil
        recognizer = nil
    }
}
