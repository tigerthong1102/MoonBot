import SwiftUI

/// Mirrors the web provider list. Provider setup belongs to the computer,
/// and is separate from authentication with a StartupBot account.
struct ProviderChoices: View {
    let onConnect: () -> Void
    let signIn: () -> Void
    @State private var expanded = false
    @State private var query = ""
    @State private var selection: Provider?

    private struct Provider: Identifiable {
        let id: String
        let tint: Color
        init(_ name: String, _ tint: Color = .primary) {
            id = name
            self.tint = tint
        }
    }

    private static let groups = [
        [Provider("ChatGPT"), Provider("Claude", Color(red: 0.86, green: 0.44, blue: 0.30)), Provider("Gemini")],
        [Provider("OpenRouter"), Provider("Grok"), Provider("DeepSeek", .blue)]
    ]
    private static let catalog = groups.flatMap { $0 } + [
        Provider("MiniMax"), Provider("Mistral"),
        Provider("Qwen Code"), Provider("Kimi"),
        Provider("Groq"), Provider("Z.ai"),
        Provider("OpenAI"), Provider("GitHub Copilot"),
        Provider("Antigravity"), Provider("Cerebras"),
        Provider("Cline"), Provider("Command Code"),
        Provider("Devin"), Provider("Droid"),
        Provider("Fireworks AI"), Provider("Greenference"),
        Provider("Grok Build"), Provider("Hermes Agent"),
        Provider("Kiro"), Provider("Meta"),
        Provider("Mistral Vibe"), Provider("ModelGo"),
        Provider("Muse Code"), Provider("OMP"),
        Provider("OpenCode Go"), Provider("OpenCode Zen"),
        Provider("Pi"), Provider("Qoder CLI"),
        Provider("Wallaby"), Provider("OpenAI-compatible")
    ]

    private var results: [Provider] {
        Self.catalog.filter { query.isEmpty || $0.id.localizedCaseInsensitiveContains(query) }
    }

    @ViewBuilder private func setup(_ provider: Provider) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: CompanionSpacing.row) {
                Text(verbatim: provider.id).font(CompanionType.title)
                if provider.id == "OpenRouter" {
                    Label { HStack(spacing: 0) { Text("Settings"); Text(verbatim: " → OpenRouter") } } icon: { Image(systemName: "gearshape") }
                    Button {
                        selection = nil
                        expanded = false
                        signIn()
                    } label: {
                        Text("Sign up or sign in", tableName: "StartupBotMobile").frame(maxWidth: .infinity, minHeight: 44)
                    }.buttonStyle(.borderedProminent)
                }
                ComputerHelp()
                Button {
                    selection = nil
                    expanded = false
                    onConnect()
                } label: {
                    Text("Connect my computer").bold().frame(maxWidth: .infinity, minHeight: 44)
                }.buttonStyle(.bordered)
            }.padding(CompanionSpacing.section)
        }
    }

    private func pill(_ provider: Provider) -> some View {
        Button { selection = provider } label: {
            HStack(spacing: CompanionSpacing.tight) {
                Image("provider_" + provider.id.lowercased())
                    .resizable().scaledToFit().frame(width: 14, height: 14)
                    .foregroundStyle(provider.tint).accessibilityHidden(true)
                Text(verbatim: provider.id).font(CompanionType.detail)
            }
            .foregroundStyle(.primary)
            .padding(.horizontal, CompanionSpacing.small)
            .frame(minHeight: CompanionSpacing.compactControl)
            .background(.primary.opacity(0.045), in: Capsule())
            .overlay(Capsule().strokeBorder(.primary.opacity(0.13)))
            .frame(minHeight: 44)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    var body: some View {
        VStack(spacing: CompanionSpacing.tight) {
            Text("Or connect with").font(CompanionType.detail).foregroundStyle(.secondary).padding(.bottom, CompanionSpacing.tight)
            ForEach(Self.groups.indices, id: \.self) { index in
                let group = Self.groups[index]
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: CompanionSpacing.small) { ForEach(group) { pill($0) } }.fixedSize()
                    VStack(spacing: CompanionSpacing.tight) { ForEach(group) { pill($0) } }
                }
            }
            Button { query = ""; expanded = true } label: {
                Text("See more")
                    .font(CompanionType.detail)
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }.buttonStyle(.plain)
            Button(action: onConnect) {
                Label("Connect my computer", systemImage: "laptopcomputer")
                    .font(CompanionType.content.weight(.bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, CompanionSpacing.small).padding(.vertical, 8)
                    .frame(maxWidth: .infinity, minHeight: CompanionSpacing.primaryControl)
                    .background(Color(red: 0.04, green: 0.36, blue: 0.78), in: RoundedRectangle(cornerRadius: CompanionSpacing.row))
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.top, 2)
            .accessibilityIdentifier("mobile-connect-computer")
        }
        .multilineTextAlignment(.center)
        .sheet(item: $selection) { provider in
            setup(provider).presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $expanded) {
            NavigationStack {
                List(results) { provider in
                    NavigationLink { setup(provider) } label: {
                        Text(verbatim: provider.id).frame(minHeight: 44)
                    }
                }
                .searchable(text: $query, prompt: Text("Search"))
                .overlay {
                    if results.isEmpty { ContentUnavailableView.search(text: query) }
                }
                .navigationTitle("Or connect with")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Done") { expanded = false }
                    }
                }
            }
        }
    }
}
