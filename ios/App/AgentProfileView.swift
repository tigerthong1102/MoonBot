// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import PhotosUI
import SwiftUI

struct AgentProfileView: View {
    let bot: Bot
    let councilDefault: Bool
    @State private var editsBotDefault: Bool

    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var title: String
    @State private var description: String
    @State private var notifications: Bool
    @State private var crop: AvatarCrop
    @State private var voice: String
    @State private var speakReplies: Bool
    @State private var animalPicker = false
    @State private var photo: PhotosPickerItem?
    @State private var prompt = ""
    @State private var voices: [Voice] = []
    @State private var config: ConfigStatus?
    @State private var instances: [Instance] = []
    @State private var modelsLoaded = false
    @State private var selectedInstanceID: String
    @State private var selectedModelID: String
    @State private var selectedEffort: String?
    @State private var savedModel: ModelSelection
    @State private var busy = false
    @State private var savingPortrait = false
    @StateObject private var voicePreview = VoicePreviewPlayer()
    @State private var baseline: ProfileFormSnapshot

    init(bot: Bot, editsBotDefault: Bool = false) {
        self.bot = bot
        self.councilDefault = editsBotDefault
        _editsBotDefault = State(initialValue: editsBotDefault)
        let initialModel = editsBotDefault ? bot.modelSelection : bot.currentTaskModelSelection
        _name = State(initialValue: bot.name)
        _title = State(initialValue: bot.title)
        _description = State(initialValue: bot.description)
        _notifications = State(initialValue: bot.notifications)
        _crop = State(initialValue: bot.avatarCrop ?? .mascot)
        _voice = State(initialValue: bot.voice ?? "")
        _speakReplies = State(initialValue: bot.speakReplies == true)
        _selectedInstanceID = State(initialValue: initialModel.instanceId)
        _selectedModelID = State(initialValue: initialModel.model)
        _selectedEffort = State(initialValue: initialModel.effort)
        _savedModel = State(initialValue: initialModel)
        _baseline = State(initialValue: ProfileFormSnapshot(bot: bot))
    }

    private var current: Bot { session.state.bot(bot.id)?.projected(forThread: bot.threadId) ?? bot }
    private var profileTitle: Text {
        if councilDefault {
            let member = AgentDirectory.displayNames(session.state.bots)[bot.id] ?? bot.name
            if !member.isEmpty { return Text(verbatim: member) }
        }
        return session.isMobileAccount && session.botLookFile(current) == nil ? Text("Model") : Text("Bot settings")
    }
    private var imageGenerationReady: Bool { config?.imageGen?.configured == true }
    private var voiceConfigured: Bool { config?.isTTSConfigured == true }
    private var hasWorkspaceDefaultVoice: Bool { config?.hasWorkspaceDefaultVoice == true }
    private var selectedVoiceCanSpeak: Bool { config?.canSpeak(agentVoice: voice) == true }
    private var selectedInstance: Instance? {
        instances.first { $0.instanceId == selectedInstanceID }
    }
    private var availableInstances: [Instance] { instances.filter(\.hasConfirmedModelCatalog) }
    private var instanceChoices: [Instance] {
        guard let currentInstance = instances.first(where: { $0.instanceId == savedModel.instanceId }),
              !currentInstance.hasConfirmedModelCatalog
        else { return availableInstances }
        return [currentInstance] + availableInstances
    }
    private var selectedModelChoices: [ModelChoice] {
        guard let instance = selectedInstance, instance.hasConfirmedModelCatalog else {
            return selectedModelID.isEmpty ? [] : [ModelChoice(id: selectedModelID, label: selectedModelID)]
        }
        var seen = Set<String>()
        var choices: [ModelChoice] = []
        let defaultOption = instance.models.options.first { $0.id == instance.models.default }
        if !instance.models.default.isEmpty {
            seen.insert(instance.models.default)
            choices.append(ModelChoice(
                id: instance.models.default,
                label: defaultOption?.label ?? instance.models.default,
                tokenRates: instance.displayTokenRates(defaultOption)
            ))
        }
        for option in instance.models.options + (instance.models.otherModels ?? []) where seen.insert(option.id).inserted {
            choices.append(ModelChoice(id: option.id, label: option.label, tokenRates: instance.displayTokenRates(option)))
        }
        if !selectedModelID.isEmpty, seen.insert(selectedModelID).inserted {
            choices.append(ModelChoice(id: selectedModelID, label: selectedModelID))
        }
        return choices
    }
    private var effortLevels: [String] { selectedInstance?.offeredEfforts(for: selectedModelID) ?? [] }
    private var modelDraft: ModelSelection {
        ModelSelection(instanceId: selectedInstanceID, model: selectedModelID, effort: selectedEffort)
    }
    private var canApplyModel: Bool {
        guard modelsLoaded, current.busy != true,
              let selectedInstance, selectedInstance.hasConfirmedModelCatalog
        else { return false }
        let modelIsOffered = selectedInstance.chatChoices(includeDefault: !session.isMobileAccount).contains(selectedModelID)
        let effortIsOffered = selectedEffort.map(effortLevels.contains) ?? true
        return modelIsOffered && effortIsOffered && modelDraft != savedModel
    }
    private var usesSystemVoices: Bool { config?.voiceProvider == .system }

    var body: some View {
        NavigationStack {
            Form {
                if session.canAdminister || session.isMobileAccount {
                    Section {
                        if !session.isMobileAccount && !councilDefault {
                            Picker("Model", selection: $editsBotDefault) {
                                Text("Chat").tag(false)
                                Text("Agent").tag(true)
                            }
                            .pickerStyle(.segmented)
                            .disabled(busy)
                            .onChange(of: editsBotDefault) { _, useDefault in
                                let profile = session.state.bot(bot.id) ?? bot
                                showModel(useDefault ? profile.modelSelection : current.currentTaskModelSelection)
                            }
                        }
                        if !modelsLoaded {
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
                                Picker("Provider", selection: $selectedInstanceID) {
                                    if !instances.contains(where: { $0.instanceId == selectedInstanceID }) {
                                        Text("Current provider (unavailable)")
                                            .tag(selectedInstanceID)
                                            .disabled(true)
                                    }
                                    ForEach(instanceChoices) { instance in
                                        Text(instanceLabel(instance))
                                            .tag(instance.instanceId)
                                            .disabled(!instance.hasConfirmedModelCatalog)
                                    }
                                }
                                .onChange(of: selectedInstanceID) { _, instanceID in
                                    selectDefaults(for: instanceID)
                                }
                            }

                            let choices = selectedModelChoices
                            let offered = selectedInstance?.chatChoices(includeDefault: !session.isMobileAccount) ?? []
                            Group {
                                NavigationLink {
                                    ModelSearchList(choices: choices, offered: offered, selected: $selectedModelID)
                                } label: {
                                    VStack(alignment: .leading, spacing: 8) {
                                        LabeledContent("Model", value: choices.first { $0.id == selectedModelID }?.label ?? selectedModelID)
                                        ModelPriceRows(rates: offered.contains(selectedModelID) ? choices.first { $0.id == selectedModelID }?.tokenRates : nil)
                                    }
                                }
                                .disabled(choices.isEmpty)
                            }
                            .disabled(selectedInstance?.hasConfirmedModelCatalog != true)

                            .onChange(of: selectedModelID) { _, _ in
                                if let selectedEffort, !effortLevels.contains(selectedEffort) { self.selectedEffort = nil }
                            }

                            if !effortLevels.isEmpty {
                                Picker("Reasoning effort", selection: $selectedEffort) {
                                    Text("Default").tag(String?.none)
                                    ForEach(effortLevels, id: \.self) { level in
                                        Text(effortLabel(level)).tag(Optional(level))
                                    }
                                }
                            }

                            if current.busy == true {
                                Label("Stop this bot before changing its model.", systemImage: "hourglass")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            } else if selectedInstance?.hasConfirmedModelCatalog != true {
                                Label("Choose an available provider to change this bot's model.", systemImage: "info.circle")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }

                            Button("Apply model", systemImage: "checkmark") {
                                Task { await saveModel() }
                            }
                            .disabled(busy || !canApplyModel)
                        }
                    } header: {
                        if councilDefault { Text("Agent") + Text(" · ") + Text("Model") }
                        else { Text("Model") }
                    } footer: {
                        if !session.isMobileAccount { Text("Provider accounts and API keys stay on your computer. Default sends no reasoning level and lets the provider decide.") }
                    }
                }

                if session.isMobileAccount {
                    if let file = session.botLookFile(current) {
                        PhoneBotLookEditor(bot: current, file: file, saving: $savingPortrait).id(file)
                    } else {
                        MobileChiefAvatarSection(bot: current)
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

                        if crop == .mascot, let selected = current.mascotBody, AnimalCatalog.ids.contains(selected) {
                            AnimalVariants(selected: selected, pick: chooseAnimal)
                                .disabled(busy)
                                .listRowBackground(Color.clear)
                        }

                        Picker("Shape", selection: $crop) {
                            ForEach(AvatarCrop.allCases, id: \.self) { shape in
                                Text(shape.label).tag(shape)
                            }
                        }
                        .pickerStyle(.segmented)

                        Button { animalPicker = true } label: {
                            Label { Text(verbatim: AnimalCatalog.title(AppLanguage.currentLocale)) } icon: { Image(systemName: "pawprint.fill") }
                        }
                        .disabled(busy || AnimalCatalog.items.isEmpty)
                        .sheet(isPresented: $animalPicker) {
                            AnimalPicker(selected: current.avatarCrop == .mascot ? current.mascotBody : nil) { id in
                                chooseAnimal(id)
                            }
                        }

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
                        TextField("Job title", text: $title)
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
            .onAppear { ProductAnalytics.log(.agent) }
            .navigationTitle(profileTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { SheetCloseButton { dismiss() }.disabled(savingPortrait) }
            }
            .interactiveDismissDisabled(savingPortrait)
            .overlay { if busy || savingPortrait { ProgressView().controlSize(.large) } }
            .onDisappear { voicePreview.stop() }
            .task {
                if session.isMobileAccount {
                    instances = await session.modelInstances()
                    modelsLoaded = true
                    return
                }
                async let status = session.configStatus()
                async let options = session.voiceOptions()
                async let catalog = loadModelCatalog()
                let (loadedConfig, loadedVoices, loadedInstances) = await (status, options, catalog)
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

    private func chooseAnimal(_ id: String) {
        animalPicker = false
        busy = true
        Task {
            defer { busy = false }
            let patch = BotProfilePatch(avatarCrop: .mascot, mascotBody: id)
            if let updated = await session.updateProfile(patch, for: current) {
                crop = updated.avatarCrop ?? .mascot
                baseline.crop = crop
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
        session.canAdminister ? await session.modelInstances() : []
    }

    private func saveModel() async {
        guard canApplyModel else { return }
        busy = true
        defer { busy = false }
        if let updated = await session.updateModel(modelDraft, for: current, botDefault: editsBotDefault) {
            let model = editsBotDefault ? updated.modelSelection : (updated.projected(forThread: bot.threadId)?.currentTaskModelSelection ?? modelDraft)
            showModel(model)
        }
    }

    private func showModel(_ model: ModelSelection) {
        selectedInstanceID = model.instanceId
        selectedModelID = model.model
        selectedEffort = model.effort
        savedModel = model
    }

    private func selectDefaults(for instanceID: String) {
        guard let instance = instances.first(where: { $0.instanceId == instanceID }) else { return }
        if instanceID == savedModel.instanceId {
            selectedModelID = savedModel.model
            let supported = instance.offeredEfforts(for: savedModel.model)
            selectedEffort = savedModel.effort.flatMap { supported.contains($0) ? $0 : nil }
        } else {
            selectedModelID = instance.models.default
            selectedEffort = nil
        }
    }

    private func instanceLabel(_ instance: Instance) -> String {
        let base = instance.displayName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = base.flatMap { $0.isEmpty ? nil : $0 } ?? instance.instanceId
        return instance.hasConfirmedModelCatalog ? name : "\(name) (Unavailable)"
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

extension Instance {
    func chatChoices(includeDefault: Bool) -> Set<String> {
        hasConfirmedModelCatalog ? models.chatChoices(includeDefault: includeDefault) : []
    }
}

extension ModelCatalog {
    func chatChoices(includeDefault: Bool) -> Set<String> {
        var ids = Set(options.filter { !$0.isBlockedForChat }.map(\.id))
        if includeDefault { ids.insert(self.default) }
        ids.subtract(otherModels?.map(\.id) ?? [])
        ids.subtract(options.filter(\.isBlockedForChat).map(\.id))
        return ids.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }
}

struct ModelChoice: Identifiable {
    let id: String
    let label: String
    var tokenRates: ModelTokenRates? = nil

    func matches(_ query: String) -> Bool {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return term.isEmpty || id.localizedCaseInsensitiveContains(term) || label.localizedCaseInsensitiveContains(term)
    }
}

struct ModelSearchList: View {
    let choices: [ModelChoice]
    let offered: Set<String>
    @Binding var selected: String
    var showRates = true
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    var body: some View {
        let matches = choices.filter { $0.matches(query) }
        List(matches) { option in
            Button {
                selected = option.id
                dismiss()
            } label: {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        VStack(alignment: .leading) {
                            Text(verbatim: option.label)
                            if !option.id.isEmpty && option.id != option.label {
                                Text(verbatim: option.id).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                        Image(systemName: "checkmark")
                            .opacity(selected == option.id ? 1 : 0)
                            .accessibilityHidden(true)
                    }
                    if showRates { ModelPriceRows(rates: offered.contains(option.id) ? option.tokenRates : nil) }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(selected == option.id ? .isSelected : [])
            .disabled(!offered.contains(option.id))
        }
        .overlay { if matches.isEmpty { ContentUnavailableView.search(text: query) } }
        .navigationTitle("Model")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always))
    }
}

// Display-only pricing metadata. A missing or expired quote is never a free price.
struct ModelPriceDisplay {
    let input: String?
    let output: String?
    let contextLimit: Int?

    init(rates: ModelTokenRates?, locale: Locale, now: Date) {
        guard let rates, rates.isFresh(at: now) else {
            input = nil
            output = nil
            contextLimit = nil
            return
        }
        func amount(_ value: Double) -> String {
            if value > 0 && value < 0.000001 {
                return String(format: "%.3e", locale: locale, value)
            }
            return value.formatted(.number.locale(locale).precision(.significantDigits(1...12)))
        }
        func price(_ min: Double, _ max: Double?) -> String {
            let lower = amount(min)
            let range = max.flatMap { $0 != min ? lower + "–" + amount($0) : nil } ?? lower
            return (rates.estimated == true ? "≈" : "") + range
        }
        input = price(rates.inputUsdPerMillion, rates.maxInputUsdPerMillion)
        output = price(rates.outputUsdPerMillion, rates.maxOutputUsdPerMillion)
        contextLimit = rates.maxContextExclusive
    }
}

private struct ModelPriceRows: View {
    let rates: ModelTokenRates?
    @Environment(\.locale) private var locale

    var body: some View {
        let now = Date()
        let expiry = rates?.expiresAt.flatMap { $0.isFinite ? Date(timeIntervalSince1970: $0 / 1000) : nil }
        TimelineView(.explicit([now] + (expiry.map { $0 > now ? [$0] : [] } ?? []))) { _ in
            let display = ModelPriceDisplay(rates: rates, locale: locale, now: Date())
            VStack(alignment: .leading, spacing: 3) {
                HStack {
                    Text("INPUT")
                    Spacer(minLength: 12)
                    if let input = display.input { Text(verbatim: input).monospacedDigit() }
                    else { Text("Unknown") }
                }
                HStack {
                    Text("OUTPUT")
                    Spacer(minLength: 12)
                    if let output = display.output { Text(verbatim: output).monospacedDigit() }
                    else { Text("Unknown") }
                }
                if display.input != nil {
                    Text("USD / 1M tokens")
                        .frame(maxWidth: .infinity, alignment: .trailing)
                    if let cap = display.contextLimit {
                        Text("Input tokens below \(cap.formatted(.number.locale(locale)))")
                            .frame(maxWidth: .infinity, alignment: .trailing)
                    }
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            .accessibilityElement(children: .combine)
        }
    }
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
