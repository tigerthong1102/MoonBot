import Foundation
import ZIPFoundation

public enum PhoneTwinDocument {
    public static let maxFile = 4 * 1024 * 1024
    private static let maxText = 65536
    enum Failure: Error { case unsupported }

    public static func read(_ bytes: Data, extension ext: String, forMemory: Bool = false) throws -> String {
        guard bytes.count <= maxFile else { throw Failure.unsupported }
        let text: String
        switch ext {
        case "txt", "md", "markdown":
            guard let decoded = String(data: bytes, encoding: .utf8) else { throw Failure.unsupported }
            text = decoded
        case "docx": text = try wordText(bytes)
        default: throw Failure.unsupported
        }
        guard text.utf8.count <= (forMemory ? PhoneTwinChat.maxSource : maxText), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw Failure.unsupported
        }
        return text
    }

    private static func wordText(_ bytes: Data) throws -> String {
        let archive = try Archive(data: bytes, accessMode: .read)
        var paths = Set<String>()
        var body: String?
        var total = 0
        for entry in archive {
            guard paths.insert(entry.path).inserted, paths.count <= 256, entry.type != .symlink,
                  entry.uncompressedSize <= 8 * 1024 * 1024 else { throw Failure.unsupported }
            let needed = entry.path == "word/document.xml" || entry.path.lowercased().hasSuffix(".rels")
            var data = Data()
            let checksum = try archive.extract(entry, bufferSize: 8192) { chunk in
                total += chunk.count
                guard total <= 8 * 1024 * 1024 else { throw Failure.unsupported }
                if needed {
                    guard data.count + chunk.count <= 1024 * 1024 else { throw Failure.unsupported }
                    data.append(chunk)
                }
            }
            guard checksum == entry.checksum else { throw Failure.unsupported }
            if needed {
                let text = try WordXML().read(data)
                if entry.path == "word/document.xml" { body = text }
            }
        }
        guard paths.contains("[Content_Types].xml"), let body else { throw Failure.unsupported }
        return body
    }

    private final class WordXML: NSObject, XMLParserDelegate {
        let word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
        var text = ""
        var depth = 0
        var bodyDepth = 0
        var textDepth = 0
        var rejected = false

        func read(_ data: Data) throws -> String {
            guard let xml = String(data: data, encoding: .utf8), !xml.utf8.contains(0),
                  !xml.localizedCaseInsensitiveContains("<!DOCTYPE") else { throw Failure.unsupported }
            let parser = XMLParser(data: data)
            parser.delegate = self
            parser.shouldProcessNamespaces = true
            parser.shouldResolveExternalEntities = false
            parser.externalEntityResolvingPolicy = .never
            guard parser.parse(), !rejected, depth == 0, text.utf8.count <= PhoneTwinChat.maxSource else { throw Failure.unsupported }
            return text.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI uri: String?,
                    qualifiedName: String?, attributes: [String: String]) {
            depth += 1
            if depth > 64 || attributes["TargetMode"]?.lowercased() == "external" {
                rejected = true
                parser.abortParsing()
                return
            }
            guard uri == word else { return }
            if name == "body" { bodyDepth = depth }
            guard bodyDepth != 0 else { return }
            switch name {
            case "t": textDepth = depth
            case "tab": text += " "
            case "br", "cr": text += "\n"
            default: break
            }
        }

        func parser(_ parser: XMLParser, foundCharacters string: String) {
            if textDepth != 0 { text += string }
        }

        func parser(_ parser: XMLParser, foundCDATA data: Data) {
            if textDepth != 0 { text += String(decoding: data, as: UTF8.self) }
        }

        func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI uri: String?, qualifiedName: String?) {
            if depth == textDepth { textDepth = 0 }
            if depth == bodyDepth { bodyDepth = 0 }
            if bodyDepth != 0 && uri == word && name == "p" { text += "\n" }
            depth -= 1
        }
    }
}
