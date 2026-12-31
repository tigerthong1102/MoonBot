// Modified for StartupBot; original copyright and license retained.
import AVFoundation
import Combine
import Speech
import CompanionCore
import SwiftUI
import UIKit

@MainActor
final class SpeechDictation: ObservableObject {
    private static let cancellationCodes: [String: Set<Int>] = [
        "kLSRErrorDomain": [209, 216],
        "kAFAssistantErrorDomain": [216],
    ]

    @Published private(set) var isListening = false
    /// True from `start` until capture is running or the attempt fails.
    /// Publishing it keeps the frozen composer base protected while the
    /// system permission sheets are still in flight.
    @Published private(set) var isStarting = false
    @Published private(set) var transcript = ""
    @Published private(set) var error: LocalizedStringKey?

    private(set) var base = ""

    private var recognizer: SFSpeechRecognizer?
    private var audioEngine: AVAudioEngine?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var tapInstalled = false
    private var stopping = false
    /// Bumped on every start/stop so an authorization that finishes after
    /// the user already cancelled cannot open the mic.
    private var generation = 0
    private var startTask: Task<Void, Never>?
    private var finalResultTimeout: Task<Void, Never>?
    private let deactivateAudio: () -> Void
    private var audioSessionActive = false

    init(deactivateAudio: @escaping () -> Void = {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }) {
        self.deactivateAudio = deactivateAudio
    }

    func toggle(capturing base: String, validate: (@MainActor () -> Bool)? = nil) {
        if isListening || isStarting {
            stop()
        } else {
            start(base: base, validate: validate)
        }
    }

    private func start(base: String, validate: (@MainActor () -> Bool)?) {
        guard !isListening, !isStarting else { return }
        error = nil
        self.base = base.trimmingCharacters(in: .whitespacesAndNewlines)
        transcript = ""
        isStarting = true
        generation += 1
        let gen = generation
        startTask = Task { await actuallyStart(generation: gen, validate: validate) }
    }

    func finish() {
        guard isListening else { stop(); return }
        guard finalResultTimeout == nil else { return }
        stopInput()
        recognitionRequest?.endAudio()
        let gen = generation
        finalResultTimeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
            if self?.generation == gen { self?.stop() }
        }
    }

    func stop() {
        finalResultTimeout?.cancel()
        finalResultTimeout = nil
        startTask?.cancel()
        startTask = nil
        generation += 1
        isStarting = false
        stopping = true
        isListening = false
        teardown()
    }


    static func permissionReturnedToForeground(
        state: () -> UIApplication.State,
        pause: () async throws -> Void = { try await Task.sleep(for: .milliseconds(50)) }
    ) async -> Bool {
        for _ in 0..<30 {
            guard !Task.isCancelled else { return false }
            switch state() {
            case .active: return true
            case .inactive:
                do { try await pause() } catch { return false }
            default: return false
            }
        }
        return !Task.isCancelled && state() == .active
    }

    private func actuallyStart(generation gen: Int, validate: (@MainActor () -> Bool)?) async {
        guard gen == generation, !Task.isCancelled else { return }
        let speech = await Self.requestSpeechAuthorization()
        guard gen == generation, !Task.isCancelled else {
            return
        }
        guard speech == .authorized else {
            isStarting = false
            error = Self.speechDeniedMessage
            return
        }

        let mic = await AVAudioApplication.requestRecordPermission()
        guard gen == generation, !Task.isCancelled else {
            return
        }
        guard mic else {
            isStarting = false
            error = Self.micDeniedMessage
            return
        }

        if let validate {
            let foreground = await Self.permissionReturnedToForeground(state: { UIApplication.shared.applicationState })
            guard gen == generation, !Task.isCancelled else { return }
            guard foreground, validate() else { stop(); return }
        }
        guard UIApplication.shared.applicationState == .active else {
            stop()
            return
        }
        do {
            try beginCapture(generation: gen)
            isStarting = false
        } catch CaptureError.noRecognizer {
            isStarting = false
            error = "Dictation isn't available for this language."
            teardown()
        } catch {
            isStarting = false
            self.error = "Couldn't start the microphone."
            teardown()
        }
    }

    static func requestSpeechAuthorization() async -> SFSpeechRecognizerAuthorizationStatus {
        await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { status in
                continuation.resume(returning: status)
            }
        }
    }


    private func beginCapture(generation gen: Int) throws {
        let candidates = Dictation.speechLocales(device: Locale.preferredLanguages.first,
                                               app: AppLanguage.currentLocale, supported: SFSpeechRecognizer.supportedLocales())
        let recognizer = candidates.lazy.compactMap { locale -> SFSpeechRecognizer? in
            guard let service = SFSpeechRecognizer(locale: locale), service.isAvailable,
                  service.locale.language.languageCode == locale.language.languageCode,
                  service.locale.language.script == locale.language.script else { return nil }
            return service
        }.first
        guard let recognizer else {
            throw CaptureError.noRecognizer
        }
        self.recognizer = recognizer

        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement)
        try session.setActive(true, options: .notifyOthersOnDeactivation)
        audioSessionActive = true

        let engine = AVAudioEngine()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation
        if recognizer.supportsOnDeviceRecognition {
            request.requiresOnDeviceRecognition = true
        }

        audioEngine = engine
        recognitionRequest = request

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0 else {
            throw CaptureError.silentInput
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            request.append(buffer)
        }
        tapInstalled = true
        engine.prepare()
        try engine.start()

        stopping = false
        isListening = true

        recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, recognitionError in
            Task { @MainActor in
                self?.handle(
                    result: result,
                    recognitionError: recognitionError,
                    generation: gen
                )
            }
        }
    }

    private func handle(
        result: SFSpeechRecognitionResult?,
        recognitionError: Error?,
        generation gen: Int
    ) {
        guard gen == generation, !stopping, isListening else { return }
        if let result {
            transcript = Dictation.revisedTranscript(transcript, hypothesis: result.bestTranscription.formattedString)
            if result.isFinal {
                stop()
                return
            }
        }
        guard let recognitionError else { return }
        let ns = recognitionError as NSError
        if Self.cancellationCodes[ns.domain]?.contains(ns.code) == true {
            stop()
            return
        }
        self.error = "Couldn't transcribe that."
        stop()
    }

    private func stopInput() {
        if let engine = audioEngine {
            if tapInstalled {
                engine.inputNode.removeTap(onBus: 0)
                tapInstalled = false
            }
            if engine.isRunning { engine.stop() }
        }
        audioEngine = nil
        if audioSessionActive {
            audioSessionActive = false
            deactivateAudio()
        }
    }

    private func teardown() {
        stopInput()
        recognitionTask?.cancel()
        recognitionTask = nil
        recognitionRequest?.endAudio()
        recognitionRequest = nil
        recognizer = nil
    }

    private enum CaptureError: Error {
        case silentInput
        case noRecognizer
    }

    static let speechDeniedMessage: LocalizedStringKey =
        "Dictation needs Speech Recognition access. Enable it in Settings → StartupBot."
    static let micDeniedMessage: LocalizedStringKey =
        "Dictation needs Microphone access. Enable it in Settings → StartupBot."
}
