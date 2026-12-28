import SwiftUI

struct ProviderChoices: View {
    let onConnect: () -> Void
    let signIn: () -> Void
    @State private var expanded = false
    @State private var query = ""
    @State private var selection: Provider?
    @State private var catalogSelection: Provider?
    @EnvironmentObject private var session: Session

    private struct Provider: Identifiable {
        let id: String
        let tint: Color
        var direct: DirectProvider? {
            if id == "Z.ai" { return .glm }
            return DirectProvider(rawValue: id)
        }
        init(_ name: String, _ tint: Color = .primary) {
            id = name
            self.tint = tint
        }
    }

    private static let featured = [
        Provider("ChatGPT"), Provider("Claude", Color(red: 0.86, green: 0.44, blue: 0.30)), Provider("Gemini"),
        Provider("OpenRouter"), Provider("Grok"), Provider("DeepSeek", .blue)
    ]
    private static let catalog = [Provider("OpenAI")] + featured + [
        Provider("MiniMax"), Provider("Mistral"),
        Provider("Qwen Code"), Provider("Kimi"),
        Provider("Groq"), Provider("Z.ai"),
        Provider("Qwen"), Provider("GitHub Copilot"),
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

    @ViewBuilder private func setup(_ provider: Provider, standalone: Bool = false) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: CompanionSpacing.row) {
                HStack {
                    Text(verbatim: provider.id).font(CompanionType.title)
                    if standalone {
                        Spacer()
                        SheetCloseButton { selection = nil }
                            .accessibilityIdentifier("provider-setup-close")
                    }
                }
                if provider.id == "OpenRouter" {
                    DirectChatButton(initialProvider: .openRouter) { DirectChatLabel() }
                        .buttonStyle(.bordered)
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
                    Text("Connect computer").bold().frame(maxWidth: .infinity, minHeight: 44)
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
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(.primary)
            .padding(.horizontal, CompanionSpacing.tight)
            .padding(.vertical, CompanionSpacing.tight)
            .frame(maxWidth: .infinity, minHeight: CompanionSpacing.compactControl)
            .background(.primary.opacity(0.045), in: Capsule())
            .overlay(Capsule().strokeBorder(.primary.opacity(0.13)))
            .frame(minHeight: CompanionSpacing.tapTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    var body: some View {
        VStack(spacing: 0) {
            Text("Or connect with").font(CompanionType.detail).foregroundStyle(.secondary)
            ProviderGridLayout {
                ForEach(Self.featured) { pill($0) }
            }
            Button { query = ""; expanded = true } label: {
                Text("See more")
                    .font(CompanionType.detail)
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }.buttonStyle(.plain)
            .accessibilityIdentifier("mobile-provider-more")
            Button(action: onConnect) {
                HStack(spacing: CompanionSpacing.small) {
                    Image(systemName: "laptopcomputer").accessibilityHidden(true)
                    Text("Connect computer").fixedSize(horizontal: false, vertical: true)
                }
                    .font(CompanionType.title)
                    .foregroundStyle(.white)
                    .padding(.horizontal, CompanionSpacing.small).padding(.vertical, 8)
                    .frame(maxWidth: .infinity, minHeight: CompanionSpacing.primaryControl)
                    .background(Color(red: 0.04, green: 0.36, blue: 0.78), in: RoundedRectangle(cornerRadius: CompanionSpacing.section, style: .continuous))
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.top, CompanionSpacing.tight)
            .accessibilityIdentifier("mobile-connect-computer")
        }
        .multilineTextAlignment(.center)
        .sheet(item: $selection) { provider in
            if let source = provider.direct, provider.id != "OpenRouter" {
                DirectChatView(store: DirectKeychain(connectionID: session.connection?.id), initialProvider: source)
            } else {
                setup(provider, standalone: true).presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
            }
        }
        .sheet(isPresented: $expanded) {
            NavigationStack {
                List(results) { provider in
                    if provider.direct != nil && provider.id != "OpenRouter" {
                        Button { catalogSelection = provider } label: {
                            Text(verbatim: provider.id).frame(minHeight: CompanionSpacing.tapTarget)
                        }
                        .accessibilityIdentifier("mobile-provider-" + provider.id)
                    } else {
                        NavigationLink { setup(provider) } label: {
                            Text(verbatim: provider.id).frame(minHeight: CompanionSpacing.tapTarget)
                        }
                    }
                }
                .sheet(item: $catalogSelection) { item in
                    DirectChatView(store: DirectKeychain(connectionID: session.connection?.id), initialProvider: item.direct)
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

// Pick one column count for the entire set. Measuring the widest label
// also accounts for Bold Text, Dynamic Type and substituted fonts.
struct ProviderGridLayout: Layout {
    static func columns(width: CGFloat, item: CGFloat) -> Int {
        for count in [3, 2] {
            let gaps = CGFloat(count - 1) * CompanionSpacing.small
            if CGFloat(count) * ceil(item) + gaps <= width { return count }
        }
        return 1
    }

    private func metrics(_ width: CGFloat, _ views: Subviews) -> (columns: Int, cell: CGSize) {
        let widest = views.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0
        let columns = Self.columns(width: width, item: widest)
        let available = width - CGFloat(columns - 1) * CompanionSpacing.small
        let cellWidth = max(0, available / CGFloat(columns))
        let proposal = ProposedViewSize(width: cellWidth, height: nil)
        let height = views.map { $0.sizeThatFits(proposal).height }.max() ?? 0
        return (columns, CGSize(width: cellWidth, height: height))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? 460
        let (columns, cell) = metrics(width, subviews)
        return CGSize(width: width, height: cell.height * CGFloat((subviews.count + columns - 1) / columns))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let (columns, cell) = metrics(bounds.width, subviews)
        for (index, view) in subviews.enumerated() {
            let x = bounds.minX + CGFloat(index % columns) * (cell.width + CompanionSpacing.small)
            let y = bounds.minY + CGFloat(index / columns) * cell.height
            view.place(at: CGPoint(x: x, y: y), anchor: .topLeading, proposal: ProposedViewSize(cell))
        }
    }
}
