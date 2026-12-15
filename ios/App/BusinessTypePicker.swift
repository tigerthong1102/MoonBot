import CompanionCore
import SwiftUI

func businessName(_ type: String, _ custom: String, _ locale: Locale) -> String {
    if type == "custom" { return custom.trimmingCharacters(in: .whitespacesAndNewlines) }
    return String(localized: String.LocalizationValue("business." + type), locale: locale)
}

struct KenLabeledField: View {
    let title: LocalizedStringKey
    @Binding var text: String
    let axis: Axis
    let identifier: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.subheadline.weight(.medium))
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityHidden(true)
            TextField("", text: $text, axis: axis)
                .textFieldStyle(.roundedBorder)
                .accessibilityLabel(Text(title))
                .accessibilityIdentifier(identifier)
        }
    }
}

struct BusinessTypePicker: View {
    @Binding var selection: String
    @Binding var custom: String
    var optional = false

    var body: some View {
        Picker("Business type", selection: $selection) {
            if optional { Text(verbatim: "—").tag("") }
            ForEach(CompanySetup.businessTypes, id: \.self) { type in
                Text(LocalizedStringKey("business." + type)).tag(type)
            }
        }.accessibilityIdentifier("company-business-type")
        if selection == "custom" {
            KenLabeledField(title: "business.businessLabel", text: $custom, axis: .horizontal,
                            identifier: "company-business-label")
            Text(verbatim: "\(custom.utf16.count)/100")
                .font(.caption)
                .foregroundStyle(custom.utf16.count > 100 ? Color.red : Color.secondary)
        }
    }
}
