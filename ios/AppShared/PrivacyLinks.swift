import SwiftUI

enum PrivacyLinks {
    static func page(_ page: String, locale: Locale) -> URL {
        let tag = locale.identifier.replacingOccurrences(of: "_", with: "-").lowercased()
        let code: String
        switch locale.language.languageCode?.identifier {
        case "zh": code = tag.contains("hant") || tag.contains("-tw") || tag.contains("-hk") ? "zh-tw" : "zh-cn"
        case "pt": code = "pt-br"
        case let language? where ["de","en","es","fa","fr","hi","id","it","ja","ko","pl","ru","th","tr","uk","vi"].contains(language):
            code = language
        default: code = "en"
        }
        return URL(string: "https://startupbot.ai/")!.appending(path: code + "/" + page + "/", directoryHint: .isDirectory)
    }
}

struct ProductPrivacyLinks: View {
    @Environment(\.locale) private var locale
    var body: some View {
        Link(destination: PrivacyLinks.page("privacy", locale: locale)) {
            Text("privacyPolicy", tableName: "ProductPrivacy")
        }
        Link(destination: PrivacyLinks.page("terms", locale: locale)) {
            Text("terms", tableName: "ProductPrivacy")
        }
    }
}
