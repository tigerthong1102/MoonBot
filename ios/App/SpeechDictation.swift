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
    private(set) var requestingPermission = false

    private var tiny: TinyDictation?
    private var selectedLocale: Locale?
    private var recognizer: SFSpeechRecognizer?
    private var audioEngine: AVAudioEngine?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var tapInstalled = false
    private var stopping = false
    /// Bumped on every start/stop so an authorization that finishes after
    /// the user already cancelled cannot open the mic.
    private var generation = 0
    private(set) var startTask: Task<Void, Never>?
    private var finalResultTimeout: Task<Void, Never>?
    private let deactivateAudio: () -> Void
    private let requestMicrophone: @MainActor () async -> Bool
    private var audioSessionActive = false

    init(requestMicrophone: @escaping @MainActor () async -> Bool = { await AVAudioApplication.requestRecordPermission() },
         deactivateAudio: @escaping () -> Void = {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }) {
        self.requestMicrophone = requestMicrophone
        self.deactivateAudio = deactivateAudio
    }

    enum Readiness {
        case ready, waiting, cancelled
    }

    typealias Check = @MainActor () -> Readiness

    func toggle(capturing base: String, readiness: @escaping Check = { .ready }) {
        if isListening || isStarting {
            stop()
        } else {
            start(base: base, readiness: readiness)
        }
    }

    private func start(base: String, readiness: @escaping Check) {
        guard !isListening, !isStarting else { return }
        error = nil
        self.base = base.trimmingCharacters(in: .whitespacesAndNewlines)
        transcript = ""
        isStarting = true
        generation += 1
        let gen = generation
        startTask = Task { await actuallyStart(generation: gen, readiness: readiness) }
    }

    func finish() {
        guard isListening else { stop(); return }
        guard finalResultTimeout == nil else { return }
        stopInput()
        tiny?.finish()
        recognitionRequest?.endAudio()
        let gen = generation
        let timeout = tiny == nil ? 1.5 : 8.0
        finalResultTimeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(timeout)) } catch { return }
            if self?.generation == gen { self?.stop() }
        }
    }

    func stop() {
        finalResultTimeout?.cancel()
        finalResultTimeout = nil
        startTask?.cancel()
        startTask = nil
        generation += 1
        requestingPermission = false
        isStarting = false
        stopping = true
        isListening = false
        teardown()
    }

    private func startFailed(_ message: LocalizedStringKey) {
        requestingPermission = false
        error = message
        isStarting = false
        teardown()
    }

    static func permissionReturnedToForeground(
        state: () -> UIApplication.State,
        readiness: Check = { .ready },
        pause: () async throws -> Void = { try await Task.sleep(for: .milliseconds(50)) }
    ) async -> Bool {
        for attempt in 0...30 {
            guard !Task.isCancelled else { return false }
            switch state() {
            case .active:
                switch readiness() {
                case .ready: return true
                case .cancelled: return false
                case .waiting: break
                }
            case .inactive: break
            default: return false
            }
            guard attempt < 30 else { return false }
            do { try await pause() } catch { return false }
        }
        return false
    }

    private func actuallyStart(generation gen: Int, readiness: Check) async {
        guard gen == generation, !Task.isCancelled else { return }
        requestingPermission = AVAudioApplication.shared.recordPermission == .undetermined
        let mic = await requestMicrophone()
        guard gen == generation, !Task.isCancelled else {
            return
        }
        guard mic else {
            startFailed(Self.micDeniedMessage)
            return
        }

        guard await mayBegin(generation: gen, readiness: readiness) else { return }
        selectedLocale = nil
        if UserDefaults.standard.object(forKey: TinyDictation.preference) as? Bool != false {
            let choice = UserDefaults.standard.string(forKey: TinyDictation.languagePreference)
            let tag = TinyDictation.selectedTag(
                device: TinyDictation.deviceLanguage,
                choice: choice
            )
            if tag == choice { selectedLocale = Locale(identifier: TinyDictation.systemTag(tag)) }
            let prepared = try? await TinyDictation.prepare(tag: tag)
            guard gen == generation, !Task.isCancelled else { return }
            guard await mayBegin(generation: gen, readiness: readiness) else { return }
            tiny = prepared
        }
        if tiny != nil {
            do {
                try beginCapture(generation: gen)
                isStarting = false
                return
            } catch {
                teardown()
                guard gen == generation, !Task.isCancelled else { return }
                guard await mayBegin(generation: gen, readiness: readiness) else { return }
            }
        }
        requestingPermission = SFSpeechRecognizer.authorizationStatus() == .notDetermined
        let authorization = await Self.requestSpeechAuthorization()
        guard gen == generation, !Task.isCancelled else { return }
        guard authorization == .authorized else {
            startFailed(Self.speechDeniedMessage)
            return
        }
        guard await mayBegin(generation: gen, readiness: readiness) else { return }
        do {
            try beginCapture(generation: gen)
            isStarting = false
        } catch CaptureError.noRecognizer {
            startFailed("Dictation isn't available for this language.")
        } catch {
            startFailed("Couldn't start the microphone.")
        }
    }

    private func mayBegin(generation gen: Int, readiness: Check) async -> Bool {
        let foreground = await Self.permissionReturnedToForeground(
            state: { UIApplication.shared.applicationState }, readiness: readiness
        )
        guard gen == generation, !Task.isCancelled else { return false }
        requestingPermission = false
        guard foreground else { stop(); return false }
        return true
    }

    static func requestSpeechAuthorization() async -> SFSpeechRecognizerAuthorizationStatus {
        await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { status in
                continuation.resume(returning: status)
            }
        }
    }


    private func beginCapture(generation gen: Int) throws {
        if let tiny {
            let (engine, input, format) = try openInput()
            try tiny.capture(input, format: format) { [weak self] text, final in
                guard let self, self.generation == gen, self.isListening else { return }
                if let text {
                    if !text.isEmpty { self.transcript = text }
                } else { self.error = "Couldn't transcribe that." }
                if final { self.stop() }
            }
            try startInput(engine)
            return
        }
        let candidates = Dictation.speechLocales(device: selectedLocale?.identifier ?? Locale.preferredLanguages.first,
                                               app: selectedLocale ?? AppLanguage.currentLocale,
                                               supported: SFSpeechRecognizer.supportedLocales())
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

        let (engine, input, format) = try openInput()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation
        if recognizer.supportsOnDeviceRecognition {
            request.requiresOnDeviceRecognition = true
        }

        recognitionRequest = request
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            request.append(buffer)
        }
        try startInput(engine)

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

    private func openInput() throws -> (AVAudioEngine, AVAudioInputNode, AVAudioFormat) {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement)
        try session.setActive(true, options: .notifyOthersOnDeactivation)
        audioSessionActive = true

        let engine = AVAudioEngine()
        audioEngine = engine

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0 else {
            throw CaptureError.silentInput
        }
        return (engine, input, format)
    }

    private func startInput(_ engine: AVAudioEngine) throws {
        tapInstalled = true
        engine.prepare()
        try engine.start()

        stopping = false
        isListening = true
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
        tiny?.cancel()
        tiny = nil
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
