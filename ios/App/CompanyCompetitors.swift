import CompanionCore
import SwiftUI

struct CompanyCompetitors: View {
    let company: CompanyRecord
    let readOnly: Bool
    let run: (CompanyAction) -> Void
    @State private var area = ""
    @State private var name = ""
    @State private var expanded = false
    @State private var removal: CompanyRecord.Competitor?

    private var duplicate: Bool {
        let key = { (s: String) in
            s.precomposedStringWithCompatibilityMapping.lowercased()
                .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        }
        return company.competitors?.contains { key($0.name) == key(name) } ?? false
    }

    var body: some View {
        if let entries = company.competitors, !company.revoked {
            Section {
                DisclosureGroup(isExpanded: $expanded) {
                    Text("business.marketHelp").font(.footnote).foregroundStyle(.secondary)
                    if !readOnly && !company.stale {
                        KenLabeledField(title: "business.marketArea", text: $area, axis: .vertical, identifier: "competitor-area")
                        Button("Save changes") { run(.serviceArea(company, area: area)) }
                            .disabled((!area.isEmpty && CompanyAction.validArea(area) == nil) ||
                                      (CompanyAction.validArea(area) ?? "") == (company.marketArea ?? ""))
                            .accessibilityIdentifier("competitor-area-save")
                    } else if let saved = company.marketArea {
                        Text(verbatim: saved)
                    }
                    if !readOnly && !company.stale && entries.count < 12 {
                        KenLabeledField(title: "business.marketName", text: $name, axis: .vertical, identifier: "competitor-name")
                        Button("business.marketAdd") { run(.track(company, name: name)) }
                            .disabled(CompanyAction.marketField(name, 80) == nil || duplicate)
                            .accessibilityIdentifier("competitor-add")
                        if let suggestions = company.competitorIdeas, !suggestions.isEmpty {
                            Text("business.marketIdeas").font(.subheadline.bold())
                            ForEach(suggestions, id: \.name) { idea in
                                VStack(alignment: .leading) {
                                    Text(verbatim: idea.name).bold()
                                    Text(verbatim: idea.reason)
                                    Button("business.marketAdd") { run(.track(company, name: idea.name)) }
                                }
                            }
                        }
                    }
                    ForEach(entries) { entry in
                        CompetitorRow(company: company, entry: entry, readOnly: readOnly, run: run) {
                            removal = entry
                        }
                    }
                } label: {
                    VStack(alignment: .leading) {
                        Label("business.marketTitle", systemImage: "person.2")
                        if entries.contains(where: \.due) {
                            Text("business.marketDue").font(.footnote)
                        }
                    }
                }
            }
            .onChange(of: company.marketArea, initial: true) { _, value in area = value ?? "" }
            .onChange(of: company.competitors?.count) { _, _ in name = "" }
            .confirmationDialog("business.marketDelete", isPresented: Binding(
                get: { removal != nil }, set: { if !$0 { removal = nil } }
            ), presenting: removal) { item in
                Button("business.marketDelete", role: .destructive) { run(.removeCompetitor(company, entry: item.id)) }
            } message: { item in Text(verbatim: item.name) }
        }
    }
}

private struct CompetitorRow: View {
    let company: CompanyRecord
    let entry: CompanyRecord.Competitor
    let readOnly: Bool
    let run: (CompanyAction) -> Void
    let remove: () -> Void
    @State private var note = ""
    @State private var source = ""

    var body: some View {
        DisclosureGroup {
            ForEach(entry.observations.indices, id: \.self) { index in
                let item = entry.observations[index]
                VStack(alignment: .leading, spacing: 4) {
                    Text(Date(timeIntervalSince1970: Double(item.at)/1000), format: .dateTime).font(.footnote)
                    if let area = item.area { Text(verbatim: area).font(.caption) }
                    Text(verbatim: item.note)
                    Text(verbatim: item.source).font(.footnote).foregroundStyle(.secondary)
                }
            }
            if !readOnly {
                KenLabeledField(title: "business.marketNote", text: $note, axis: .vertical, identifier: "competitor-note")
                KenLabeledField(title: "Source", text: $source, axis: .vertical, identifier: "competitor-source")
                Button("business.marketSave") {
                    run(.observe(company, entry: entry.id, note: note, source: source))
                }
                .disabled(CompanyAction.marketField(note, 180) == nil || CompanyAction.marketField(source, 160) == nil)
                .accessibilityIdentifier("competitor-save")
                Button("business.marketRemove", role: .destructive, action: remove)
            }
        } label: {
            VStack(alignment: .leading) {
                Text(verbatim: entry.name).bold()
                if entry.due { Text("business.marketDue").font(.footnote) }
            }
        }
        .onChange(of: entry.observations.first?.at) { _, _ in note = ""; source = "" }
    }
}
