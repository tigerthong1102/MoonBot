// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import PhotosUI
import SwiftUI

struct AgentProfileView: View {
    static let variantWarning: LocalizedStringResource = "Once a direct message starts using this setting, the computer skips automatic recall into other chats, memory capture, skill review, generated titles and work-bot suggestions for this thread. It summarizes locally. Changing models later does not restore these features. Start a new ordinary chat to use them."
    static let variantLimits: LocalizedStringResource = "If the engine becomes unavailable, choose again. Sharing, groups and tools can still send content elsewhere. Existing copies and running jobs are unaffected."

    let bot: Bot

    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var title: String
    @State private var description: String
    @State private var notifications: Bool
    @State private var crop: AvatarCrop
    @State private var voice: String
    @State private var speakReplies: Bool
    @State private var photo: PhotosPickerItem?
    @State private var prompt = ""
    @State private var voices: [Voice] = []
    @State private var config: ConfigStatus?
    @State private var instances: [Instance] = []
    @State private var modelsLoaded = false
    @State private var modelDraft: ModelSelection
    private var selectedInstanceID: String { modelDraft.instanceId }
    private var selectedModelID: String { modelDraft.model }
    @State private var savedBot: Bot
    private var savedModel: ModelSelection { savedBot.currentTaskModelSelection }
    private var selectionUnchanged: Bool {
        savedBot.id == bot.id && savedBot.threadId == bot.threadId &&
            session.state.bot(bot.id)?.stillShowsSelection(from: savedBot) == true
    }
    @State private var modelChangeUnconfirmed = false
    @State private var busy = false
    @StateObject private var voicePreview = VoicePreviewPlayer()
    @State private var baseline: ProfileFormSnapshot

    @State private var revision: UUID

    init(bot: Bot, revision: UUID) {
        _revision = State(initialValue: revision)
        self.bot = bot
        _name = State(initialValue: bot.name)
        _title = State(initialValue: bot.title)
        _description = State(initialValue: bot.description)
        _notifications = State(initialValue: bot.notifications)
        _crop = State(initialValue: bot.avatarCrop ?? .mascot)
        _voice = State(initialValue: bot.voice ?? "")
        _speakReplies = State(initialValue: bot.speakReplies == true)
        _modelDraft = State(initialValue: bot.currentTaskModelSelection)
        _savedBot = State(initialValue: bot)
        _baseline = State(initialValue: ProfileFormSnapshot(bot: bot))
    }

    private var current: Bot { session.state.bot(bot.id)?.projected(forThread: bot.threadId) ?? bot }
    private var imageGenerationReady: Bool { config?.imageGen?.configured == true }
    private var voiceConfigured: Bool { config?.isTTSConfigured == true }
    private var hasWorkspaceDefaultVoice: Bool { config?.hasWorkspaceDefaultVoice == true }
    private var selectedVoiceCanSpeak: Bool { config?.canSpeak(agentVoice: voice) == true }
    private var selectedInstance: Instance? {
        instances.first { $0.instanceId == selectedInstanceID }
    }
    private var availableInstances: [Instance] { instances.filter(\.snapshot.isAvailable) }
    private var instanceChoices: [Instance] {
        guard let currentInstance = instances.first(where: { $0.instanceId == savedModel.instanceId }),
              !currentInstance.snapshot.isAvailable
        else { return availableInstances }
        return [currentInstance] + availableInstances
    }
    private var selectedModelChoices: [ModelChoice] {
        guard let instance = selectedInstance else {
            return selectedModelID.isEmpty ? [] : [ModelChoice(id: selectedModelID, label: selectedModelID)]
        }
        var seen = Set<String>()
        var choices: [ModelChoice] = []
        let defaultOption = instance.models.options.first { $0.id == instance.models.default }
        if !instance.models.default.isEmpty {
            seen.insert(instance.models.default)
            choices.append(ModelChoice(
                id: instance.models.default,
                label: defaultOption?.label ?? instance.models.default
            ))
        }
        for option in instance.models.options where seen.insert(option.id).inserted {
            choices.append(ModelChoice(id: option.id, label: option.label))
        }
        if !selectedModelID.isEmpty, seen.insert(selectedModelID).inserted {
            choices.append(ModelChoice(id: selectedModelID, label: selectedModelID))
        }
        return choices
    }
    private var effortLevels: [String] {
        var seen = Set<String>()
        return (selectedInstance?.capabilities?.effortLevels ?? []).filter {
            !$0.isEmpty && seen.insert($0).inserted
        }
    }
    private var variants: [ModelVariant] {
        session.isMobileAccount ? [] : selectedInstance?.offeredVariants(for: selectedModelID) ?? []
    }

    private var needsIndependentSelection: Bool {
        modelDraft.variant != nil && current.tasks?.first(where: { $0.threadId == bot.threadId })?.hasIndependentVariant != true
    }

    private var canApplyModel: Bool {
        guard selectionUnchanged, modelsLoaded, current.busy != true,
              let selectedInstance, selectedInstance.snapshot.isAvailable
        else { return false }
        guard !selectedInstance.models.options.contains(where: { $0.id == selectedModelID && ($0.orgBlocked == true || $0.needsCliUpdate != nil) }) else { return false }
        let modelIsOffered = selectedModelID == selectedInstance.models.default
            || selectedInstance.models.options.contains { $0.id == selectedModelID }
        let effortIsOffered = modelDraft.effort.map(effortLevels.contains) ?? true
        if let variant = modelDraft.variant {
            guard modelDraft.effort == nil, variants.contains(where: { $0.id.utf8.elementsEqual(variant.utf8) }) else { return false }
        }
        return modelIsOffered && effortIsOffered && (!modelDraft.exactlyMatches(savedModel) || needsIndependentSelection)
    }
    private var usesSystemVoices: Bool { config?.voiceProvider == .system }

    @ViewBuilder private var reasoningControls: some View {
        if !session.isMobileAccount && (!variants.isEmpty || modelDraft.variant != nil) {
            Picker("Model variant", selection: Binding<Data?>(
                get: { modelDraft.variant.map { Data($0.utf8) } },
                set: { modelDraft.variant = $0.map { String(decoding: $0, as: UTF8.self) } }
            )) {
                Text("Do not request a variant").tag(Data?.none)
                if let stored = modelDraft.variant, !variants.contains(where: { $0.id.utf8.elementsEqual(stored.utf8) }) {
                    Text(verbatim: stored).tag(Optional(Data(stored.utf8))).disabled(true)
                }
                ForEach(variants) { variant in
                    Text(verbatim: variant.label == variant.id ? variant.id : "\(variant.label) · \(variant.id)")
                        .tag(Optional(Data(variant.id.utf8)))
                }
            }
            .disabled(busy || modelDraft.effort != nil)
            if let stored = modelDraft.variant, !variants.contains(where: { $0.id.utf8.elementsEqual(stored.utf8) }) {
                Text("The saved variant is unavailable for selection.")
            }
            Text("Omitting a variant does not reset the running session.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }

        if !effortLevels.isEmpty || modelDraft.effort != nil {
            Picker("Reasoning effort", selection: $modelDraft.effort) {
                Text("Default").tag(String?.none)
                if let stored = modelDraft.effort, !effortLevels.contains(stored) {
                    Text(verbatim: stored).tag(Optional(stored)).disabled(true)
                }
                ForEach(effortLevels, id: \.self) { level in
                    Text(effortLabel(level)).tag(Optional(level))
                }
            }
            .disabled(busy || modelDraft.variant != nil)
        }
    }

    var body: some View {
        Group {
            if revision == session.clientRevision {
                profile
            } else {
                Text("Connection changed. Reopen the profile.").onAppear { dismiss() }
            }
        }
    }

    private var profile: some View {
        NavigationStack {
            Form {
                if session.canAdminister || session.isMobileAccount {
                    Section {
                        if selectionUnchanged, !session.isMobileAccount, let stored = savedModel.variant {
                            LabeledContent("Saved variant") { Text(verbatim: stored) }
                        }
                        if !selectionUnchanged {
                            Text("The thread or its model changed. Reopen the profile to see the current selection.")
                        } else if !modelsLoaded {
                            HStack {
                                Text("Loading models")
                                Spacer()
                                ProgressView()
                            }
                        } else if instanceChoices.isEmpty {
                            Label("No model providers are available", systemImage: "exclamationmark.triangle")
                                .foregroundStyle(.secondary)
                        } else {
                            if !session.isMobileAccount {
                                Picker("Provider", selection: Binding(get: { selectedInstanceID }, set: selectDefaults)) {
                                    if !instances.contains(where: { $0.instanceId == selectedInstanceID }) {
                                        Text("Current provider (unavailable)")
                                            .tag(selectedInstanceID)
                                            .disabled(true)
                                    }
                                    ForEach(instanceChoices) { instance in
                                        Text(instanceLabel(instance))
                                            .tag(instance.instanceId)
                                            .disabled(!instance.snapshot.isAvailable)
                                    }
                                }
                                .disabled(busy)
                            }

                            Picker("Model", selection: Binding(get: { selectedModelID }, set: selectModel)) {
                                ForEach(selectedModelChoices) { option in
                                    Text(option.label).tag(option.id)
                                        .disabled(session.isMobileAccount && selectedInstance?.models.options.contains { $0.id == option.id } != true)
                                }
                            }
                            .disabled(busy || selectedInstance?.snapshot.isAvailable != true)

                            reasoningControls
                            if modelDraft.variant != nil {
                                if needsIndependentSelection && modelDraft.exactlyMatches(savedModel) {
                                    Text("Apply again to confirm this variant for this thread.")
                                }
                                Text("Applying a variant gives this thread its own model. Later changes to the bot default will not update it.")
                                    .font(.footnote)
                            }

                            if modelDraft.variant != nil {
                                Text(verbatim: AppLanguage.message(Self.variantWarning))
                                    .fixedSize(horizontal: false, vertical: true)
                                Text(verbatim: AppLanguage.message(Self.variantLimits))
                                    .fixedSize(horizontal: false, vertical: true)
                            }

                            if current.busy == true {
                                Label("Stop this bot before changing its model.", systemImage: "hourglass")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            } else if selectedInstance?.snapshot.isAvailable != true {
                                Label("Choose an available provider to change this bot's model.", systemImage: "info.circle")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }

                            Button("Apply model", systemImage: "checkmark") {
                                Task { await saveModel() }
                            }
                            .disabled(busy || !canApplyModel)
                            if modelChangeUnconfirmed {
                                Text("Model change not confirmed. Reopen the profile to check the current selection.")
                                    .font(.footnote)
                            }
                        }
                    } header: {
                        Text("Model")
                    } footer: {
                        if !session.isMobileAccount { Text("Provider accounts and API keys stay on your computer. Default sends no reasoning level and lets the provider decide.") }
                    }
                }

                if !session.isMobileAccount {
                    Section {
                        HStack {
                            Spacer()
                            BotAvatarView(bot: current, size: 112, state: .happy, animated: true)
                            Spacer()
                        }
                        .listRowBackground(Color.clear)

                        Picker("Shape", selection: $crop) {
                            ForEach(AvatarCrop.allCases, id: \.self) { shape in
                                Text(shape.label).tag(shape)
                            }
                        }
                        .pickerStyle(.segmented)

                        PhotosPicker(selection: $photo, matching: .images) {
                            Label("Upload image", systemImage: "photo.badge.plus")
                        }
                        .disabled(busy)

                        if current.avatarUrl != nil {
                            Button("Use mascot", systemImage: "trash", role: .destructive) {
                                Task { await clearImage() }
                            }
                            .disabled(busy)
                        }
                    } header: {
                        Text("Avatar")
                    } footer: {
                        Text("PNG, JPEG, GIF, or WebP, up to 10 MB. Images are stored on your paired computer and loaded with this device's pairing token.")
                    }

                    if session.canAdminister {
                        Section {
                            TextField("Art direction", text: $prompt, axis: .vertical)
                                .lineLimit(2...5)
                            Button("Generate on computer", systemImage: "sparkles") {
                                Task { await generateImage() }
                            }
                            .disabled(busy || !imageGenerationReady || prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        } header: {
                            Text("Generate an avatar")
                        } footer: {
                            Text(imageGenerationReady
                                 ? "Generation uses the shared image provider configured on your computer. No provider key is sent to or stored on this device."
                                 : "To generate images, configure the shared image provider in StartupBot on your computer. Provider keys cannot be added from this device.")
                        }
                    }

                    Section("Identity") {
                        NavigationLink {
                            BotOverviewView(bot: current)
                        } label: {
                            Label("What this bot does", systemImage: "list.bullet.rectangle")
                        }
                        TextField("Name", text: $name)
                            .textInputAutocapitalization(.words)
                        TextField("Title", text: $title)
                        TextField("What this agent does", text: $description, axis: .vertical)
                            .lineLimit(3...8)
                        Toggle("Agent notifications", isOn: $notifications)
                    }

                    Section {
                        if voiceConfigured {
                            Picker("Voice", selection: $voice) {
                                if hasWorkspaceDefaultVoice {
                                    Text("Workspace default").tag("")
                                } else {
                                    Text("Choose an agent voice").tag("").disabled(true)
                                }
                                if !voice.isEmpty, !voices.contains(where: { $0.id == voice }) {
                                    Text("Current agent voice").tag(voice)
                                }
                                ForEach(voices) { option in
                                    VStack(alignment: .leading) {
                                        Text(option.label)
                                        if let detail = option.description { Text(detail) }
                                    }
                                    .tag(option.id)
                                }
                            }
                            Toggle("Speak replies", isOn: $speakReplies)
                                .disabled(!selectedVoiceCanSpeak)
                            Button("Preview voice", systemImage: "speaker.wave.2") {
                                Task { await previewVoice() }
                            }
                            .disabled(busy || !selectedVoiceCanSpeak)

                            if !hasWorkspaceDefaultVoice, voice.isEmpty {
                                Label("Pick a voice for this agent before enabling speech.", systemImage: "info.circle")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                        } else if usesSystemVoices {
                            Label("Built-in Mac voices are unavailable", systemImage: "speaker.slash")
                                .foregroundStyle(.secondary)
                        } else {
                            Label("ElevenLabs is not configured", systemImage: "speaker.slash")
                                .foregroundStyle(.secondary)
                        }
                    } header: {
                        Text("Voice")
                    } footer: {
                        if !voiceConfigured {
                            if usesSystemVoices {
                                Text("Built-in Mac voices need no key, and this computer has none available. Switch the voice engine to ElevenLabs in this agent's profile on the computer to keep using voice.")
                            } else {
                                Text("Add the shared ElevenLabs key in this agent's profile on the computer. The key is never returned to iOS.")
                            }
                        } else if !hasWorkspaceDefaultVoice {
                            if usesSystemVoices {
                                Text("No workspace default voice is selected. Choose an agent-specific voice above; synthesis still uses the built-in Mac voices on your computer.")
                            } else {
                                Text("No workspace default voice is selected. Choose an agent-specific voice above; synthesis still uses the shared ElevenLabs key on your computer.")
                            }
                        } else {
                            Text("The voice choice belongs to this agent. Workspace default uses the shared voice selected on your computer.")
                        }
                    }

                    Section {
                        Button("Save profile changes") { Task { await save() } }
                            .disabled(busy || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }
            .navigationTitle(session.isMobileAccount ? Text("Model") : Text("Bot settings"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
            }
            .overlay { if busy { ProgressView().controlSize(.large) } }
            .onDisappear { voicePreview.stop() }
            .task {
                if session.isMobileAccount {
                    let loaded = await session.modelInstances(revision: revision)
                    guard !Task.isCancelled, revision == session.clientRevision else { return }
                    instances = loaded
                    modelsLoaded = true
                    return
                }
                async let status = session.configStatus()
                async let options = session.voiceOptions()
                async let catalog = loadModelCatalog()
                let (loadedConfig, loadedVoices, loadedInstances) = await (status, options, catalog)
                guard !Task.isCancelled, revision == session.clientRevision else { return }
                config = loadedConfig
                voices = loadedVoices
                instances = loadedInstances
                modelsLoaded = true
                if let loadedConfig, !loadedConfig.canSpeak(agentVoice: voice) {
                    speakReplies = false
                }
            }
            .onChange(of: photo) { _, item in
                guard let item else { return }
                Task { await upload(item) }
            }
        }
    }

    private func profilePatch() -> BotProfilePatch {
        let savedSpeakReplies = config.map { $0.canSpeak(agentVoice: voice) && speakReplies } ?? speakReplies
        return BotProfilePatch(
            name: name == baseline.name ? nil : name.trimmingCharacters(in: .whitespacesAndNewlines),
            title: title == baseline.title ? nil : title.trimmingCharacters(in: .whitespacesAndNewlines),
            description: description == baseline.description
                ? nil : description.trimmingCharacters(in: .whitespacesAndNewlines),
            notifications: notifications == baseline.notifications ? nil : notifications,
            avatarCrop: crop == baseline.crop ? nil : crop,
            voice: voice == baseline.voice ? nil : voice,
            speakReplies: savedSpeakReplies == baseline.speakReplies ? nil : savedSpeakReplies
        )
    }

    private func save() async {
        busy = true
        if let updated = await session.updateProfile(profilePatch(), for: current) {
            synchronizeForm(with: updated)
        }
        busy = false
    }

    private func loadModelCatalog() async -> [Instance] {
        session.canAdminister ? await session.modelInstances(revision: revision) : []
    }

    private func saveModel() async {
        guard !busy, canApplyModel else { return }
        modelChangeUnconfirmed = false
        busy = true
        defer { busy = false }
        let confirm = savedModel.variant != nil || selectedInstance?.capabilities?.strictModelVariants == true ||
            instances.contains { $0.instanceId == savedModel.instanceId && $0.capabilities?.strictModelVariants == true }
        let result = await session.updateModel(modelDraft, for: current, revision: revision, confirmThread: confirm)
        guard !Task.isCancelled, revision == session.clientRevision else { return }
        if let updated = result?.projected(forThread: bot.threadId) {
            modelDraft = updated.currentTaskModelSelection
            savedBot = updated
        } else {
            modelChangeUnconfirmed = true
        }
    }

    private func selectDefaults(for instanceID: String) {
        guard instanceID != selectedInstanceID,
              let instance = instances.first(where: { $0.instanceId == instanceID }) else { return }
        let model = instanceID == savedModel.instanceId ? savedModel.model : instance.models.default
        modelDraft = modelDraft.switching(to: instanceID, model: model, saved: savedModel)
    }

    private func selectModel(_ model: String) {
        modelDraft = modelDraft.switching(to: selectedInstanceID, model: model, saved: savedModel)
    }

    private func instanceLabel(_ instance: Instance) -> String {
        let name = instance.pickerName(in: instanceChoices)
        return instance.snapshot.isAvailable ? name : "\(name) (Unavailable)"
    }

    private func effortLabel(_ effort: String) -> String {
        switch effort.lowercased() {
        case "xhigh": "X-High"
        default: effort.capitalized
        }
    }

    private func clearImage() async {
        busy = true
        defer { busy = false }
        if let updated = await session.updateProfile(
            BotProfilePatch(avatarUrl: .clear, avatarCrop: .mascot),
            for: current
        ) {
            crop = updated.avatarCrop ?? .mascot
            baseline.crop = crop
        }
    }

    private func upload(_ item: PhotosPickerItem) async {
        busy = true
        defer { busy = false; photo = nil }
        guard let data = try? await item.loadTransferable(type: Data.self),
              let mime = Self.imageMIME(data)
        else {
            session.actionError = AppLanguage.message("Choose a PNG, JPEG, GIF, or WebP image.")
            return
        }
        if data.count > 10 * 1_024 * 1_024 {
            session.actionError = AppLanguage.message("That image is larger than 10 MB.")
            return
        }
        let intendedCrop = crop == .mascot ? AvatarCrop.circle : crop
        if let updated = await session.uploadAvatar(data, mime: mime, for: current, crop: intendedCrop) {
            crop = updated.avatarCrop ?? intendedCrop
            baseline.crop = crop
        }
    }

    private func generateImage() async {
        busy = true
        defer { busy = false }
        let cropAtStart = crop
        guard let generated = await session.generateAvatar(
            prompt: String(prompt.trimmingCharacters(in: .whitespacesAndNewlines).prefix(400)),
            for: current
        ) else { return }

        let resolved = AvatarCrop.afterGenerating(
            cropAtStart: cropAtStart,
            latestCrop: crop,
            serverCrop: generated.avatarCrop
        )

        guard crop != cropAtStart else {
            crop = resolved
            baseline.crop = crop
            return
        }

        if let updated = await session.updateProfile(BotProfilePatch(avatarCrop: resolved), for: generated) {
            crop = updated.avatarCrop ?? resolved
        } else {
            crop = generated.avatarCrop ?? .circle
        }
        baseline.crop = crop
    }

    private func previewVoice() async {
        guard selectedVoiceCanSpeak else {
            session.actionError = AppLanguage.message("Pick an agent voice or configure a workspace default on your computer first.")
            return
        }
        let request = voicePreview.begin()
        busy = true
        defer { busy = false }
        guard let data = await session.previewVoice(voice, for: current), voicePreview.isCurrent(request) else { return }
        do {
            try voicePreview.play(data, request: request)
        } catch {
            session.actionError = AppLanguage.message("The generated audio could not be played.")
        }
    }

    private static func imageMIME(_ data: Data) -> String? {
        let bytes = [UInt8](data.prefix(12))
        if bytes.starts(with: [0x89, 0x50, 0x4e, 0x47]) { return "image/png" }
        if bytes.starts(with: [0xff, 0xd8, 0xff]) { return "image/jpeg" }
        if bytes.starts(with: Array("GIF8".utf8)) { return "image/gif" }
        if bytes.count >= 12,
           String(bytes: bytes[0..<4], encoding: .ascii) == "RIFF",
           String(bytes: bytes[8..<12], encoding: .ascii) == "WEBP" { return "image/webp" }
        return nil
    }

    private func synchronizeForm(with bot: Bot) {
        name = bot.name
        title = bot.title
        description = bot.description
        notifications = bot.notifications
        crop = bot.avatarCrop ?? .mascot
        voice = bot.voice ?? ""
        speakReplies = bot.speakReplies == true
        baseline = ProfileFormSnapshot(bot: bot)
    }
}

private struct ModelChoice: Identifiable {
    let id: String
    let label: String
}

private struct ProfileFormSnapshot {
    var name: String
    var title: String
    var description: String
    var notifications: Bool
    var crop: AvatarCrop
    var voice: String
    var speakReplies: Bool

    init(bot: Bot) {
        name = bot.name
        title = bot.title
        description = bot.description
        notifications = bot.notifications
        crop = bot.avatarCrop ?? .mascot
        voice = bot.voice ?? ""
        speakReplies = bot.speakReplies == true
    }
}

private extension AvatarCrop {
    var label: LocalizedStringKey {
        switch self {
        case .mascot: "Mascot"
        case .circle: "Circle"
        case .rounded: "Rounded"
        case .square: "Square"
        }
    }
}
